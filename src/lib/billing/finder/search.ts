// Invoice finder: bank line → the mail (sent or received) whose attachment holds that amount.
// One SQL query over doc_amounts (amount ranges OR'd + date window + company), then the pure ranker in ./rank.ts.
// Runs in the worker (JOBS.invoiceFind) and from API routes: no "server-only".
import { and, asc, desc, eq, gte, inArray, isNull, lte, max, min, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { InvoiceFindJob } from "@/lib/queue";
import { absMinor, fromMinor, minMinor, toMinor } from "../money";
import { extractCounterparty } from "../parse/narration";
import { extractInvoiceFromMessage, finderHints } from "../extract";
import { FINDER_REASON, suggestMatch } from "../match";
import { harvestLiveness, startHarvest } from "./harvest";
import { classifyAmount, clearWinner, isGatewayPayout, mergeRanges, rankCandidates, targetRanges, type FinderCandidate, type RankRow, type RankTxn } from "./rank";

export type { FinderCandidate } from "./rank";

const ZERO = BigInt(0);
const DAY = 86_400_000;
const WINDOW_BEFORE_DAYS = 120;
const WINDOW_AFTER_DAYS = 10;
const MAX_ROWS = 500; // doc amounts fetched per transaction
const SHORTLIST = 30; // candidates whose document text is read for the name check
const MAX_TEXT = 200_000;
const MAX_TXNS = 200;
const MAX_EXTRACTIONS = 40;
/** a done harvest whose period ran up to the day it finished is trusted for this long (new mail keeps arriving) */
const FRESH_DONE_MS = 6 * 3600_000;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY));

async function loadTxn(transactionId: string) {
  const [r] = await db
    .select({ t: schema.bankTransactions, companyId: schema.bankAccounts.companyId, accountCurrency: schema.bankAccounts.currency })
    .from(schema.bankTransactions)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
    .where(eq(schema.bankTransactions.id, transactionId));
  return r ?? null;
}

/**
 * Mail candidates for one bank line, best first. Looks only at the indexed mail (sent and received) of the inboxes
 * linked to the bank account's company (accounts.companyId = bank_accounts.companyId), from 120 days before the
 * payment to 10 days after. Personal inboxes, unassigned inboxes and other companies' inboxes are never read.
 * No inbox linked to the company → [] (see noInboxMessage).
 */
export async function searchMailForTransaction(transactionId: string, opts: { limit?: number } = {}): Promise<FinderCandidate[]> {
  const r = await loadTxn(transactionId);
  if (!r) return [];
  const { t, companyId } = r;
  const amount = toMinor(t.amount);
  if (amount === ZERO) return [];
  const currency = (t.currency || r.accountCurrency).toUpperCase();
  const counterparty = t.counterparty || extractCounterparty(t.description);
  const ranges = mergeRanges(targetRanges(amount, currency, { gateway: isGatewayPayout({ counterparty, description: t.description }) }));
  if (!ranges.length) return [];

  const D = schema.docAmounts;
  const M = schema.messages;
  const A = schema.accounts;
  const AT = schema.attachments;
  const DT = schema.docTexts;
  const from = new Date(Date.parse(`${addDays(t.txnDate, -WINDOW_BEFORE_DAYS)}T00:00:00Z`));
  const to = new Date(Date.parse(`${addDays(t.txnDate, WINDOW_AFTER_DAYS + 1)}T00:00:00Z`));
  const amountIn = or(...ranges.map((x) => (x.min === x.max ? sql`${D.amountMinor} = ${x.min.toString()}::bigint` : sql`${D.amountMinor} between ${x.min.toString()}::bigint and ${x.max.toString()}::bigint`))) as SQL;
  // a body amount (attachment null) stands for the whole mail: any invoice read from that mail counts
  const sameDoc = sql`i.message_id = ${D.messageId} and (${D.attachmentId} is null or i.attachment_id is not distinct from ${D.attachmentId})`;

  const rows = await db
    .select({
      messageId: D.messageId,
      threadId: M.threadId,
      attachmentId: D.attachmentId,
      amountMinor: D.amountMinor,
      docCurrency: D.currency,
      docKind: D.kind,
      context: D.context,
      filename: AT.filename,
      invoiceLike: DT.invoiceLike,
      subject: M.subject,
      fromName: M.fromName,
      fromEmail: M.fromEmail,
      to: M.to,
      cc: M.cc,
      replyTo: M.replyTo,
      isOutgoing: M.isOutgoing,
      receivedAt: M.receivedAt,
      alreadyInvoiceId: sql<string | null>`(select i.id from invoices i where ${sameDoc} and i.status <> 'void' order by i.created_at limit 1)`,
    })
    .from(D)
    .innerJoin(M, eq(M.id, D.messageId))
    .innerJoin(A, eq(A.id, M.accountId))
    .leftJoin(AT, eq(AT.id, D.attachmentId))
    .leftJoin(DT, eq(DT.attachmentId, D.attachmentId))
    .where(
      and(
        amountIn,
        gte(M.receivedAt, from),
        lte(M.receivedAt, to),
        eq(M.blocked, false),
        // only the inboxes of the bank account's company (linked or "also used for"): personal, unassigned and other
        // companies' inboxes never
        inboxServes(companyId),
        or(isNull(D.currency), sql`upper(${D.currency}) = ${currency}`),
        // already the invoice of another payment that settled it in full
        sql`not exists (select 1 from invoices i join invoice_matches im on im.invoice_id = i.id
              where ${sameDoc} and im.status = 'confirmed' and im.transaction_id <> ${t.id} and im.amount >= i.total)`,
      ),
    )
    // exact amounts first, so fee / TDS range rows can never push them past the limit
    .orderBy(sql`${D.amountMinor} = ${absMinor(amount).toString()}::bigint desc`, sql`${D.kind} = 'total' desc`, sql`abs(${D.amountMinor} - ${absMinor(amount).toString()}::bigint)`, desc(M.receivedAt))
    .limit(MAX_ROWS);

  const txn: RankTxn = {
    amount,
    txnDate: t.txnDate,
    currency,
    counterparty,
    description: t.description,
  };
  const rankRows: RankRow[] = rows.map((x) => ({
    ...x,
    docKind: x.docKind === "total" ? "total" : "other",
    inbox: "company" as const,
  }));
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 50));

  // first pass without document text, then read the text of the shortlist for the name check
  const first = rankCandidates(txn, rankRows, { limit: SHORTLIST });
  if (!first.length) return [];
  const short = new Set(first.map((c) => `${c.messageId}|${c.attachmentId ?? ""}`));
  const attIds = [...new Set(first.map((c) => c.attachmentId).filter((x): x is string => !!x))];
  const bodyIds = [...new Set(first.filter((c) => !c.attachmentId).map((c) => c.messageId))];
  const texts = new Map<string, string>();
  if (attIds.length) {
    const tr = await db
      .select({ id: DT.attachmentId, text: sql<string | null>`left(${DT.text}, ${MAX_TEXT})` })
      .from(DT)
      .where(and(inArray(DT.attachmentId, attIds), eq(DT.status, "ok")));
    for (const x of tr) if (x.text) texts.set(x.id, x.text);
  }
  if (bodyIds.length) {
    const br = await db.select({ id: M.id, text: sql<string | null>`left(${M.bodyText}, ${MAX_TEXT})` }).from(M).where(inArray(M.id, bodyIds));
    for (const x of br) if (x.text) texts.set(`body:${x.id}`, x.text);
  }
  const shortRows = rankRows
    .filter((x) => short.has(`${x.messageId}|${x.attachmentId ?? ""}`))
    .map((x) => ({ ...x, text: x.attachmentId ? texts.get(x.attachmentId) ?? null : texts.get(`body:${x.messageId}`) ?? null }));
  return rankCandidates(txn, shortRows, { limit });
}

// ---------- mail collection coverage ----------

export type HarvestSummary = {
  status: "queued" | "running" | "done" | "failed" | "stalled";
  listed: number;
  stored: number;
  indexed: number;
  /** mailboxes whose mail can't be collected right now (sign-in expired, collection failed or stuck) */
  problems: { email: string; error: string }[];
};

/** An inbox serves a company when it is linked to it, or marked "Also used for" it on the Accounts page. */
export const inboxServes = (companyId: string) =>
  sql`(${schema.accounts.companyId} = ${companyId} or ${companyId}::uuid = any(${schema.accounts.alsoCompanyIds}))`;

/**
 * Mailboxes searched for the company: ONLY the inboxes linked to it or marked "Also used for" it on the Accounts
 * page, the same set the search reads. Personal inboxes, other companies' inboxes and inboxes not assigned to any company are left out.
 */
export async function companyMailboxes(companyId: string): Promise<{ id: string; email: string; status: string }[]> {
  const A = schema.accounts;
  return db.select({ id: A.id, email: A.email, status: A.status }).from(A).where(inboxServes(companyId));
}

/**
 * The owner-facing reason a company's bank lines can't be looked up in mail: null when it has an inbox.
 * "No inbox is linked to DL Minds LLC — link one on the Accounts page"
 */
export async function noInboxMessage(companyId: string): Promise<string | null> {
  const [box] = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(inboxServes(companyId)).limit(1);
  if (box) return null;
  const [c] = await db.select({ name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, companyId));
  return `No inbox is linked to ${c?.name ?? "this company"} — link one on the Accounts page`;
}

/** Parts of [from, to] (YYYY-MM-DD, inclusive) not covered by any of `cover`. */
function uncovered(from: string, to: string, cover: { from: string; to: string }[]): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  let at = from;
  for (const c of [...cover].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    if (at > to) break;
    if (c.to < at) continue;
    if (c.from > at) out.push({ from: at, to: c.from > to ? to : addDays(c.from, -1) });
    if (c.to >= at) at = addDays(c.to, 1);
  }
  if (at <= to) out.push({ from: at, to });
  return out;
}

/**
 * Makes sure every mailbox of the bank account's company has (or is getting) the mail behind the given bank lines:
 * [first line − 120 days, last line + 10 days] (`range` = the lines' dates; default: all of the account's lines).
 * Only the days no queued / running / done harvest covers are collected: a capped harvest only claims the days it
 * really read, and a period that grew by a few days only collects those days. Mailboxes that need reconnecting
 * get no new harvest (it would fail at once).
 */
export async function ensureHarvestFor(bankAccountId: string, range?: { from: string; to: string }): Promise<{ started: string[]; running: boolean }> {
  const [acct] = await db.select({ companyId: schema.bankAccounts.companyId }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, bankAccountId));
  if (!acct) return { started: [], running: false };
  let p = range;
  if (!p) {
    const T = schema.bankTransactions;
    const [x] = await db.select({ from: min(T.txnDate), to: max(T.txnDate) }).from(T).where(eq(T.bankAccountId, bankAccountId));
    if (!x?.from || !x.to) return { started: [], running: false };
    p = { from: x.from, to: x.to };
  }
  const today = isoDay(new Date());
  const fromDate = addDays(p.from, -WINDOW_BEFORE_DAYS);
  const end = addDays(p.to, WINDOW_AFTER_DAYS);
  const toDate = end > today ? today : end;
  if (fromDate > toDate) return { started: [], running: false };

  const H = schema.mailHarvests;
  const started: string[] = [];
  let running = false;
  for (const mb of await companyMailboxes(acct.companyId)) {
    if (mb.status === "reconnect_needed") continue;
    const rows = await db
      .select({ id: H.id, status: H.status, fromDate: H.fromDate, toDate: H.toDate, finishedAt: H.finishedAt })
      .from(H)
      .where(and(eq(H.accountId, mb.id), inArray(H.status, ["queued", "running", "done"]), lte(H.fromDate, toDate), gte(H.toDate, fromDate)))
      .orderBy(desc(H.createdAt))
      .limit(100);
    const cover: { from: string; to: string }[] = [];
    for (const h of rows) {
      if (h.status !== "done") {
        running = true;
        cover.push({ from: h.fromDate, to: h.toDate });
        continue;
      }
      // a done run only holds the mail that had arrived when it finished
      const fin = h.finishedAt?.getTime() ?? 0;
      const fresh = Date.now() - fin < FRESH_DONE_MS || fin > Date.parse(`${h.toDate}T23:59:59.999Z`) + 14 * 3600_000;
      const to = fresh ? h.toDate : addDays(isoDay(new Date(fin)), -1);
      if (to >= h.fromDate) cover.push({ from: h.fromDate, to: to < h.toDate ? to : h.toDate });
    }
    for (const gap of uncovered(fromDate, toDate, cover).slice(0, 3)) {
      started.push(await startHarvest(mb.id, gap.from, gap.to));
      running = true;
    }
  }
  return { started, running };
}

/** Latest harvest of each of the company's mailboxes, added up (null = mail was never collected), plus what needs the owner. */
export async function harvestSummaryForCompany(companyId: string): Promise<HarvestSummary | null> {
  const boxes = await companyMailboxes(companyId);
  if (!boxes.length) return null;
  const H = schema.mailHarvests;
  const rows = await db.select().from(H).where(inArray(H.accountId, boxes.map((b) => b.id))).orderBy(desc(H.createdAt)).limit(200);
  const problems: HarvestSummary["problems"] = [];
  for (const b of boxes) if (b.status === "reconnect_needed") problems.push({ email: b.email, error: `Reconnect ${b.email} on the Accounts page so its mail can be searched.` });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.accountId)) latest.set(r.accountId, r);
  if (!latest.size) return problems.length ? { status: "failed", listed: 0, stored: 0, indexed: 0, problems } : null;
  const list = [...latest.values()].map((r) => ({ ...r, live: harvestLiveness(r) }));
  const emailOf = new Map(boxes.map((b) => [b.id, b.email]));
  for (const r of list) {
    const email = emailOf.get(r.accountId) ?? "a mailbox";
    if (r.status === "failed" && !problems.some((p) => p.email === email)) problems.push({ email, error: r.error || `Couldn't read the mail of ${email}.` });
    if (r.live === "stalled") problems.push({ email, error: `Collecting the mail of ${email} hasn't moved for a while. Is the background worker running? It carries on by itself once it is.` });
  }
  const status: HarvestSummary["status"] = list.some((r) => r.live === "live" && r.status === "running")
    ? "running"
    : list.some((r) => r.live === "live" && r.status === "queued")
      ? "queued"
      : list.some((r) => r.live === "stalled")
        ? "stalled"
        : list.some((r) => r.status === "failed")
          ? "failed"
          : "done";
  return { status, listed: list.reduce((s, r) => s + r.listed, 0), stored: list.reduce((s, r) => s + r.stored, 0), indexed: list.reduce((s, r) => s + r.indexed, 0), problems };
}

// ---------- batch: suggest invoices from mail for unmatched bank lines ----------

type BatchTxn = {
  id: string;
  bankAccountId: string;
  txnDate: string;
  amount: string;
  currency: string;
  description: string;
  counterparty: string | null;
  companyId: string;
  accountCurrency: string;
};

/** app_settings key holding where the last batch of this scope stopped (keyset over txn_date desc, id asc). */
const rotateKey = (job: InvoiceFindJob) => `finder.rotate:${job.statementId ?? job.bankAccountId ?? "all"}`;

async function readRotation(key: string): Promise<{ d: string; id: string } | null> {
  const [r] = await db.select({ v: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, key));
  try {
    const v = r ? (JSON.parse(r.v) as { d?: unknown; id?: unknown }) : null;
    return v && typeof v.d === "string" && typeof v.id === "string" ? { d: v.d, id: v.id } : null;
  } catch {
    return null;
  }
}

async function saveRotation(key: string, at: { d: string; id: string } | null) {
  if (!at) {
    await db.delete(schema.appSettings).where(eq(schema.appSettings.key, key));
    return;
  }
  const value = JSON.stringify(at);
  await db.insert(schema.appSettings).values({ key, value }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value, updatedAt: new Date() } });
}

/**
 * For unmatched, non-ignored bank lines in scope: search the mail; when one document clearly wins (score ≥ 0.75,
 * runner-up ≥ 0.15 behind), read it into an invoice ("review", AI) unless it already is one, and suggest the match.
 * Never confirms. Lines that already have a suggested / confirmed match are skipped. Each run takes the next
 * `maxTxns` lines after where the previous run of the same scope stopped (wrapping around), so lines without a
 * candidate never block older ones. `limits` lets the API run a small batch inside a request.
 */
export async function findInvoicesForTransactions(
  job: InvoiceFindJob = {},
  limits: { maxTxns?: number; maxExtractions?: number } = {},
): Promise<{ checked: number; created: number; suggested: number; harvestRunning?: boolean; noInbox?: string[] }> {
  const T = schema.bankTransactions;
  const BA = schema.bankAccounts;
  const conds: SQL[] = [
    eq(T.ignored, false),
    eq(BA.archived, false),
    sql`${T.amount} <> 0`,
    sql`not exists (select 1 from invoice_matches im where im.transaction_id = ${T.id} and im.status in ('suggested', 'confirmed'))`,
  ];
  if (job.transactionIds?.length) conds.push(inArray(T.id, job.transactionIds));
  if (job.statementId) conds.push(eq(T.statementId, job.statementId));
  if (job.bankAccountId) conds.push(eq(T.bankAccountId, job.bankAccountId));
  const take = Math.max(1, Math.min(limits.maxTxns ?? MAX_TXNS, MAX_TXNS));
  const select = (extra: SQL | undefined, n: number) =>
    db
      .select({
        id: T.id,
        bankAccountId: T.bankAccountId,
        txnDate: T.txnDate,
        amount: T.amount,
        currency: T.currency,
        description: T.description,
        counterparty: T.counterparty,
        companyId: BA.companyId,
        accountCurrency: BA.currency,
      })
      .from(T)
      .innerJoin(BA, eq(BA.id, T.bankAccountId))
      .where(and(...conds, extra))
      .orderBy(desc(T.txnDate), asc(T.id))
      .limit(n);

  // rotate through the scope: start after the last line the previous run looked at, wrap around at the end
  const rotate = !job.transactionIds?.length;
  const key = rotateKey(job);
  const after = rotate ? await readRotation(key) : null;
  let txns: BatchTxn[] = await select(after ? sql`(${T.txnDate} < ${after.d} or (${T.txnDate} = ${after.d} and ${T.id} > ${after.id}::uuid))` : undefined, take);
  if (after && txns.length < take) {
    const seen = new Set(txns.map((x) => x.id));
    const head = (await select(undefined, take)).filter((x) => !seen.has(x.id));
    txns = [...txns, ...head.slice(0, take - txns.length)];
  }
  if (rotate) {
    const last = txns.at(-1);
    await saveRotation(key, last ? { d: last.txnDate, id: last.id } : null).catch((e) => console.error("[finder] rotation", (e as Error).message));
  }

  // only the company's own inboxes are read: a company without one has nothing to search
  const noInbox: string[] = [];
  const withoutInbox = new Set<string>();
  for (const companyId of new Set(txns.map((x) => x.companyId))) {
    const msg = await noInboxMessage(companyId);
    if (msg) {
      noInbox.push(msg);
      withoutInbox.add(companyId);
    }
  }
  txns = txns.filter((x) => !withoutInbox.has(x.companyId));

  // the mail of these lines' period must be collected first; while it runs, search what's indexed already
  let harvestRunning = false;
  const spans = new Map<string, { from: string; to: string }>();
  for (const x of txns) {
    const sp = spans.get(x.bankAccountId);
    if (!sp) spans.set(x.bankAccountId, { from: x.txnDate, to: x.txnDate });
    else {
      if (x.txnDate < sp.from) sp.from = x.txnDate;
      if (x.txnDate > sp.to) sp.to = x.txnDate;
    }
  }
  for (const [bankAccountId, span] of spans) {
    try {
      if ((await ensureHarvestFor(bankAccountId, span)).running) harvestRunning = true;
    } catch (e) {
      console.error("[finder] harvest start failed", bankAccountId, (e as Error).message);
    }
  }

  let extractionsLeft = Math.min(limits.maxExtractions ?? MAX_EXTRACTIONS, MAX_EXTRACTIONS);
  const out = { checked: 0, created: 0, suggested: 0, harvestRunning, ...(noInbox.length ? { noInbox } : {}) };
  for (const txn of txns) {
    out.checked++;
    try {
      const cands = await searchMailForTransaction(txn.id, { limit: 5 });
      const top = clearWinner(cands);
      if (!top) continue;
      const credit = toMinor(txn.amount) > ZERO;
      let invoiceId = top.alreadyInvoiceId;
      if (!invoiceId) {
        if (extractionsLeft <= 0) continue;
        // the finder knows the company, direction and file: it may re-read a mail an earlier sweep gave up on
        // (no company found) or read another PDF of a mail whose first PDF is already an invoice
        const r = await extractInvoiceFromMessage(
          {
            messageId: top.messageId,
            attachmentId: top.attachmentId,
            direction: credit ? "sent" : "received",
            companyId: txn.companyId,
            userId: job.userId ?? null,
            auto: true,
          },
          { rescan: true, hints: finderHints({ ...top, amount: txn.amount, currency: txn.accountCurrency || txn.currency, companyId: txn.companyId }) },
        );
        if (r.skipped === "no_ai") extractionsLeft = 0; // no reader at all: nothing more to read this run
        else if (r.skipped !== "scanned" && r.skipped !== "missing" && r.skipped !== "duplicate") extractionsLeft--; // only real reads count
        if (!r.invoiceId) continue;
        if (!r.skipped) out.created++;
        invoiceId = r.invoiceId;
      }
      if (await suggestFound(invoiceId, txn, top)) out.suggested++;
    } catch (e) {
      console.error("[finder] transaction failed", txn.id, (e as Error).message);
    }
  }
  return out;
}

/**
 * The suggested link for a found document: the invoice balance when the payment came net of TDS / a wire fee /
 * a gateway's fee, else what the payment covers (a short payment without a gateway is a part payment).
 */
async function suggestFound(invoiceId: string, txn: BatchTxn, top: FinderCandidate): Promise<boolean> {
  const [inv] = await db
    .select({ companyId: schema.invoices.companyId, currency: schema.invoices.currency, total: schema.invoices.total, paid: schema.invoices.paidAmount })
    .from(schema.invoices)
    .where(eq(schema.invoices.id, invoiceId));
  if (!inv || inv.companyId !== txn.companyId) return false;
  const remaining = toMinor(inv.total) - toMinor(inv.paid);
  if (remaining <= ZERO) return false;
  const paid = absMinor(toMinor(txn.amount));
  const sameCurrency = inv.currency.toUpperCase() === txn.currency.toUpperCase();
  const party = { counterparty: txn.counterparty || extractCounterparty(txn.description), description: txn.description };
  // the AI read the invoice: its total must still explain this payment (else it read another document)
  if (sameCurrency && !classifyAmount({ amount: toMinor(txn.amount), currency: txn.currency, ...party }, toMinor(inv.total))) return false;
  const net = top.matchKind === "tds" || top.matchKind === "wire_fee" || (top.matchKind === "fee" && isGatewayPayout(party));
  const amount = !sameCurrency || net ? remaining : minMinor(remaining, paid);
  const what = top.filename ? `${top.filename} in "${top.subject ?? "(no subject)"}"` : `"${top.subject ?? "(no subject)"}"`;
  const reason = `${FINDER_REASON}: ${what} · ${top.reasons[0] ?? ""}`;
  return !!(await suggestMatch(invoiceId, txn.id, fromMinor(amount), top.score, reason));
}
