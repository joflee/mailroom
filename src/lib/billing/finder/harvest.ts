/**
 * Invoice finder, step 1: collect every mail WITH ATTACHMENTS (received and sent) of a mailbox for a period,
 * store the ones the app doesn't hold yet through the provider's normal store path, and read their documents
 * (indexMessage) so a bank line's amount can be looked up in them.
 *
 * - one mailHarvests row per run: progress (listed / stored / indexed) and a resume cursor saved after each page;
 * - ≤ 2 provider calls a second per mailbox, backoff on 429 / 5xx, give up after 5 tries (the job retries later
 *   and resumes from the saved page);
 * - at most 5,000 mails per harvest (newest first; what was left out is logged and noted on the row);
 * - harvested mail is stored as read, without onNew (no AI sorting, no push), and old conversations made only
 *   of harvested mail are filed as done so they don't flood the inbox.
 * Used by the worker: no "server-only" import.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { getBoss, JOBS, type MailHarvestJob } from "@/lib/queue";
import { ZohoAuthError } from "@/lib/zoho/mcp";
import { markZohoReconnect } from "@/lib/zoho/sync";
import { ReconnectNeededError } from "@/lib/google/gmail";
import { indexMessage } from "./index";
import { closeHarvestedThreads, dayEndMs, dayStartMs, GaveUpError, pacerFor, type HarvestAdapter, type MailHarvest } from "./providers/common";
import { zohoAdapter } from "./providers/zoho";
import { gmailAdapter } from "./providers/gmail";
import { imapAdapter, ImapAuthFailed } from "./providers/imap";

export type { MailHarvest } from "./providers/common";

/** most mails one harvest takes in */
export const HARVEST_CAP = 5000;
/** a worker run hands over to a fresh job after this long (the queue expires jobs after an hour) */
const RUN_BUDGET_MS = 45 * 60_000;
/** a "running" row whose runner hasn't written for this long is considered dead and may be taken over */
const STALE_MS = 15 * 60_000;
/** a finished harvest is reused for this long even when its period ends today (new mail keeps arriving) */
const FRESH_DONE_MS = 6 * 3600_000;
/** pad the window for time zones (dates are calendar days; mail times are UTC instants) */
const TZ_PAD_MS = 14 * 3600_000;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** what runHarvest keeps in mail_harvests.cursor: the adapter's cursor plus the runner's lease */
type Stored = { a: string | null; runner: string | null; hb: number };
function readStored(s: string | null): Stored {
  if (!s) return { a: null, runner: null, hb: 0 };
  try {
    const v = JSON.parse(s) as Partial<Stored>;
    if (v && typeof v === "object" && "a" in v) return { a: typeof v.a === "string" ? v.a : null, runner: typeof v.runner === "string" ? v.runner : null, hb: Number(v.hb) || 0 };
  } catch {
    /* not ours */
  }
  return { a: null, runner: null, hb: 0 };
}
const writeStored = (s: Stored) => JSON.stringify(s);

/** a queued run nobody has picked up for this long (no worker running?) is reported as stalled */
const QUEUED_STALE_MS = 60 * 60_000;

/**
 * "live" = queued / running and moving; "stalled" = queued or running but nobody has touched it for a while
 * (worker down, or every retry died); "ended" = done / failed. Readers use this so the UI stops waiting forever.
 */
export function harvestLiveness(h: Pick<MailHarvest, "status" | "cursor" | "createdAt">): "live" | "stalled" | "ended" {
  if (h.status !== "queued" && h.status !== "running") return "ended";
  const hb = readStored(h.cursor).hb;
  const last = Math.max(hb, h.createdAt.getTime());
  if (h.status === "running") return Date.now() - last > STALE_MS ? "stalled" : "live";
  return Date.now() - last > QUEUED_STALE_MS ? "stalled" : "live";
}

/** A harvest row as the status API reports it: a stuck queued / running row reads "stalled". */
export type HarvestRow = Omit<MailHarvest, "status"> & { status: MailHarvest["status"] | "stalled" };

function adapterFor(provider: string): HarvestAdapter {
  if (provider === "zoho_mcp") return zohoAdapter;
  if (provider === "imap") return imapAdapter;
  return gmailAdapter;
}

async function enqueue(harvestId: string, startAfterSeconds?: number) {
  const boss = await getBoss();
  await boss.send(JOBS.mailHarvest, { harvestId } satisfies MailHarvestJob, {
    singletonKey: `harvest-${harvestId}`,
    retryLimit: 3,
    retryDelay: 120,
    retryBackoff: true,
    ...(startAfterSeconds ? { startAfter: startAfterSeconds } : {}),
  });
}

/**
 * Starts (or reuses) a harvest of `accountId` for [fromDate, toDate] (YYYY-MM-DD, inclusive) and queues it.
 * Reused: a queued / running one covering the period; a done one covering it that ran after the period ended
 * or in the last 6 hours (unless `opts.force`).
 */
export async function startHarvest(accountId: string, fromDate: string, toDate: string, opts: { force?: boolean } = {}): Promise<string> {
  if (!DAY_RE.test(fromDate) || !DAY_RE.test(toDate) || Number.isNaN(dayStartMs(fromDate)) || Number.isNaN(dayStartMs(toDate))) throw new Error("Dates must be YYYY-MM-DD");
  const today = isoDay(new Date());
  if (toDate > today) toDate = today;
  if (fromDate > toDate) throw new Error("The start date is after the end date");
  const [account] = await db.select({ id: schema.accounts.id, email: schema.accounts.email, status: schema.accounts.status }).from(schema.accounts).where(eq(schema.accounts.id, accountId));
  if (!account) throw new Error("Unknown mailbox");
  // a run would fail at once and leave another failed row behind
  if (account.status === "reconnect_needed") throw new Error(`Reconnect ${account.email} on the Accounts page first.`);

  const H = schema.mailHarvests;
  const covering = await db
    .select()
    .from(H)
    .where(and(eq(H.accountId, accountId), inArray(H.status, ["queued", "running", "done"]), lte(H.fromDate, fromDate), gte(H.toDate, toDate)))
    .orderBy(desc(H.createdAt))
    .limit(10);
  const active = covering.find((h) => h.status !== "done");
  if (active) {
    // the job may have been lost (worker restart, expired): queue it again — collapsed if one is waiting
    await enqueue(active.id).catch((e) => console.error("[finder] harvest enqueue", (e as Error).message));
    return active.id;
  }
  if (!opts.force) {
    const done = covering.find((h) => h.finishedAt && (h.finishedAt.getTime() > dayEndMs(toDate) + TZ_PAD_MS || Date.now() - h.finishedAt.getTime() < FRESH_DONE_MS));
    if (done) return done.id;
  }

  const [row] = await db.insert(H).values({ accountId, fromDate, toDate, status: "queued" }).returning({ id: H.id });
  await enqueue(row.id);
  return row.id;
}

/**
 * Latest harvests (all mailboxes, or one), newest first. A stuck queued / running row is reported as "stalled"
 * (so progress polling ends) and its job is queued again, in case the worker lost it.
 */
export async function harvestStatus(accountId?: string): Promise<HarvestRow[]> {
  const H = schema.mailHarvests;
  const rows = await db
    .select()
    .from(H)
    .where(accountId ? eq(H.accountId, accountId) : undefined)
    .orderBy(desc(H.createdAt))
    .limit(50);
  return Promise.all(
    rows.map(async (r): Promise<HarvestRow> => {
      if (harvestLiveness(r) !== "stalled") return r;
      await enqueue(r.id).catch(() => {}); // collapsed by singletonKey when one is already waiting
      return {
        ...r,
        status: "stalled",
        error: r.error ?? "Mail collection hasn't moved for a while. Is the background worker running? It carries on by itself once it is.",
      };
    }),
  );
}

/** Plain-language reason for the owner. */
function plainError(err: unknown, email: string): string {
  if (err instanceof ZohoAuthError) return `Zoho sign-in expired for ${email}. Reconnect it on the Accounts page, then start again.`;
  if (err instanceof ReconnectNeededError) return `Google access expired for ${email}. Reconnect it on the Accounts page, then start again.`;
  if (err instanceof ImapAuthFailed) return err.message;
  if (err instanceof GaveUpError) return `The mail server of ${email} kept refusing requests (too many requests or a server error). Collection continues from where it stopped on the next try.`;
  const msg = String((err as Error)?.message ?? err).replace(/\s+/g, " ").slice(0, 200);
  return `Could not read the mail of ${email}: ${msg}`;
}

const isAuthError = (err: unknown) => err instanceof ZohoAuthError || err instanceof ReconnectNeededError || err instanceof ImapAuthFailed;

/** scans / images OCR'd per harvest run; the rest wait as "ocr_pending" for the docIndex job (each OCR is up to 60 s) */
const HARVEST_OCR_BUDGET = 20;
/** the run's heartbeat while indexing: often enough that a slow stretch never looks stalled (STALE_MS) */
const INDEX_BEAT_MS = 60_000;

/** Indexes the listed mails that have attachments and no read documents yet. Returns how many were indexed. */
async function indexPending(messageIds: string[], beat: () => Promise<void>, budget: { left: number }) {
  if (!messageIds.length) return 0;
  const ids = [...new Set(messageIds)];
  const pending: string[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db.execute<{ id: string }>(sql`
      select m.id from messages m
      where m.id in (${sql.join(ids.slice(i, i + 500).map((id) => sql`${id}::uuid`), sql`, `)})
        and m.has_attachments
        and not exists (select 1 from doc_texts d where d.message_id = m.id)`);
    pending.push(...rows.map((r) => r.id));
  }
  let n = 0;
  let lastBeat = Date.now();
  for (const id of pending) {
    try {
      await indexMessage(id, { budget });
      n++;
    } catch (err) {
      console.error(`[finder] index ${id}: ${(err as Error).message}`);
    }
    // after every message that took a while, whether it was read or not
    if (Date.now() - lastBeat >= INDEX_BEAT_MS) {
      await beat();
      lastBeat = Date.now();
    }
  }
  return n;
}

const running = new Map<string, Promise<{ listed: number; stored: number }>>();

/**
 * Runs (or resumes) one harvest. `opts.maxPages` stops after that many pages and hands the rest to the worker
 * (for a request that collects a little while the owner waits); `opts.maxMs` bounds the run the same way.
 * Returns the harvest's totals so far.
 */
export async function runHarvest(harvestId: string, opts: { maxPages?: number; maxMs?: number } = {}): Promise<{ listed: number; stored: number }> {
  const prev = running.get(harvestId);
  if (prev) return prev;
  const p = runOnce(harvestId, opts);
  running.set(harvestId, p);
  try {
    return await p;
  } finally {
    running.delete(harvestId);
  }
}

async function runOnce(harvestId: string, opts: { maxPages?: number; maxMs?: number }): Promise<{ listed: number; stored: number }> {
  const H = schema.mailHarvests;
  const [h] = await db.select().from(H).where(eq(H.id, harvestId));
  if (!h) throw new Error(`Harvest ${harvestId} not found`);
  if (h.status === "done") return { listed: h.listed, stored: h.stored };

  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, h.accountId));
  if (!account) {
    await db.update(H).set({ status: "failed", error: "The mailbox was removed.", finishedAt: new Date() }).where(eq(H.id, harvestId));
    return { listed: h.listed, stored: h.stored };
  }
  if (account.status === "reconnect_needed") {
    await db.update(H).set({ status: "failed", error: `Reconnect ${account.email} on the Accounts page, then start again.` }).where(eq(H.id, harvestId));
    return { listed: h.listed, stored: h.stored };
  }

  // claim the run (another process may be on it): compare-and-set on the stored cursor
  const stored = readStored(h.cursor);
  if (h.status === "running" && stored.runner && Date.now() - stored.hb < STALE_MS) {
    await enqueue(harvestId, 300).catch(() => {}); // look again in 5 minutes in case that runner stops early
    return { listed: h.listed, stored: h.stored };
  }
  const me = randomUUID();
  const claimed = await db
    .update(H)
    .set({ status: "running", error: null, cursor: writeStored({ a: stored.a, runner: me, hb: Date.now() }) })
    .where(and(eq(H.id, harvestId), h.cursor === null ? sql`${H.cursor} is null` : eq(H.cursor, h.cursor), eq(H.status, h.status)))
    .returning({ id: H.id });
  if (!claimed.length) return { listed: h.listed, stored: h.stored };

  let adapterCursor = stored.a;
  const totals = { listed: h.listed, stored: h.stored, indexed: h.indexed };
  const beat = async () => {
    await db.update(H).set({ cursor: writeStored({ a: adapterCursor, runner: me, hb: Date.now() }) }).where(eq(H.id, harvestId));
  };
  const runStartedAt = new Date(Date.now() - 1000);
  const ocrBudget = { left: HARVEST_OCR_BUDGET };
  const deadline = Date.now() + Math.min(opts.maxMs ?? RUN_BUDGET_MS, RUN_BUDGET_MS);
  const gen = adapterFor(account.provider)({
    account,
    fromMs: dayStartMs(h.fromDate) - TZ_PAD_MS,
    toMs: dayEndMs(h.toDate) + TZ_PAD_MS,
    cursor: adapterCursor,
    remaining: () => Math.max(0, HARVEST_CAP - totals.listed),
    pace: pacerFor(account.id),
  });

  let pages = 0;
  let handOver = false;
  let capNote: string | null = null;
  /** when the cap cut the run short: the oldest day whose mail was (fully) read */
  let keptFrom: string | null = null;
  try {
    for await (const page of gen) {
      await closeHarvestedThreads(page.newIds, runStartedAt).catch((e) => console.error("[finder] close threads", (e as Error).message));
      const indexed = await indexPending(page.messageIds, beat, ocrBudget);
      adapterCursor = page.cursor;
      totals.listed += page.listed;
      totals.stored += page.stored;
      totals.indexed += indexed;
      if (page.capped || (totals.listed >= HARVEST_CAP && page.cursor)) {
        const upTo = page.capped?.oldestKept ? ` (mail older than ${isoDay(page.capped.oldestKept)} in this period was not read)` : "";
        capNote = `Stopped at ${HARVEST_CAP.toLocaleString("en-US")} mails with attachments${upTo}. Start a shorter period to collect the rest.`;
        let oldest = page.capped?.oldestKept ?? null;
        if (!oldest && page.messageIds.length) {
          const [o] = await db
            .select({ t: sql<string | null>`min(${schema.messages.receivedAt})` })
            .from(schema.messages)
            .where(inArray(schema.messages.id, page.messageIds));
          oldest = o?.t ? new Date(o.t) : null;
        }
        // that day may be cut in half: claim only the days after it
        if (oldest) keptFrom = isoDay(new Date(oldest.getTime() + 86_400_000));
        console.warn(`[finder] harvest ${harvestId} ${account.email}: cap of ${HARVEST_CAP} reached, ${page.capped?.dropped ?? 0}+ mails on the last page and everything older dropped${upTo}`);
      }
      await db
        .update(H)
        .set({ listed: totals.listed, stored: totals.stored, indexed: totals.indexed, cursor: writeStored({ a: adapterCursor, runner: me, hb: Date.now() }) })
        .where(eq(H.id, harvestId));
      pages++;
      if (capNote || !page.cursor) break;
      if ((opts.maxPages && pages >= opts.maxPages) || Date.now() > deadline) {
        handOver = true;
        break;
      }
    }
  } catch (err) {
    await gen.return?.(undefined).catch(() => {});
    const message = plainError(err, account.email);
    console.error(`[finder] harvest ${harvestId} ${account.email}:`, (err as Error)?.message ?? err);
    await db
      .update(H)
      .set({ status: "failed", error: message, listed: totals.listed, stored: totals.stored, indexed: totals.indexed, cursor: writeStored({ a: adapterCursor, runner: null, hb: 0 }) })
      .where(eq(H.id, harvestId));
    if (err instanceof ZohoAuthError) await markZohoReconnect(account, err.message).catch(() => {});
    // auth problems need the owner; anything else is retried by the job (and resumes from the saved page)
    if (!isAuthError(err)) throw err;
    return { listed: totals.listed, stored: totals.stored };
  }

  if (handOver) {
    // leave the rest to a fresh worker job (resumes from the saved cursor)
    await db.update(H).set({ status: "queued", cursor: writeStored({ a: adapterCursor, runner: null, hb: 0 }) }).where(eq(H.id, harvestId));
    await enqueue(harvestId);
    return { listed: totals.listed, stored: totals.stored };
  }

  // a capped run only covers the days it really read: the finder then collects the older days in a new run
  const narrowed = keptFrom && keptFrom > h.fromDate ? (keptFrom > h.toDate ? h.toDate : keptFrom) : null;
  await db
    .update(H)
    .set({ status: "done", cursor: null, error: capNote, finishedAt: new Date(), ...(narrowed ? { fromDate: narrowed } : {}) })
    .where(eq(H.id, harvestId));
  console.log(`[finder] harvest ${harvestId} ${account.email} ${h.fromDate}..${h.toDate}: listed ${totals.listed}, stored ${totals.stored}, indexed ${totals.indexed}`);
  return { listed: totals.listed, stored: totals.stored };
}
