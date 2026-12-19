import { rm } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { filesDir, readStored } from "@/lib/files";
import { getBoss, JOBS, type BillingMatchJob } from "@/lib/queue";
import { lockCompanies, recomputeInvoicePaid } from "@/lib/billing/match";
import { fromMinor, maxMinor, toMinor } from "@/lib/billing/money";
import { aiMapColumns, aiRowsFromText, PdfReadError } from "./parse/ai";
import { detectHeader, scoreMapping } from "./parse/columns";
import { decodeText, parseDelimited, parseHtmlTable } from "./parse/csv";
import { dedupeHashes, extractRows, reconcileBalances } from "./parse/table";
import type { Cell, ParsedTxn } from "./parse/types";
import { readXlsx, XlsxTooLargeError } from "./parse/xlsx";

// No "server-only": the worker imports this through jobs.ts.

const ZERO = BigInt(0);
export const MAX_STATEMENT_BYTES = 15 * 1024 * 1024;
export const STATEMENT_EXT = /\.(csv|tsv|txt|xlsx|xls|pdf)$/i;

/** A problem the owner can fix (wrong file type, password-protected PDF…); the message is shown as is. */
export class StatementError extends Error {}

// ---------- bank accounts ----------

const optText = (max: number) =>
  z
    .string()
    .transform((s) => s.trim().slice(0, max) || null)
    .nullish();

export const BankAccountInputSchema = z.object({
  companyId: z.uuid(),
  name: z.string().trim().min(1, "Give the account a name").max(80),
  bankName: optText(80),
  // keep only the last 4 digits: full account numbers are never stored
  accountLast4: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => {
      const d = String(v ?? "").replace(/\D/g, "");
      return d ? d.slice(-4) : null;
    }),
  currency: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code like INR or USD"))
    .optional(),
  kind: z.enum(["bank", "card", "wallet", "gateway"]).default("bank"),
  archived: z.boolean().optional(),
});
export type BankAccountInput = z.input<typeof BankAccountInputSchema>;

export async function createBankAccount(input: BankAccountInput): Promise<string> {
  const v = BankAccountInputSchema.parse(input);
  const [company] = await db.select().from(schema.companies).where(eq(schema.companies.id, v.companyId));
  if (!company) throw new StatementError("Company not found");
  const currency = v.currency ?? company.billing.baseCurrency?.toUpperCase() ?? (company.billing.country === "US" ? "USD" : "INR");
  const [row] = await db
    .insert(schema.bankAccounts)
    .values({ companyId: v.companyId, name: v.name, bankName: v.bankName ?? null, accountLast4: v.accountLast4, currency, kind: v.kind, archived: v.archived ?? false })
    .returning({ id: schema.bankAccounts.id });
  return row.id;
}

export async function updateBankAccount(id: string, patch: Partial<BankAccountInput>): Promise<void> {
  const v = BankAccountInputSchema.partial().parse(patch);
  const set: Partial<typeof schema.bankAccounts.$inferInsert> = {};
  if (v.companyId !== undefined) {
    const [c] = await db.select({ id: schema.companies.id }).from(schema.companies).where(eq(schema.companies.id, v.companyId));
    if (!c) throw new StatementError("Company not found");
    const [cur] = await db.select({ companyId: schema.bankAccounts.companyId }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, id));
    if (cur && cur.companyId !== v.companyId) await moveBankAccount(id, cur.companyId, v.companyId);
  }
  if (v.name !== undefined) set.name = v.name;
  if ("bankName" in patch) set.bankName = v.bankName ?? null;
  if ("accountLast4" in patch) set.accountLast4 = v.accountLast4 ?? null;
  if (v.currency !== undefined) {
    // existing transactions are in the old currency; changing it would mis-state them
    const [t] = await db.select({ id: schema.bankTransactions.id }).from(schema.bankTransactions).where(eq(schema.bankTransactions.bankAccountId, id)).limit(1);
    if (t) throw new StatementError("This account already has transactions, so its currency can't change. Add a new account instead.");
    set.currency = v.currency;
  }
  if (patch.kind !== undefined && v.kind) set.kind = v.kind;
  if (v.archived !== undefined) set.archived = v.archived;
  if (!Object.keys(set).length) return;
  await db.update(schema.bankAccounts).set(set).where(eq(schema.bankAccounts.id, id));
}

/**
 * Moves an account (and its transactions) to another company. Each company's books stay separate, so this is refused
 * while any of its payments is linked to an invoice; open suggestions are dropped and the new company re-matched.
 */
async function moveBankAccount(id: string, from: string, to: string) {
  const M = schema.invoiceMatches;
  const txnIds = db.select({ id: schema.bankTransactions.id }).from(schema.bankTransactions).where(eq(schema.bankTransactions.bankAccountId, id));
  await db.transaction(async (tx) => {
    await lockCompanies(tx, [from, to]);
    const [linked] = await tx.select({ id: M.id }).from(M).where(and(eq(M.status, "confirmed"), inArray(M.transactionId, txnIds))).limit(1);
    if (linked) throw new StatementError("This account has payments linked to invoices. Unlink them first, then move it to another company.");
    await tx.delete(M).where(and(eq(M.status, "suggested"), inArray(M.transactionId, txnIds)));
    await tx.update(schema.bankAccounts).set({ companyId: to }).where(eq(schema.bankAccounts.id, id));
  });
  try {
    const boss = await getBoss();
    await boss.send(JOBS.billingMatch, { bankAccountId: id } satisfies BillingMatchJob, { singletonKey: `bank-${id}`, retryLimit: 2 });
  } catch (e) {
    console.error("[billing] could not queue matching", e); // the nightly run picks it up
  }
}

export async function listBankAccounts(companyId?: string) {
  const rows = await db
    .select({ account: schema.bankAccounts, companyName: schema.companies.name })
    .from(schema.bankAccounts)
    .innerJoin(schema.companies, eq(schema.companies.id, schema.bankAccounts.companyId))
    .where(companyId ? eq(schema.bankAccounts.companyId, companyId) : undefined)
    .orderBy(schema.companies.name, schema.bankAccounts.name);
  if (!rows.length) return [];
  const t = schema.bankTransactions;
  const stats = await db
    .select({
      bankAccountId: t.bankAccountId,
      txnCount: sql<number>`count(*)::int`,
      lastTxnDate: sql<string | null>`max(${t.txnDate})`,
      unmatchedCount: sql<number>`(count(*) filter (where not ${t.ignored} and not exists (select 1 from invoice_matches m where m.transaction_id = ${t.id} and m.status = 'confirmed')))::int`,
    })
    .from(t)
    .where(inArray(t.bankAccountId, rows.map((r) => r.account.id)))
    .groupBy(t.bankAccountId);
  const by = new Map(stats.map((s) => [s.bankAccountId, s]));
  return rows.map((r) => ({
    ...r.account,
    companyName: r.companyName,
    txnCount: by.get(r.account.id)?.txnCount ?? 0,
    lastTxnDate: by.get(r.account.id)?.lastTxnDate ?? null,
    unmatchedCount: by.get(r.account.id)?.unmatchedCount ?? 0,
  }));
}
export type BankAccountRow = Awaited<ReturnType<typeof listBankAccounts>>[number];

/** Removes the account with its statements and transactions, then fixes "paid" on invoices those payments were matched to. */
export async function deleteBankAccount(id: string): Promise<void> {
  const affected = await db
    .selectDistinct({ invoiceId: schema.invoiceMatches.invoiceId })
    .from(schema.invoiceMatches)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, schema.invoiceMatches.transactionId))
    .where(eq(schema.bankTransactions.bankAccountId, id));
  const files = await db.select({ path: schema.bankStatements.path }).from(schema.bankStatements).where(eq(schema.bankStatements.bankAccountId, id));
  await db.delete(schema.bankAccounts).where(eq(schema.bankAccounts.id, id)); // cascades statements, transactions, matches
  for (const a of affected) await recomputeInvoicePaid(a.invoiceId);
  for (const f of files) await removeStored(f.path);
}

// ---------- statements ----------

async function removeStored(rel: string) {
  const full = path.resolve(/* turbopackIgnore: true */ filesDir(), rel);
  if (!full.startsWith(filesDir() + path.sep)) return;
  await rm(full, { force: true }).catch(() => {});
}

export async function listStatements(filter: { bankAccountId?: string; companyId?: string; limit?: number } = {}) {
  const conds: SQL[] = [];
  if (filter.bankAccountId) conds.push(eq(schema.bankStatements.bankAccountId, filter.bankAccountId));
  if (filter.companyId) conds.push(eq(schema.bankAccounts.companyId, filter.companyId));
  const rows = await db
    .select({ statement: schema.bankStatements, bankAccountName: schema.bankAccounts.name, currency: schema.bankAccounts.currency, companyId: schema.bankAccounts.companyId })
    .from(schema.bankStatements)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankStatements.bankAccountId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(schema.bankStatements.createdAt))
    .limit(Math.min(filter.limit ?? 100, 500));
  const stuckBefore = Date.now() - 20 * 60_000;
  return rows.map((r) => ({
    ...r.statement,
    bankAccountName: r.bankAccountName,
    currency: r.currency,
    companyId: r.companyId,
    // still "reading" 20 minutes after upload: the request or job died, so offer a retry
    stuck: (r.statement.status === "queued" || r.statement.status === "parsing") && r.statement.createdAt.getTime() < stuckBefore,
  }));
}

export async function getStatement(id: string) {
  const [s] = await db.select().from(schema.bankStatements).where(eq(schema.bankStatements.id, id));
  return s ?? null;
}

/** Deletes a statement and the transactions it brought in (their matches go too), then fixes "paid" on those invoices. */
export async function deleteStatement(id: string): Promise<{ removedTransactions: number }> {
  const s = await getStatement(id);
  if (!s) return { removedTransactions: 0 };
  const txIds = db.select({ id: schema.bankTransactions.id }).from(schema.bankTransactions).where(eq(schema.bankTransactions.statementId, id));
  const affected = await db
    .selectDistinct({ invoiceId: schema.invoiceMatches.invoiceId })
    .from(schema.invoiceMatches)
    .where(inArray(schema.invoiceMatches.transactionId, txIds));
  const removed = await db.delete(schema.bankTransactions).where(eq(schema.bankTransactions.statementId, id)).returning({ id: schema.bankTransactions.id });
  for (const a of affected) await recomputeInvoicePaid(a.invoiceId);
  await db.delete(schema.bankStatements).where(eq(schema.bankStatements.id, id));
  await removeStored(s.path);
  return { removedTransactions: removed.length };
}

type Source = { kind: "table"; rows: Cell[][]; parser: "csv" | "xlsx" } | { kind: "pdf"; text: string };

/** Sniffs the file by its bytes (bank downloads often have the wrong extension) and reads it. */
async function readSource(buf: Buffer, filename: string): Promise<Source> {
  const head = buf.subarray(0, 8);
  if (head.subarray(0, 4).toString("latin1") === "%PDF" || (/\.pdf$/i.test(filename) && buf.includes("%PDF"))) {
    return { kind: "pdf", text: await pdfText(buf) };
  }
  if (head[0] === 0x50 && head[1] === 0x4b) {
    try {
      return { kind: "table", rows: await readXlsx(buf), parser: "xlsx" };
    } catch (e) {
      if (e instanceof XlsxTooLargeError) throw new StatementError(e.message);
      throw new StatementError("This Excel file couldn't be opened. Open it in Excel or Google Sheets, save it as .xlsx or CSV, and upload that.");
    }
  }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    throw new StatementError("Old Excel (.xls) files can't be read. Open it in Excel or Google Sheets, save it as .xlsx or CSV, and upload that.");
  }
  const text = decodeText(buf);
  if (text.slice(0, 4000).includes("\u0000")) throw new StatementError("This file type isn't supported. Upload the statement as CSV, Excel (.xlsx) or PDF.");
  // several Indian banks' ".xls" downloads are HTML tables
  if (/<table[\s>]/i.test(text.slice(0, 200_000))) return { kind: "table", rows: parseHtmlTable(text), parser: "csv" };
  return { kind: "table", rows: parseDelimited(text), parser: "csv" };
}

async function pdfText(buf: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch (e) {
    const msg = `${(e as Error)?.name ?? ""} ${(e as Error)?.message ?? ""}`;
    if (/password/i.test(msg)) {
      throw new StatementError(
        "This PDF is password-protected (banks often use your customer ID or date of birth). Open it, save or print a copy without a password, and upload that — or download the statement as CSV/Excel from net banking.",
      );
    }
    throw new StatementError("This PDF couldn't be opened. Download the statement again, or as CSV/Excel.");
  }
  const { text } = await extractText(pdf, { mergePages: false });
  const joined = (Array.isArray(text) ? text : [text]).join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (joined.replace(/\s/g, "").length < 50) {
    throw new StatementError("No text found in this PDF (it looks scanned). Download the statement as CSV/Excel from net banking instead.");
  }
  return joined;
}

const CONFIDENT = 0.7;

/** Rows → transactions, mapping columns by header names and asking the AI only for the column layout when unsure. */
async function tableToTxns(
  rows: Cell[][],
  ctx: { currency: string; bankName: string | null; country: string | null },
): Promise<{ txns: ParsedTxn[]; notes: string[]; parser: string; unsigned: boolean; authoritative: boolean; opening: bigint | null }> {
  const filled = rows.filter((r) => r.some((c) => c != null));
  if (!filled.length) throw new StatementError("This file is empty.");
  let guess = detectHeader(rows);
  let parser = "csv";
  if (!guess || guess.confidence < CONFIDENT) {
    const ai = await aiMapColumns(rows, guess?.headerIndex ?? null).catch((e) => {
      console.error("[billing] AI column mapping failed", e);
      return null;
    });
    if (ai) {
      const confidence = scoreMapping(rows.slice(ai.headerIndex + 1, ai.headerIndex + 41), ai.map);
      if (!guess || confidence > guess.confidence) {
        guess = { ...ai, confidence };
        parser = "ai";
      }
    }
  }
  if (!guess || guess.confidence < 0.4) {
    throw new StatementError(
      "Couldn't find the Date, Description and Amount (or Debit / Credit) columns in this file. Upload the bank's CSV or Excel download, or a PDF statement.",
    );
  }
  const r = extractRows(rows, guess.headerIndex, guess.map, ctx);
  return { ...r, parser };
}

/**
 * Parses an uploaded statement into bank_transactions (see contracts.md). User-fixable problems mark the statement
 * "failed" with a plain-English message and return zeros; unexpected errors are rethrown so the job retries.
 */
export async function parseStatement(statementId: string): Promise<{ inserted: number; duplicates: number }> {
  const [row] = await db
    .select({ s: schema.bankStatements, account: schema.bankAccounts, billing: schema.companies.billing })
    .from(schema.bankStatements)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankStatements.bankAccountId))
    .innerJoin(schema.companies, eq(schema.companies.id, schema.bankAccounts.companyId))
    .where(eq(schema.bankStatements.id, statementId));
  if (!row) return { inserted: 0, duplicates: 0 };
  const { s, account } = row;
  await db.update(schema.bankStatements).set({ status: "parsing", error: null }).where(eq(schema.bankStatements.id, statementId));

  try {
    const buf = await readStored(s.path);
    const src = await readSource(buf, s.filename);
    let txns: ParsedTxn[];
    let notes: string[] = [];
    let parser: string;
    let unsigned = false;
    let authoritative = false;
    let opening: bigint | null = null;
    if (src.kind === "pdf") {
      try {
        txns = await aiRowsFromText(src.text, { currency: account.currency, bankName: account.bankName, notes });
      } catch (e) {
        if ((e as Error).message === "NO_AI") throw new StatementError("Reading PDF statements needs the AI key (Settings → AI). Or upload the bank's CSV/Excel download.");
        if (e instanceof PdfReadError) throw new StatementError(e.message);
        throw e;
      }
      parser = "ai";
    } else {
      ({ txns, notes, parser, unsigned, authoritative, opening } = await tableToTxns(src.rows, {
        currency: account.currency,
        bankName: account.bankName,
        country: row.billing?.country ?? null,
      }));
    }
    if (!txns.length) throw new StatementError("No transactions found in this file. Check it's the statement itself (not a summary) for this account.");

    const rec = reconcileBalances(txns, { unsigned, opening, authoritative, card: account.kind === "card" });
    // an unsigned Amount column with no running balance to read the direction from: guessing would book every payment as money in
    if (unsigned && (!rec.inferred || rec.signsKnown < (txns.length - 1) * 0.8)) {
      throw new StatementError(
        "This file's Amount column doesn't say whether money went in or out, and there's no running balance to tell from. Download the statement with separate Debit / Credit columns (or a Dr/Cr column), or as PDF.",
      );
    }
    txns = rec.txns;
    notes = [...notes, ...rec.notes];

    // The same lines may already be in from another upload of this period in another format (CSV vs PDF narrations
    // differ, so the hash won't catch them) or from an earlier run of this parse: same date + amount (+ balance when
    // both have one) counts as already imported, one existing line per new line, so genuine repeats survive.
    const existing = await db
      .select({ txnDate: schema.bankTransactions.txnDate, amount: schema.bankTransactions.amount, balance: schema.bankTransactions.balance })
      .from(schema.bankTransactions)
      .where(
        and(
          eq(schema.bankTransactions.bankAccountId, account.id),
          gte(schema.bankTransactions.txnDate, txns.reduce((a, t) => (t.txnDate < a ? t.txnDate : a), txns[0].txnDate)),
          lte(schema.bankTransactions.txnDate, txns.reduce((a, t) => (t.txnDate > a ? t.txnDate : a), txns[0].txnDate)),
        ),
      );
    const pool = new Map<string, (bigint | null)[]>();
    for (const e of existing) {
      const k = `${e.txnDate}|${toMinor(e.amount)}`;
      if (!pool.has(k)) pool.set(k, []);
      pool.get(k)!.push(e.balance === null ? null : toMinor(e.balance));
    }
    const fresh = txns.filter((t) => {
      const list = pool.get(`${t.txnDate}|${t.amount}`);
      if (!list?.length) return true;
      // a line with the same balance first, then one where either side has no balance
      let i = t.balance === null ? -1 : list.findIndex((b) => b === t.balance);
      if (i === -1) i = list.findIndex((b) => b === null || t.balance === null);
      if (i === -1) return true;
      list.splice(i, 1);
      return false;
    });

    const hashes = dedupeHashes(account.id, fresh);
    const values = fresh.map((t, i) => ({
      bankAccountId: account.id,
      statementId,
      txnDate: t.txnDate,
      valueDate: t.valueDate,
      description: t.description,
      reference: t.reference?.slice(0, 200) ?? null,
      amount: fromMinor(t.amount),
      balance: t.balance === null ? null : fromMinor(t.balance),
      currency: account.currency,
      counterparty: t.counterparty,
      dedupeHash: hashes[i],
    }));
    for (let i = 0; i < values.length; i += 500) {
      await db
        .insert(schema.bankTransactions)
        .values(values.slice(i, i + 500))
        .onConflictDoNothing({ target: [schema.bankTransactions.bankAccountId, schema.bankTransactions.dedupeHash] });
    }
    // count what this statement owns (so a retried parse doesn't report its own rows as duplicates)
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.bankTransactions)
      .where(eq(schema.bankTransactions.statementId, statementId));
    const inserted = n;
    const duplicates = Math.max(0, txns.length - inserted);
    const dates = txns.map((t) => t.txnDate).sort();
    if (duplicates) notes.push(`${duplicates} row${duplicates > 1 ? "s were" : " was"} already imported from another statement and skipped.`);
    await db
      .update(schema.bankStatements)
      .set({
        status: "parsed",
        parser,
        error: notes.length ? notes.join(" ").slice(0, 2000) : null,
        periodFrom: dates[0],
        periodTo: dates[dates.length - 1],
        txnCount: inserted,
        duplicateCount: duplicates,
        parsedAt: new Date(),
      })
      .where(eq(schema.bankStatements.id, statementId));

    try {
      const boss = await getBoss();
      await boss.send(JOBS.billingMatch, { bankAccountId: account.id } satisfies BillingMatchJob, { singletonKey: `bank-${account.id}`, retryLimit: 2 });
    } catch (e) {
      console.error("[billing] could not queue matching", e); // the nightly run picks it up
    }
    return { inserted, duplicates };
  } catch (e) {
    const userFacing = e instanceof StatementError;
    if (!userFacing) console.error("[billing] statement parse failed", statementId, e);
    await db
      .update(schema.bankStatements)
      .set({ status: "failed", error: userFacing ? e.message : "Something went wrong reading this statement. Try again, or upload it as CSV/Excel." })
      .where(eq(schema.bankStatements.id, statementId));
    if (!userFacing) throw e;
    return { inserted: 0, duplicates: 0 };
  }
}

// ---------- transactions ----------

/** "open" = not ignored and part of the amount still not linked to any invoice (for linking by hand). */
export type TxnStatus = "unmatched" | "matched" | "suggested" | "ignored" | "open" | "all";
export type TransactionFilter = {
  bankAccountId?: string;
  companyId?: string;
  status?: TxnStatus;
  /** credit = money in, debit = money out */
  sign?: "credit" | "debit";
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
};

/**
 * Transactions newest first with their account / company, the invoices they're matched to, and how much of each
 * is still not allocated to an invoice. Returns one page plus the total count for the filter.
 */
export async function listTransactions(filter: TransactionFilter = {}) {
  const t = schema.bankTransactions;
  const confirmed = sql`exists (select 1 from invoice_matches m where m.transaction_id = ${t.id} and m.status = 'confirmed')`;
  const suggested = sql`exists (select 1 from invoice_matches m where m.transaction_id = ${t.id} and m.status = 'suggested')`;
  const conds: SQL[] = [];
  if (filter.bankAccountId) conds.push(eq(t.bankAccountId, filter.bankAccountId));
  if (filter.companyId) conds.push(eq(schema.bankAccounts.companyId, filter.companyId));
  if (filter.from && /^\d{4}-\d{2}-\d{2}$/.test(filter.from)) conds.push(gte(t.txnDate, filter.from));
  if (filter.to && /^\d{4}-\d{2}-\d{2}$/.test(filter.to)) conds.push(lte(t.txnDate, filter.to));
  const q = filter.q?.trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    conds.push(or(ilike(t.description, like), ilike(t.counterparty, like), ilike(t.reference, like), sql`${t.amount}::text = ${q.replace(/,/g, "")}`)!);
  }
  switch (filter.status ?? "all") {
    case "matched": conds.push(confirmed); break;
    case "suggested": conds.push(sql`not ${confirmed} and ${suggested} and not ${t.ignored}`); break;
    case "unmatched": conds.push(sql`not ${confirmed} and not ${t.ignored}`); break;
    case "ignored": conds.push(eq(t.ignored, true)); break;
    case "open":
      // same rule as the matcher: a link in another currency uses the payment up; otherwise what's left > 0
      conds.push(sql`not ${t.ignored}
        and not exists (select 1 from invoice_matches m join invoices i on i.id = m.invoice_id
                        where m.transaction_id = ${t.id} and m.status = 'confirmed' and i.status <> 'void' and i.currency <> ${t.currency})
        and abs(${t.amount}) > coalesce((select sum(m.amount) from invoice_matches m join invoices i on i.id = m.invoice_id
                        where m.transaction_id = ${t.id} and m.status = 'confirmed' and i.status <> 'void'), 0)`);
      break;
  }
  if (filter.sign === "credit") conds.push(sql`${t.amount} > 0`);
  else if (filter.sign === "debit") conds.push(sql`${t.amount} < 0`);
  const where = conds.length ? and(...conds) : undefined;
  const limit = Math.max(1, Math.min(filter.limit ?? 100, 500));
  const offset = Math.max(0, filter.offset ?? 0);

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        txn: t,
        bankAccountName: schema.bankAccounts.name,
        bankName: schema.bankAccounts.bankName,
        accountLast4: schema.bankAccounts.accountLast4,
        companyId: schema.bankAccounts.companyId,
        companyName: schema.companies.name,
      })
      .from(t)
      .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, t.bankAccountId))
      .innerJoin(schema.companies, eq(schema.companies.id, schema.bankAccounts.companyId))
      .where(where)
      .orderBy(desc(t.txnDate), desc(t.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(t)
      .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, t.bankAccountId))
      .where(where),
  ]);

  const ids = rows.map((r) => r.txn.id);
  const matches = ids.length
    ? await db
        .select({
          id: schema.invoiceMatches.id,
          transactionId: schema.invoiceMatches.transactionId,
          invoiceId: schema.invoiceMatches.invoiceId,
          amount: schema.invoiceMatches.amount,
          status: schema.invoiceMatches.status,
          score: schema.invoiceMatches.score,
          invoiceNumber: schema.invoices.invoiceNumber,
          counterpartyName: schema.invoices.counterpartyName,
          invoiceCurrency: schema.invoices.currency,
        })
        .from(schema.invoiceMatches)
        .innerJoin(schema.invoices, eq(schema.invoices.id, schema.invoiceMatches.invoiceId))
        .where(and(inArray(schema.invoiceMatches.transactionId, ids), inArray(schema.invoiceMatches.status, ["confirmed", "suggested"])))
    : [];

  return {
    total,
    rows: rows.map((r) => {
      const mine = matches.filter((m) => m.transactionId === r.txn.id);
      const conf = mine.filter((m) => m.status === "confirmed");
      // an allocation in another currency (FX unknown) uses the payment up, as in the matcher
      const crossUsed = conf.some((m) => m.invoiceCurrency !== r.txn.currency);
      const amt = toMinor(r.txn.amount);
      const allocated = crossUsed ? (amt < ZERO ? -amt : amt) : conf.reduce((a, m) => a + toMinor(m.amount), ZERO);
      const status: Exclude<TxnStatus, "all"> = r.txn.ignored ? "ignored" : conf.length ? "matched" : mine.length ? "suggested" : "unmatched";
      return {
        ...r.txn,
        bankAccountName: r.bankAccountName,
        bankName: r.bankName,
        accountLast4: r.accountLast4,
        companyId: r.companyId,
        companyName: r.companyName,
        status,
        matches: mine,
        allocated: fromMinor(allocated),
        remaining: fromMinor(maxMinor((amt < ZERO ? -amt : amt) - allocated, ZERO)),
      };
    }),
  };
}
export type TransactionRow = Awaited<ReturnType<typeof listTransactions>>["rows"][number];

export async function setTransactionIgnored(id: string, ignored: boolean, reason?: string | null): Promise<void> {
  await db
    .update(schema.bankTransactions)
    .set({ ignored, ignoreReason: ignored ? reason?.trim().slice(0, 200) || null : null })
    .where(eq(schema.bankTransactions.id, id));
}

export async function setTransactionNote(id: string, note: string | null): Promise<void> {
  await db
    .update(schema.bankTransactions)
    .set({ note: note?.trim().slice(0, 2000) || null })
    .where(eq(schema.bankTransactions.id, id));
}
