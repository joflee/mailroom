import { deleteOpenTasksForMessages } from "@/lib/taskCleanup";
import { google, type gmail_v1 } from "googleapis";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { audit } from "@/lib/audit";
import { pushToUsers } from "@/lib/push";
import { oauthClient } from "./oauth";
import { parseGmailMessage } from "./parse";
import { storeMessage } from "@/lib/mail/store";
import { getBoss, JOBS } from "@/lib/queue";

const BACKFILL_DAYS = 30;
const FETCH_CONCURRENCY = 3;

export class ReconnectNeededError extends Error {}

export function gmailFor(account: Account): gmail_v1.Gmail {
  const auth = oauthClient();
  if (!account.refreshTokenEnc) throw new Error(`${account.email} is not a Gmail account`);
  auth.setCredentials({ refresh_token: decrypt(account.refreshTokenEnc) });
  return google.gmail({ version: "v1", auth });
}

function errStatus(err: unknown): number | undefined {
  const e = err as { code?: number | string; status?: number; response?: { status?: number } };
  return e?.response?.status ?? e?.status ?? (typeof e?.code === "number" ? e.code : undefined);
}

function isInvalidGrant(err: unknown) {
  const e = err as { message?: string; response?: { data?: { error?: string } } };
  return e?.response?.data?.error === "invalid_grant" || /invalid_grant/i.test(e?.message ?? "");
}

/** Google rate-limit / quota errors (429, or 403 rateLimitExceeded). */
function isRateLimited(err: unknown) {
  const e = err as { code?: number; response?: { status?: number; data?: { error?: { errors?: { reason?: string }[]; status?: string } } }; message?: string };
  const status = e?.response?.status ?? e?.code;
  const reason = e?.response?.data?.error?.errors?.[0]?.reason ?? "";
  return status === 429 || (status === 403 && /rateLimit|quota|userRateLimit/i.test(reason + (e?.message ?? ""))) || /quota exceeded/i.test(e?.message ?? "");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wraps a Gmail call: backs off and retries on rate limits; on invalid_grant marks the account "reconnect needed". */
// Per-account pacing: at most ~10 Gmail calls a second (well under Google's per-user quota).
const MIN_GAP_MS = 100;
const nextSlot = new Map<string, number>();
async function pace(accountId: string) {
  const now = Date.now();
  const slot = Math.max(now, nextSlot.get(accountId) ?? 0);
  nextSlot.set(accountId, slot + MIN_GAP_MS);
  if (slot > now) await sleep(slot - now);
}

async function guard<T>(account: Account, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      await pace(account.id);
      return await fn();
    } catch (err) {
      if (isRateLimited(err) && attempt < 8) {
        // quota is per minute: wait it out (2s, 4s … up to 60s)
        await sleep(Math.min(60_000, 2000 * 2 ** attempt) + Math.random() * 1000);
        continue;
      }
      return handleGuardError(account, err);
    }
  }
}

async function handleGuardError(account: Account, err: unknown): Promise<never> {
  {
    if (isInvalidGrant(err)) {
      await db
        .update(schema.accounts)
        .set({ status: "reconnect_needed", lastError: "Google access expired or was revoked (invalid_grant)" })
        .where(eq(schema.accounts.id, account.id));
      await audit("account.reconnect_needed", { target: account.email });
      if (account.status !== "reconnect_needed") {
        await pushToUsers({ title: "Reconnect needed", body: `Google access expired for ${account.email}. Tap to reconnect.`, url: "/accounts", tag: `reconnect-${account.id}` }, { ownersOnly: true }).catch(() => {});
      }
      throw new ReconnectNeededError(account.email);
    }
    throw err;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

/**
 * Fetch one message and upsert it. Returns the new row id when it was inserted (not seen before).
 * `opts.isRead` overrides Gmail's UNREAD label (the invoice finder stores old mail as read).
 */
export async function fetchAndStore(account: Account, gmail: gmail_v1.Gmail, gmailId: string, opts: { isRead?: boolean } = {}): Promise<string | null> {
  let res;
  try {
    res = await guard(account, () => gmail.users.messages.get({ userId: "me", id: gmailId, format: "full" }));
  } catch (err) {
    if (errStatus(err) === 404) return null; // deleted before we got to it
    throw err;
  }
  const p = parseGmailMessage(res.data);
  if (p.labels.includes("DRAFT") || p.labels.includes("SPAM") || p.labels.includes("TRASH")) return null;

  // Mail that lands in the inbox is incoming even when it is "from" this address — e.g. Wix / Shopify
  // order notifications sent from info@… to info@… carry both SENT and INBOX.
  const outgoing = p.labels.includes("SENT") && !p.labels.includes("INBOX");
  return storeMessage(account, p, outgoing, opts.isRead ?? !p.labels.includes("UNREAD"));
}

/** One page of message ids for a search (newest first), paced and rate-limit guarded like the sync. */
export async function listMessagePage(account: Account, gmail: gmail_v1.Gmail, q: string, pageToken?: string, maxResults = 100) {
  const res = await guard(account, () => gmail.users.messages.list({ userId: "me", q, maxResults, pageToken, includeSpamTrash: false }));
  return { ids: (res.data.messages ?? []).map((m) => m.id).filter((id): id is string => !!id), nextPageToken: res.data.nextPageToken ?? undefined };
}

async function loadAccount(accountId: string) {
  const [a] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
  if (!a) throw new Error(`Account ${accountId} not found`);
  return a;
}

async function listIds(account: Account, gmail: gmail_v1.Gmail, q: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await guard(account, () =>
      gmail.users.messages.list({ userId: "me", q, maxResults: 500, pageToken, includeSpamTrash: false }),
    );
    for (const m of res.data.messages ?? []) if (m.id) ids.push(m.id);
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return ids;
}

/**
 * Pull the last N days. The history id is read BEFORE listing, so anything that
 * arrives during the backfill is picked up by the next incremental sync.
 */
export async function backfillAccount(accountId: string, onNew: (messageId: string) => Promise<void>, days = BACKFILL_DAYS) {
  const account = await loadAccount(accountId);
  if (account.status === "reconnect_needed") return { fetched: 0 };
  const gmail = gmailFor(account);
  const profile = await guard(account, () => gmail.users.getProfile({ userId: "me" }));
  const startHistoryId = profile.data.historyId ? BigInt(profile.data.historyId) : null;

  const allIds = await listIds(account, gmail, `newer_than:${days}d -in:drafts`);
  // Skip mail we already have (a restarted or retried backfill must not spend quota again).
  const known = new Set<string>();
  for (let i = 0; i < allIds.length; i += 1000) {
    const chunk = allIds.slice(i, i + 1000);
    const rows = await db
      .select({ g: schema.messages.gmailId })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, chunk)));
    rows.forEach((r) => known.add(r.g));
  }
  const ids = allIds.filter((id) => !known.has(id));
  let fetched = 0;
  await mapLimit(ids, FETCH_CONCURRENCY, async (id) => {
    const newId = await fetchAndStore(account, gmail, id);
    fetched++;
    if (newId) await onNew(newId);
  });

  await db
    .update(schema.accounts)
    .set({
      historyId: startHistoryId ?? account.historyId,
      backfillDoneAt: new Date(),
      lastSyncedAt: new Date(),
      status: "ok",
      lastError: null,
    })
    .where(eq(schema.accounts.id, account.id));
  return { fetched };
}

/** Incremental sync from the stored history id (called by push and by the 5-minute poll). */
export async function syncAccount(accountId: string, onNew: (messageId: string) => Promise<void>) {
  const account = await loadAccount(accountId);
  if (account.status === "reconnect_needed") return { added: 0, skipped: "reconnect_needed" };
  if (!account.historyId || !account.backfillDoneAt) {
    // First load still running (or not started): let the single backfill job do it, never start a second one here.
    const boss = await getBoss();
    await boss.send(JOBS.backfill, { accountId, reason: "sync-before-backfill" }, { singletonKey: accountId, retryLimit: 3, retryDelay: 120 });
    return { added: 0, skipped: "backfill pending" };
  }
  const gmail = gmailFor(account);

  const added = new Set<string>();
  const labelChanged = new Set<string>();
  const deleted = new Set<string>();
  let latest = account.historyId;
  let pageToken: string | undefined;
  try {
    do {
      const res = await guard(account, () =>
        gmail.users.history.list({
          userId: "me",
          startHistoryId: account.historyId!.toString(),
          historyTypes: ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
          maxResults: 500,
          pageToken,
        }),
      );
      for (const h of res.data.history ?? []) {
        for (const m of h.messagesAdded ?? []) if (m.message?.id) added.add(m.message.id);
        for (const m of [...(h.labelsAdded ?? []), ...(h.labelsRemoved ?? [])]) if (m.message?.id) labelChanged.add(m.message.id);
        for (const m of h.messagesDeleted ?? []) if (m.message?.id) deleted.add(m.message.id);
      }
      if (res.data.historyId) {
        const hid = BigInt(res.data.historyId);
        if (hid > latest) latest = hid;
      }
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
  } catch (err) {
    if (errStatus(err) === 404) {
      // History id too old (Gmail keeps ~1 week). Re-pull everything since the last good sync (max 30 days).
      const since = account.lastSyncedAt?.getTime() ?? Date.now() - 7 * 86_400_000;
      const days = Math.min(30, Math.max(2, Math.ceil((Date.now() - since) / 86_400_000) + 1));
      const r = await backfillAccount(accountId, onNew, days);
      return { added: r.fetched, resynced: true };
    }
    throw err;
  }

  await mapLimit([...added], FETCH_CONCURRENCY, async (id) => {
    const newId = await fetchAndStore(account, gmail, id);
    if (newId) await onNew(newId);
  });

  // Label-only changes (read/unread, archived elsewhere): refresh labels for messages we already have.
  const onlyLabels = [...labelChanged].filter((id) => !added.has(id));
  if (onlyLabels.length) {
    const known = await db
      .select({ gmailId: schema.messages.gmailId })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, onlyLabels)));
    await mapLimit(known, FETCH_CONCURRENCY, async ({ gmailId }) => {
      try {
        const r = await guard(account, () =>
          gmail.users.messages.get({ userId: "me", id: gmailId, format: "minimal" }),
        );
        const labels = r.data.labelIds ?? [];
        await db
          .update(schema.messages)
          .set({ labels, isRead: !labels.includes("UNREAD") })
          .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.gmailId, gmailId)));
      } catch (err) {
        if (errStatus(err) !== 404) throw err;
        await db.update(schema.messages).set({ labels: ["DELETED"] }).where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.gmailId, gmailId)));
      }
    });
  }

  // deleted in Gmail: keep the row (audit, drafts point at it); the DELETED label takes it out of every list
  if (deleted.size) {
    await db
      .update(schema.messages)
      .set({ labels: ["DELETED"] })
      .where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, [...deleted])));
    // its open task goes too
    const ids = await db.select({ id: schema.messages.id }).from(schema.messages).where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.gmailId, [...deleted])));
    await deleteOpenTasksForMessages(ids.map((r) => r.id));
  }

  await db
    .update(schema.accounts)
    .set({ historyId: latest, lastSyncedAt: new Date(), status: "ok", lastError: null })
    .where(eq(schema.accounts.id, account.id));
  return { added: added.size };
}

/** users.watch → Gmail publishes to our Pub/Sub topic. Expires after 7 days, renewed daily. */
export async function startWatch(accountId: string) {
  const topicName = process.env.GOOGLE_PUBSUB_TOPIC;
  if (!topicName || topicName.includes("<project-id>")) return { skipped: "GOOGLE_PUBSUB_TOPIC not set" };
  const account = await loadAccount(accountId);
  if (account.status === "reconnect_needed") return { skipped: "reconnect_needed" };
  const gmail = gmailFor(account);
  const res = await guard(account, () =>
    gmail.users.watch({ userId: "me", requestBody: { topicName, labelIds: ["INBOX"], labelFilterBehavior: "include" } }),
  );
  const expiry = res.data.expiration ? new Date(Number(res.data.expiration)) : null;
  await db.update(schema.accounts).set({ watchExpiry: expiry }).where(eq(schema.accounts.id, account.id));
  return { expiry };
}
