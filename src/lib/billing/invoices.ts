import { and, desc, eq, gte, ilike, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import type { Invoice } from "@/db/schema";
import { getBoss, JOBS, type BillingMatchJob } from "@/lib/queue";
import { lockCompanies, recomputeInvoicePaid } from "@/lib/billing/match";
import { fromMinor, maxMinor, toMinor } from "@/lib/billing/money";
import { learnVendor } from "@/lib/billing/vendors";

// No "server-only": the worker imports this through extract.ts.

const ZERO = BigInt(0);

/** "1,234.50" / 1234.5 → "1234.50" (exact, via minor units). */
const amount = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const s = String(v).replace(/[,\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    ctx.addIssue({ code: "custom", message: "Enter amounts like 1234.50" });
    return z.NEVER;
  }
  return fromMinor(toMinor(s));
});
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use dates like 2026-04-30")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "Not a real date");
const text = (max: number) =>
  z
    .string()
    .transform((s) => s.trim().slice(0, max) || null)
    .nullish();

/** What the owner (or the AI) can set on an invoice. Status, payments and file links are managed separately. */
export const InvoiceInputSchema = z.object({
  companyId: z.uuid(),
  direction: z.enum(["received", "sent"]),
  invoiceNumber: text(100),
  counterpartyName: text(200),
  counterpartyEmail: text(200),
  counterpartyTaxId: text(40),
  issueDate: isoDate.nullish(),
  dueDate: isoDate.nullish(),
  currency: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code like INR or USD")),
  subtotal: amount.nullish(),
  taxTotal: amount.nullish(),
  total: amount.refine((s) => toMinor(s) > ZERO, "Total must be more than zero"),
  taxBreakdown: z.record(z.string().max(30), amount).nullish(),
  tdsAmount: amount.nullish(),
  description: text(300),
  category: text(60),
  notes: text(2000),
});
export type InvoiceInput = z.output<typeof InvoiceInputSchema>;

/** Where an invoice came from (set by the app, never by the request body). */
export type InvoiceMeta = {
  status?: "review" | "open";
  source?: Invoice["source"];
  aiConfidence?: number | null;
  messageId?: string | null;
  attachmentId?: string | null;
  filePath?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
};

export type InvoiceStatusChange = "open" | "void";

export type InvoiceRow = Invoice & {
  companyName: string;
  /** confirmed payments */
  matchedTxnCount: number;
  /** payments the matcher suggested, waiting for the owner */
  suggestedCount: number;
  /** total − paid, never below zero; "0.00" when paid or void */
  remaining: string;
};

export class InvoiceError extends Error {}

/** First validation problem, in words the owner can act on. */
export function zodMessage(err: { issues: { path: PropertyKey[]; message: string }[] }) {
  const i = err.issues[0];
  return i ? `${i.path.length ? `${String(i.path[0])}: ` : ""}${i.message}` : "Check the details";
}

function checkDates(issue: string | null | undefined, due: string | null | undefined) {
  if (issue && due && due < issue) throw new InvoiceError("The due date can't be before the invoice date");
}

async function enqueueMatch(invoiceId: string) {
  const boss = await getBoss();
  // same singletonKey as the extract job's follow-up, so the two collapse into one run
  await boss.send(JOBS.billingMatch, { invoiceId } satisfies BillingMatchJob, { singletonKey: `inv-${invoiceId}`, retryLimit: 2 });
}

export async function createInvoice(input: InvoiceInput, userId: string | null, meta: InvoiceMeta = {}): Promise<string> {
  checkDates(input.issueDate, input.dueDate);
  const [row] = await db
    .insert(schema.invoices)
    .values({
      ...input,
      status: meta.status ?? "open",
      source: meta.source ?? "manual",
      aiConfidence: meta.aiConfidence ?? null,
      messageId: meta.messageId ?? null,
      attachmentId: meta.attachmentId ?? null,
      filePath: meta.filePath ?? null,
      fileName: meta.fileName ?? null,
      fileMime: meta.fileMime ?? null,
      createdByUserId: userId,
    })
    .returning({ id: schema.invoices.id });
  await enqueueMatch(row.id).catch((e) => console.error("[billing] enqueue match", (e as Error).message));
  return row.id;
}

// Changing any of these can change which bank lines pay the invoice, or whether it's fully paid.
const MATCH_FIELDS = ["companyId", "direction", "total", "tdsAmount", "currency", "issueDate", "dueDate", "invoiceNumber", "counterpartyName", "counterpartyTaxId"] as const;

/**
 * Edit fields; status may go review → open (confirm), anything → void, or void → open (restore).
 * Linked payments must stay true: voiding unlinks them (so the payment can settle a replacement invoice), and
 * company / direction / currency can't change under a confirmed payment, nor the total drop below what's paid.
 */
export async function updateInvoice(
  id: string,
  patch: Partial<InvoiceInput> & { status?: InvoiceStatusChange },
  /** learn = remember the sender's details (owner confirm / edit); off for the app's own updates */
  opts: { learn?: boolean } = {},
): Promise<void> {
  const { status, ...fields } = patch;
  const M = schema.invoiceMatches;
  let rematch = false;
  let learn = false;
  await db.transaction(async (tx) => {
    const [head] = await tx.select({ companyId: schema.invoices.companyId }).from(schema.invoices).where(eq(schema.invoices.id, id));
    if (!head) throw new InvoiceError("Invoice not found");
    await lockCompanies(tx, [head.companyId, ...(fields.companyId ? [fields.companyId] : [])]);
    const [cur] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, id));
    if (!cur) throw new InvoiceError("Invoice not found");

    const set: Partial<typeof schema.invoices.$inferInsert> = { ...fields, updatedAt: new Date() };
    checkDates(fields.issueDate !== undefined ? fields.issueDate : cur.issueDate, fields.dueDate !== undefined ? fields.dueDate : cur.dueDate);
    if (status === "void") set.status = "void";
    // "open" from review/void; recomputeInvoicePaid below turns it into partial/paid when payments exist
    else if (status === "open" && (cur.status === "review" || cur.status === "void")) set.status = "open";

    const voiding = set.status === "void" && cur.status !== "void";
    const moved = (["companyId", "direction", "currency"] as const).some((k) => fields[k] !== undefined && fields[k] !== cur[k]);
    if (!voiding) {
      const [paid] = await tx
        .select({ n: sql<number>`count(*)::int`, s: sql<string>`coalesce(sum(${M.amount}), 0)::text` })
        .from(M)
        .where(and(eq(M.invoiceId, id), eq(M.status, "confirmed")));
      if (moved && paid.n > 0) throw new InvoiceError("This invoice has payments linked to it. Unlink them first, then change its company, direction or currency.");
      if (fields.total !== undefined && toMinor(fields.total) < toMinor(paid.s)) {
        throw new InvoiceError(`${fromMinor(toMinor(paid.s))} is already linked as paid. Unlink a payment before lowering the total below that.`);
      }
    }

    await tx.update(schema.invoices).set(set).where(eq(schema.invoices.id, id));
    // rejected rows stay: they stop the matcher re-suggesting a pair the owner turned down
    if (voiding) await tx.delete(M).where(and(eq(M.invoiceId, id), ne(M.status, "rejected")));
    else if (moved) await tx.delete(M).where(and(eq(M.invoiceId, id), eq(M.status, "suggested")));

    const statusChanged = set.status !== undefined && set.status !== cur.status;
    const matchChanged = MATCH_FIELDS.some((k) => fields[k] !== undefined && fields[k] !== cur[k]);
    if (statusChanged || matchChanged) await recomputeInvoicePaid(id, tx);
    // voiding re-runs the company too: the freed payment may belong to a replacement invoice
    rematch = statusChanged || (matchChanged && set.status !== "void" && cur.status !== "void");
    // confirmed (review → open), or the owner corrected a field: remember it for the next invoice from this sender
    const edited = (Object.keys(fields) as (keyof typeof fields)[]).some((k) => fields[k] !== undefined && fields[k] !== cur[k as keyof typeof cur]);
    learn = opts.learn !== false && set.status !== "void" && ((cur.status === "review" && set.status === "open") || edited);
  });
  if (rematch) await enqueueMatch(id).catch((e) => console.error("[billing] enqueue match", (e as Error).message));
  if (learn) await learnVendor(id).catch((e) => console.error("[billing] learn vendor", (e as Error).message));
}

/** Deletes the invoice and its matches (cascade). The mail stays marked as scanned, so the AI won't add it again. */
export async function deleteInvoice(id: string): Promise<void> {
  await db.delete(schema.invoices).where(eq(schema.invoices.id, id));
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listInvoices(filter: {
  companyId?: string;
  direction?: "received" | "sent";
  status?: string | string[];
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
}): Promise<InvoiceRow[]> {
  const i = schema.invoices;
  const where: SQL[] = [];
  if (filter.companyId) where.push(eq(i.companyId, filter.companyId));
  if (filter.direction) where.push(eq(i.direction, filter.direction));
  const statuses = (Array.isArray(filter.status) ? filter.status : filter.status ? [filter.status] : []).filter(Boolean);
  if (statuses.length) where.push(inArray(i.status, statuses as Invoice["status"][]));
  if (filter.from && /^\d{4}-\d{2}-\d{2}$/.test(filter.from)) where.push(gte(i.issueDate, filter.from));
  if (filter.to && /^\d{4}-\d{2}-\d{2}$/.test(filter.to)) where.push(lte(i.issueDate, filter.to));
  const q = filter.q?.trim();
  if (q) where.push(or(ilike(i.invoiceNumber, like(q)), ilike(i.counterpartyName, like(q)), ilike(i.description, like(q)))!);

  const counts = db
    .select({
      invoiceId: schema.invoiceMatches.invoiceId,
      confirmed: sql<number>`count(*) filter (where ${schema.invoiceMatches.status} = 'confirmed')::int`.as("confirmed"),
      suggested: sql<number>`count(*) filter (where ${schema.invoiceMatches.status} = 'suggested')::int`.as("suggested"),
    })
    .from(schema.invoiceMatches)
    .groupBy(schema.invoiceMatches.invoiceId)
    .as("mc");

  const rows = await db
    .select({ invoice: i, companyName: schema.companies.name, confirmed: counts.confirmed, suggested: counts.suggested })
    .from(i)
    .innerJoin(schema.companies, eq(schema.companies.id, i.companyId))
    .leftJoin(counts, eq(counts.invoiceId, i.id))
    .where(where.length ? and(...where) : undefined)
    .orderBy(sql`${i.issueDate} desc nulls last`, desc(i.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 200, 1), 1000));

  return rows.map((r) => ({
    ...r.invoice,
    companyName: r.companyName,
    matchedTxnCount: r.confirmed ?? 0,
    suggestedCount: r.suggested ?? 0,
    remaining: remainingOf(r.invoice),
  }));
}

export function remainingOf(inv: Pick<Invoice, "status" | "total" | "paidAmount">): string {
  if (inv.status === "paid" || inv.status === "void") return "0.00";
  return fromMinor(maxMinor(ZERO, toMinor(inv.total) - toMinor(inv.paidAmount)));
}

export async function getInvoice(id: string) {
  const [row] = await db
    .select({ invoice: schema.invoices, company: schema.companies })
    .from(schema.invoices)
    .innerJoin(schema.companies, eq(schema.companies.id, schema.invoices.companyId))
    .where(eq(schema.invoices.id, id));
  if (!row) return null;
  const matches = await db
    .select({ match: schema.invoiceMatches, txn: schema.bankTransactions, bankAccountName: schema.bankAccounts.name })
    .from(schema.invoiceMatches)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, schema.invoiceMatches.transactionId))
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
    .where(eq(schema.invoiceMatches.invoiceId, id))
    .orderBy(desc(schema.invoiceMatches.score));
  return {
    invoice: row.invoice,
    company: row.company,
    remaining: remainingOf(row.invoice),
    matches: matches.map((m) => ({ ...m.match, txn: m.txn, bankAccountName: m.bankAccountName })),
  };
}

export async function invoicesForMessage(messageId: string): Promise<Invoice[]> {
  return db.select().from(schema.invoices).where(eq(schema.invoices.messageId, messageId)).orderBy(desc(schema.invoices.createdAt));
}
