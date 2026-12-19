/**
 * Shared pieces of the mail-harvest provider adapters (Zoho MCP, Gmail, IMAP): pacing, backoff,
 * row lookups and the small fix-ups a harvested mail needs after the normal store path.
 * Used by the worker: no "server-only" import.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import { refreshThreadPointers } from "@/lib/mail/store";

export type MailHarvest = typeof schema.mailHarvests.$inferSelect;

/** What an adapter hands back after each page of the provider's list. */
export type HarvestPage = {
  /** adapter cursor to resume AFTER this page (null = nothing left) */
  cursor: string | null;
  /** mails with attachments in the period seen on this page */
  listed: number;
  /** of those, newly stored in `messages` */
  stored: number;
  /** row ids of every listed mail we hold (new + already stored), for indexing */
  messageIds: string[];
  /** row ids stored by this page (subset of messageIds) */
  newIds: string[];
  /** set when the per-harvest cap cut this page short */
  capped?: { dropped: number; oldestKept: Date | null };
};

export type HarvestCtx = {
  account: Account;
  /** inclusive window, epoch ms */
  fromMs: number;
  toMs: number;
  /** adapter cursor saved by the previous run (null = start) */
  cursor: string | null;
  /** how many more mails this harvest may still take (5,000 cap minus what earlier pages listed) */
  remaining: () => number;
  /** waits for this mailbox's next provider-call slot (≤ 2 calls a second) */
  pace: () => Promise<void>;
};

export type HarvestAdapter = (ctx: HarvestCtx) => AsyncGenerator<HarvestPage, void, void>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ≤ 2 provider calls a second per mailbox, shared by every harvest running in this process. */
const MIN_GAP_MS = 500;
const nextSlot = new Map<string, number>();
export function pacerFor(accountId: string) {
  return async () => {
    const now = Date.now();
    const slot = Math.max(now, nextSlot.get(accountId) ?? 0);
    nextSlot.set(accountId, slot + MIN_GAP_MS);
    if (slot > now) await sleep(slot - now);
  };
}

/** Rate limits, provider 5xx and dropped connections are worth another try; anything else is not. */
export function isRetryable(err: unknown) {
  const e = err as { code?: number | string; status?: number; response?: { status?: number }; name?: string; message?: string };
  const status = e?.response?.status ?? e?.status ?? (typeof e?.code === "number" ? e.code : undefined);
  if (status === 429 || (typeof status === "number" && status >= 500 && status < 600)) return true;
  const msg = e?.message ?? "";
  if (/HTTP (429|5\d\d)\b/.test(msg)) return true; // Zoho MCP transport errors
  if (/too many requests|rate.?limit|throttl|quota/i.test(msg)) return true;
  if (e?.name === "AbortError" || e?.name === "TimeoutError") return true;
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(msg) || ["ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"].includes(String(e?.code));
}

export class GaveUpError extends Error {}

/** Paced call with exponential backoff (2 s, 4 s, 8 s, 16 s) on rate limits / 5xx; gives up after 5 tries. */
export async function withBackoff<T>(pace: () => Promise<void>, fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await pace();
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err)) throw err;
      if (attempt >= tries) throw new GaveUpError(`gave up after ${tries} tries: ${(err as Error)?.message ?? err}`);
      await sleep(Math.min(60_000, 2000 * 2 ** (attempt - 1)) + Math.random() * 500);
    }
  }
}

/** gmailId → our row (id, attachments, direction) for one mailbox. */
export async function rowsByGmailId(accountId: string, gmailIds: string[]) {
  const out = new Map<string, { id: string; hasAttachments: boolean; isOutgoing: boolean }>();
  const ids = [...new Set(gmailIds)];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ id: schema.messages.id, g: schema.messages.gmailId, hasAttachments: schema.messages.hasAttachments, isOutgoing: schema.messages.isOutgoing })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, accountId), inArray(schema.messages.gmailId, ids.slice(i, i + 500))));
    for (const r of rows) out.set(r.g, { id: r.id, hasAttachments: r.hasAttachments, isOutgoing: r.isOutgoing });
  }
  return out;
}

export async function rowIdByGmailId(accountId: string, gmailId: string) {
  return (await rowsByGmailId(accountId, [gmailId])).get(gmailId)?.id ?? null;
}

/**
 * The raw-mail store path (ingestRaw) always files mail as incoming. A mail harvested from the Sent folder is
 * ours: flip it to outgoing (as the app's own sent copies are stored: label SENT, never muted / blocked).
 */
export async function markOutgoing(messageId: string) {
  const [m] = await db
    .update(schema.messages)
    .set({ isOutgoing: true, labels: ["SENT"], hidden: false, blocked: false, isRead: true })
    .where(eq(schema.messages.id, messageId))
    .returning({ threadId: schema.messages.threadId });
  if (m) await refreshThreadPointers(m.threadId);
}

/** The database's clock, read just before a store call: rows created by that call have created_at ≥ this. */
export async function storeStartedAt(): Promise<Date> {
  const [r] = await db.execute<{ t: string }>(sql`select clock_timestamp() as t`);
  return new Date(r.t);
}

/**
 * Marks a mail row as collected by the invoice finder (messages.source = 'harvest'): no AI sorting, no
 * notifications, no background invoice scan. Only for rows the harvest itself created, never mail the normal
 * sync stored:
 * - `fresh` = the store call returned the id, which storeMessage does only for a row it just inserted;
 * - otherwise the store call returned null although the row exists. storeMessage also returns null for a row
 *   it just inserted as outgoing or blocked; such a row is tagged when it was created during that store call
 *   (created_at ≥ `since`). A row the sync stored earlier is older than that and is left alone.
 */
export async function tagHarvested(messageId: string, fresh: boolean, since: Date) {
  const M = schema.messages;
  await db
    .update(M)
    .set({ source: "harvest" })
    .where(
      fresh
        ? and(eq(M.id, messageId), sql`${M.source} is null`)
        : and(eq(M.id, messageId), sql`${M.source} is null`, sql`${M.createdAt} >= ${since.toISOString()}::timestamptz`, sql`(${M.isOutgoing} or ${M.blocked})`),
    );
}

/** Zoho: remember which folder the mail sits in (as the sync's folder pass does), only when not known yet. */
export async function setFolderIfEmpty(messageId: string, folderId: string | undefined | null) {
  if (!folderId) return;
  await db.update(schema.messages).set({ folder: folderId }).where(and(eq(schema.messages.id, messageId), sql`${schema.messages.folder} is null`));
}

/**
 * Old mail pulled in only for the invoice finder must not flood the inbox as "new" conversations:
 * a thread made up only of mail stored by this harvest run, none of it from the last 3 days, is marked done.
 * Threads that already had mail (or get fresh mail) keep their state.
 */
export async function closeHarvestedThreads(messageIds: string[], runStartedAt: Date) {
  if (!messageIds.length) return;
  for (let i = 0; i < messageIds.length; i += 500) {
    const chunk = messageIds.slice(i, i + 500);
    await db.execute(sql`
      update thread_status ts set status = 'closed', updated_at = now()
      where ts.status = 'new'
        and ts.thread_id in (select thread_id from messages where id in (${sql.join(chunk.map((id) => sql`${id}::uuid`), sql`, `)}))
        and not exists (
          select 1 from messages m where m.thread_id = ts.thread_id
            and (m.created_at < ${runStartedAt.toISOString()}::timestamptz or m.received_at > now() - interval '3 days'))`);
  }
}

export const dayStartMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const dayEndMs = (d: string) => Date.parse(`${d}T23:59:59.999Z`);
