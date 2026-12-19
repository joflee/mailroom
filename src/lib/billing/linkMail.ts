import { and, eq, isNull, ne } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts, type Viewer } from "@/lib/access";
import { audit } from "@/lib/audit";
import { extractInvoiceFromMessage, finderHints } from "@/lib/billing/extract";
import { inboxServes } from "@/lib/billing/finder/search";
import { InvoiceError } from "@/lib/billing/invoices";
import { MatchError, manualMatch } from "@/lib/billing/match";
import { fromMinor, toMinor } from "@/lib/billing/money";

export type LinkMailResult =
  | { ok: true; invoiceId: string; matchId: string; reader: "ai" | "rules" | null }
  | { ok: false; status: number; error: string; invoiceId?: string; needsAmount?: boolean; currency?: string; remaining?: string };

/**
 * "Use this" on an invoice-finder candidate: read the mail's invoice (or reuse the one already read from it) and link it
 * to the bank payment. `settle` (invoice currency) is how much of the invoice the payment covers; it is required when
 * the invoice is in another currency (then the answer is needsAmount). Shared by the API route and MCP.
 */
export async function linkMailToTransaction(user: Viewer & { id: string }, transactionId: string, b: { messageId: string; attachmentId?: string | null; settle?: string | null }): Promise<LinkMailResult> {
  const [t] = await db
    .select({ amount: schema.bankTransactions.amount, currency: schema.bankTransactions.currency, companyId: schema.bankAccounts.companyId, accountCurrency: schema.bankAccounts.currency })
    .from(schema.bankTransactions)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
    .where(eq(schema.bankTransactions.id, transactionId));
  if (!t) return { ok: false, status: 404, error: "Not found" };
  const messageId = b.messageId;
  const [visible] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(and(eq(schema.messages.id, messageId), visibleAccounts(user)));
  if (!visible) return { ok: false, status: 404, error: "That mail wasn't found" };
  // only mail from an inbox that serves this bank account's company (linked or "Also used for")
  const [served] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(and(eq(schema.messages.id, messageId), inboxServes(t.companyId)));
  if (!served) return { ok: false, status: 422, error: "That mail is in an inbox of another company. Link the inbox to this company (or tick it under “Also used for”) on the Accounts page." };
  const attachmentId = b.attachmentId || null;
  if (attachmentId) {
    const [a] = await db.select({ id: schema.attachments.id }).from(schema.attachments).where(and(eq(schema.attachments.id, attachmentId), eq(schema.attachments.messageId, messageId)));
    if (!a) return { ok: false, status: 404, error: "That attachment wasn't found" };
  }
  const amount = toMinor(t.amount);
  if (amount === BigInt(0)) return { ok: false, status: 400, error: "This payment has no amount" };
  const direction = amount > BigInt(0) ? "sent" : "received";

  // already read into an invoice: link that one, no second read
  const I = schema.invoices;
  const [existing] = await db
    .select({ id: I.id })
    .from(I)
    .where(and(eq(I.messageId, messageId), attachmentId ? eq(I.attachmentId, attachmentId) : isNull(I.attachmentId), ne(I.status, "void")))
    .limit(1);
  let invoiceId = existing?.id ?? null;
  let reader: "ai" | "rules" | null = null;
  if (!invoiceId) {
    let r;
    try {
      // the finder's context: the matched amount, the bank account's currency and company, money in → a sent invoice
      const hints = finderHints({ amount: t.amount, currency: t.accountCurrency || t.currency, companyId: t.companyId });
      r = await extractInvoiceFromMessage({ messageId, attachmentId, direction, companyId: t.companyId, userId: user.id, auto: false }, { hints });
    } catch (err) {
      if (err instanceof InvoiceError) return { ok: false, status: 422, error: err.message };
      console.error("[finder] use-mail", (err as Error).message);
      return { ok: false, status: 502, error: "Couldn't read this mail right now. Try again in a minute." };
    }
    if (r.skipped === "no_company") return { ok: false, status: 422, error: "Couldn't tell which of your companies this invoice is for." };
    if (!r.invoiceId) return { ok: false, status: 422, error: "Couldn't find an invoice total in this mail. You can add the invoice by hand." };
    invoiceId = r.invoiceId; // a duplicate returns the invoice already on file: link that
    reader = r.skipped === "duplicate" ? null : (r.reader ?? null);
    if (r.skipped !== "duplicate") await audit("billing.invoice_added", { userId: user.id, target: invoiceId, details: { source: "finder", messageId, transactionId } });
  }

  // an invoice in another currency: the owner says how much of it this payment settles
  const [inv] = await db.select({ currency: I.currency, total: I.total, paid: I.paidAmount }).from(I).where(eq(I.id, invoiceId));
  if (inv && inv.currency.toUpperCase() !== t.currency.toUpperCase() && b.settle == null) {
    const left = toMinor(inv.total) - toMinor(inv.paid);
    return { ok: false, status: 422, error: `This invoice is in ${inv.currency}: enter how much of it the payment settles.`, needsAmount: true, invoiceId, currency: inv.currency, remaining: fromMinor(left > BigInt(0) ? left : BigInt(0)) };
  }
  try {
    const matchId = await manualMatch(invoiceId, transactionId, b.settle ?? null, user.id);
    return { ok: true, invoiceId, matchId, reader };
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, status: 422, error: `The invoice was saved, but couldn't be linked: ${err.message}`, invoiceId };
    throw err;
  }
}
