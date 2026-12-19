import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { billingSummary } from "@/lib/billing/summary";
import { createInvoice, deleteInvoice, getInvoice, InvoiceInputSchema, listInvoices, updateInvoice, zodMessage } from "@/lib/billing/invoices";
import { extractInvoiceFromMessage, extractInvoiceFromUpload, rereadInvoiceWithAi } from "@/lib/billing/extract";
import { confirmMatch, manualMatch, rejectMatch, runMatching } from "@/lib/billing/match";
import {
  BankAccountInputSchema,
  createBankAccount,
  deleteBankAccount,
  deleteStatement,
  getStatement,
  listBankAccounts,
  listStatements,
  listTransactions,
  MAX_STATEMENT_BYTES,
  parseStatement,
  setTransactionIgnored,
  setTransactionNote,
  STATEMENT_EXT,
  updateBankAccount,
  type TxnStatus,
} from "@/lib/billing/statements";
import { companyMailboxes, ensureHarvestFor, findInvoicesForTransactions, harvestSummaryForCompany, noInboxMessage, searchMailForTransaction } from "@/lib/billing/finder/search";
import { harvestStatus, startHarvest } from "@/lib/billing/finder/harvest";
import { linkMailToTransaction } from "@/lib/billing/linkMail";
import { readStored, saveFile, MAX_ATTACH_BYTES } from "@/lib/files";
import { attachmentBytes } from "@/lib/google/send";
import { extractText } from "@/lib/extract";
import { JOBS, getBoss, type BillingStatementJob } from "@/lib/queue";
import { accountRef, businessCompanyId, companyId, decodeFile, fail, isoDay, logAs, needMessage, tool, UNTRUSTED_NOTE, uuid, type Reg } from "./shared";

const money = () => z.union([z.string().max(20), z.number()]).transform((v) => String(v).replace(/,/g, "").trim());
const settleAmount = (v: string | number | undefined) => {
  if (v === undefined || v === "") return null;
  const s = String(v).replace(/,/g, "").trim();
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(s) || Number(s) <= 0) fail("Enter the amount as a number, like 1250.00");
  return s;
};

const invoiceFields = {
  direction: z.enum(["received", "sent"]).optional().describe("received = a bill to pay, sent = you billed a client"),
  invoiceNumber: z.string().max(100).optional(),
  counterpartyName: z.string().max(200).optional(),
  counterpartyEmail: z.string().max(200).optional(),
  counterpartyTaxId: z.string().max(40).optional(),
  issueDate: isoDay().nullable().optional(),
  dueDate: isoDay().nullable().optional(),
  currency: z.string().max(3).optional(),
  subtotal: money().nullable().optional(),
  taxTotal: money().nullable().optional(),
  total: money().optional(),
  taxBreakdown: z.record(z.string().max(30), z.string().max(20)).nullable().optional().describe('e.g. {"cgst":"90.00","sgst":"90.00"}'),
  tdsAmount: money().nullable().optional(),
  description: z.string().max(300).optional(),
  category: z.string().max(60).optional(),
  notes: z.string().max(2000).optional(),
};

/**
 * Billing is owner-only in the app. Here even reading it needs a manage token: bank lines and invoices are
 * more sensitive than mail, and read / draft tokens made before these tools existed must not gain them.
 */
export function registerBilling(r: Reg) {
  const { ctx } = r;
  const O = { need: "manage", owner: true } as const;
  const M = { need: "manage", owner: true } as const;

  tool(r, "billing_summary", { title: "Billing summary", description: "Per company and currency: bills to pay, money to receive, overdue, invoices waiting for review, unmatched payments.", input: { company: z.string().optional() }, ...O }, async ({ company }) =>
    billingSummary(await companyId(ctx, company)),
  );

  // ---------- invoices ----------

  tool(
    r,
    "list_invoices",
    {
      title: "List invoices",
      description: `Invoices, newest first. status: review (found by AI, to confirm), open, partial, paid, void. from/to = issue date YYYY-MM-DD. ${UNTRUSTED_NOTE}`,
      input: {
        company: z.string().optional(),
        direction: z.enum(["received", "sent"]).optional(),
        status: z.array(z.enum(["review", "open", "partial", "paid", "void"])).optional(),
        q: z.string().max(100).optional().describe("Number, counterparty or description"),
        from: isoDay().optional(),
        to: isoDay().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      ...O,
    },
    async (a) => {
      const rows = await listInvoices({ companyId: await companyId(ctx, a.company), direction: a.direction, status: a.status, q: a.q, from: a.from, to: a.to, limit: a.limit ?? 50 });
      return rows.map((i) => ({ invoiceId: i.id, company: i.companyName, direction: i.direction, status: i.status, number: i.invoiceNumber, counterparty: i.counterpartyName, issueDate: i.issueDate, dueDate: i.dueDate, currency: i.currency, total: i.total, paid: i.paidAmount, source: i.source, messageId: i.messageId }));
    },
  );

  tool(r, "get_invoice", { title: "Invoice details", description: `One invoice with every payment linked to it (confirmed, suggested, rejected) and matchIds. ${UNTRUSTED_NOTE}`, input: { invoiceId: uuid() }, ...O }, async ({ invoiceId }) => {
    const inv = await getInvoice(invoiceId);
    if (!inv) fail("Invoice not found");
    const { company, ...rest } = inv!;
    return { ...rest, company: { id: company.id, name: company.name } };
  });

  tool(
    r,
    "create_invoice",
    { title: "Add an invoice", description: "Type in an invoice by hand (confirmed right away). Needs company, direction, currency (3 letters) and total.", input: { company: z.string(), ...invoiceFields }, ...M },
    async ({ company, ...f }) => {
      const parsed = InvoiceInputSchema.safeParse({ ...f, companyId: await businessCompanyId(ctx, company) });
      if (!parsed.success) fail(zodMessage(parsed.error));
      const id = await createInvoice(parsed.data!, ctx.user.id, { status: "open", source: "manual" });
      await logAs(ctx, "billing.invoice_added", id, { source: "manual", total: parsed.data!.total, currency: parsed.data!.currency });
      return { invoiceId: id };
    },
  );

  tool(
    r,
    "update_invoice",
    {
      title: "Edit, confirm or void an invoice",
      description: "Change invoice fields. status: open = confirm one waiting for review (or restore a void one), void = cancel it. Only the fields you give change.",
      input: { invoiceId: uuid(), company: z.string().optional(), status: z.enum(["open", "void"]).optional(), ...invoiceFields },
      ...M,
    },
    async ({ invoiceId, company, status, ...f }) => {
      const given = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
      if (company) given.companyId = await businessCompanyId(ctx, company);
      const parsed = InvoiceInputSchema.partial().safeParse(given);
      if (!parsed.success) fail(zodMessage(parsed.error));
      if (!Object.keys(parsed.data!).length && !status) fail("Nothing to change");
      await updateInvoice(invoiceId, { ...parsed.data!, ...(status ? { status } : {}) });
      await logAs(ctx, status === "void" ? "billing.invoice_voided" : "billing.invoice_updated", invoiceId, { fields: Object.keys(given), status });
      return { ok: true };
    },
  );

  tool(r, "delete_invoice", { title: "Delete an invoice", description: "Delete an invoice and its payment links (void keeps a record instead). Cannot be undone.", input: { invoiceId: uuid() }, ...M, destructive: true }, async ({ invoiceId }) => {
    const inv = await getInvoice(invoiceId);
    if (!inv) fail("Invoice not found");
    await deleteInvoice(invoiceId);
    await logAs(ctx, "billing.invoice_deleted", invoiceId, { number: inv!.invoice.invoiceNumber, counterparty: inv!.invoice.counterpartyName, total: inv!.invoice.total, currency: inv!.invoice.currency });
    return { ok: true };
  });

  tool(
    r,
    "invoice_from_mail",
    {
      title: "Add an invoice from a mail",
      description: "Read the invoice in a mail (or one attachment of it) into Billing, by the AI when allowed, else on the server. company / direction are hints when it can't tell.",
      input: { messageId: uuid(), attachmentId: uuid().optional(), company: z.string().optional(), direction: z.enum(["received", "sent"]).optional() },
      ...M,
    },
    async ({ messageId, attachmentId, company, direction }) => {
      await needMessage(ctx, messageId);
      if (attachmentId) {
        const [a] = await db.select({ id: schema.attachments.id }).from(schema.attachments).where(and(eq(schema.attachments.id, attachmentId), eq(schema.attachments.messageId, messageId)));
        if (!a) fail("Attachment not found in that mail");
      }
      const cid = company ? await businessCompanyId(ctx, company) : null;
      const res = await extractInvoiceFromMessage(
        { messageId, attachmentId: attachmentId ?? null, direction: direction ?? null, companyId: cid, userId: ctx.user.id, auto: false },
        { hints: { ...(direction ? { direction } : {}), ...(cid ? { companyId: cid } : {}) } },
      );
      if (res.skipped === "no_company") fail("Couldn't tell which of your companies this invoice is for. Give `company`.");
      if (res.skipped === "duplicate") return { invoiceId: res.invoiceId, duplicate: true };
      if (!res.invoiceId) fail("Couldn't find an invoice total in this mail. Add it with create_invoice.");
      await logAs(ctx, "billing.invoice_added", res.invoiceId, { source: "mail", messageId });
      return { invoiceId: res.invoiceId, reader: res.reader ?? null };
    },
  );

  tool(
    r,
    "upload_invoice",
    {
      title: "Upload an invoice file",
      description: "Read an invoice PDF (up to 25 MB) or photo (JPG/PNG/WebP, up to 5 MB) given as contentBase64 into Billing.",
      input: { filename: z.string().min(1).max(200), contentBase64: z.string(), mime: z.string().max(100).optional(), company: z.string().optional(), direction: z.enum(["received", "sent"]).optional() },
      ...M,
    },
    async (a) => {
      const isPdf = a.mime === "application/pdf" || /\.pdf$/i.test(a.filename);
      const isImage = /^image\/(jpeg|png|webp|gif)$/.test(a.mime ?? "") || /\.(jpe?g|png|webp|gif)$/i.test(a.filename);
      if (!isPdf && !isImage) fail("Give a PDF or a photo (JPG, PNG)");
      const data = decodeFile(a.contentBase64, isPdf ? MAX_ATTACH_BYTES : 5 * 1024 * 1024, "Invoice");
      const mime = a.mime ?? (isPdf ? "application/pdf" : `image/${a.filename.split(".").pop()!.toLowerCase().replace("jpg", "jpeg")}`);
      const res = await extractInvoiceFromUpload({ file: { name: a.filename, mime, data }, companyId: a.company ? await businessCompanyId(ctx, a.company) : null, direction: a.direction ?? null, userId: ctx.user.id });
      if (res.skipped === "no_company") fail("Couldn't tell which of your companies this invoice is for. Give `company`.");
      if (res.skipped === "duplicate") return { invoiceId: res.invoiceId, duplicate: true };
      if (res.skipped === "not_invoice" || !res.invoiceId) fail("Couldn't find an invoice total in this file. Use create_invoice.");
      await logAs(ctx, "billing.invoice_added", res.invoiceId, { source: "upload", file: a.filename });
      return { invoiceId: res.invoiceId, reader: res.reader ?? null };
    },
  );

  tool(
    r,
    "get_invoice_file",
    { title: "Invoice file", description: "The invoice's PDF / photo (its mail attachment or uploaded copy) as base64, up to 10 MB, and its text when readable.", input: { invoiceId: uuid() }, ...O },
    async ({ invoiceId }) => {
      const [inv] = await db
        .select({ attachmentId: schema.invoices.attachmentId, filePath: schema.invoices.filePath, fileName: schema.invoices.fileName, fileMime: schema.invoices.fileMime })
        .from(schema.invoices)
        .where(eq(schema.invoices.id, invoiceId));
      if (!inv) fail("Invoice not found");
      let data: Buffer, name: string, mime: string;
      if (inv!.attachmentId) {
        const res = await attachmentBytes(inv!.attachmentId);
        [data, name, mime] = [res.data, res.row.a.filename, res.row.a.mime || "application/octet-stream"];
      } else if (inv!.filePath) [data, name, mime] = [await readStored(inv!.filePath), inv!.fileName || "invoice", inv!.fileMime || "application/octet-stream"];
      else return fail("This invoice has no file (it was typed in or read from the mail text).");
      const text = await extractText(name, mime, data).then((t) => t.slice(0, 30_000)).catch(() => null);
      return { filename: name, mime, size: data.length, text, base64: data.length <= 10 * 1024 * 1024 ? data.toString("base64") : "too large (over 10 MB)", note: UNTRUSTED_NOTE };
    },
  );

  tool(r, "reread_invoice_with_ai", { title: "Read an invoice with the AI", description: "For an invoice read on the server without AI: the AI reads it again and fills only the empty fields.", input: { invoiceId: uuid() }, ...M }, async ({ invoiceId }) => {
    const res = await rereadInvoiceWithAi(invoiceId);
    await logAs(ctx, "billing.invoice_ai_read", invoiceId, { filled: res.filled });
    return res;
  });

  // ---------- bank accounts & statements ----------

  tool(r, "list_bank_accounts", { title: "Bank accounts", description: "Bank, card, wallet and gateway accounts with transaction counts.", input: { company: z.string().optional() }, ...O }, async ({ company }) => listBankAccounts(await companyId(ctx, company)));

  tool(
    r,
    "save_bank_account",
    {
      title: "Add or edit a bank account",
      description: "Without bankAccountId: add one (company + name needed). With it: change the fields you give. Only the last 4 digits of a number are kept. kind: bank, card, wallet, gateway.",
      input: {
        bankAccountId: uuid().optional(),
        company: z.string().optional(),
        name: z.string().max(80).optional(),
        bankName: z.string().max(80).nullable().optional(),
        accountLast4: z.string().max(40).nullable().optional(),
        currency: z.string().max(3).optional(),
        kind: z.enum(["bank", "card", "wallet", "gateway"]).optional(),
        archived: z.boolean().optional(),
      },
      ...M,
    },
    async ({ bankAccountId, company, ...f }) => {
      const given: Record<string, unknown> = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
      if (company) given.companyId = await businessCompanyId(ctx, company);
      if (!bankAccountId) {
        const parsed = BankAccountInputSchema.safeParse(given);
        if (!parsed.success) fail(z.prettifyError(parsed.error));
        const id = await createBankAccount(parsed.data!);
        await logAs(ctx, "billing.bank_account.created", id, { name: parsed.data!.name });
        return { bankAccountId: id };
      }
      const [a] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, bankAccountId));
      if (!a) fail("Bank account not found");
      const parsed = BankAccountInputSchema.partial().safeParse(given);
      if (!parsed.success) fail(z.prettifyError(parsed.error));
      if (!Object.keys(given).length) fail("Nothing to change");
      await updateBankAccount(bankAccountId, given as Parameters<typeof updateBankAccount>[1]);
      await logAs(ctx, "billing.bank_account.updated", bankAccountId, { fields: Object.keys(given) });
      return { ok: true };
    },
  );

  tool(
    r,
    "delete_bank_account",
    { title: "Delete a bank account", description: "Removes the account with its statements and transactions; invoices it paid go back to unpaid / part-paid. Cannot be undone (archived=true in save_bank_account hides it instead).", input: { bankAccountId: uuid() }, ...M, destructive: true },
    async ({ bankAccountId }) => {
      const [a] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, bankAccountId));
      if (!a) fail("Bank account not found");
      await deleteBankAccount(bankAccountId);
      await logAs(ctx, "billing.bank_account.deleted", bankAccountId);
      return { ok: true };
    },
  );

  tool(r, "list_statements", { title: "Bank statements", description: "Uploaded statements, newest first, with read status (queued, parsing, parsed, failed) and period.", input: { bankAccountId: uuid().optional(), company: z.string().optional() }, ...O }, async ({ bankAccountId, company }) =>
    listStatements({ bankAccountId, companyId: await companyId(ctx, company) }),
  );

  tool(
    r,
    "upload_statement",
    {
      title: "Upload a bank statement",
      description: `A statement file (CSV, Excel .xlsx or PDF, up to ${MAX_STATEMENT_BYTES / 1024 / 1024} MB) as contentBase64 for a bank account. parseNow=true reads it while you wait; otherwise it's queued.`,
      input: { bankAccountId: uuid(), filename: z.string().min(1).max(200), contentBase64: z.string(), mime: z.string().max(100).optional(), parseNow: z.boolean().optional() },
      ...M,
    },
    async (a) => {
      const [acc] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, a.bankAccountId));
      if (!acc) fail("Bank account not found");
      if (!STATEMENT_EXT.test(a.filename)) fail("Give the statement as CSV, Excel (.xlsx) or PDF");
      const data = decodeFile(a.contentBase64, MAX_STATEMENT_BYTES, "Statement");
      const rel = await saveFile("billing", a.filename, data);
      const [s] = await db
        .insert(schema.bankStatements)
        .values({ bankAccountId: a.bankAccountId, filename: a.filename.slice(-200), mime: a.mime ?? null, size: data.length, path: rel, uploadedByUserId: ctx.user.id })
        .returning({ id: schema.bankStatements.id });
      await logAs(ctx, "billing.statement.uploaded", s.id, { bankAccountId: a.bankAccountId, filename: a.filename, size: data.length });
      if (a.parseNow) {
        const res = await parseStatement(s.id).catch(() => null);
        return { statementId: s.id, ...(res ?? {}), statement: await getStatement(s.id) };
      }
      await (await getBoss()).send(JOBS.billingStatement, { statementId: s.id } satisfies BillingStatementJob, { retryLimit: 2, retryDelay: 60 });
      return { statementId: s.id, queued: true };
    },
  );

  tool(
    r,
    "statement_action",
    { title: "Re-read or delete a statement", description: "reparse = try a failed statement again; delete = remove it and the transactions it brought in (their invoice links too).", input: { statementId: uuid(), action: z.enum(["reparse", "delete"]) }, ...M, destructive: true },
    async ({ statementId, action }) => {
      const s = await getStatement(statementId);
      if (!s) fail("Statement not found");
      if (action === "delete") {
        const res = await deleteStatement(statementId);
        await logAs(ctx, "billing.statement.deleted", statementId, res);
        return { ok: true, ...res };
      }
      if (s!.status === "parsed") fail("This statement is already read. Delete it and upload it again to re-read it.");
      const res = await parseStatement(statementId).catch(() => null);
      return { ok: !!res, ...(res ?? {}), statement: await getStatement(statementId) };
    },
  );

  // ---------- transactions & matching ----------

  tool(
    r,
    "list_transactions",
    {
      title: "Bank transactions",
      description: `Statement lines, newest first, with the invoices they're matched to. status: unmatched, matched, suggested, ignored, open, all. sign: credit (money in) / debit (money out). ${UNTRUSTED_NOTE}`,
      input: {
        bankAccountId: uuid().optional(),
        company: z.string().optional(),
        status: z.enum(["unmatched", "matched", "suggested", "ignored", "open", "all"]).optional(),
        sign: z.enum(["credit", "debit"]).optional(),
        q: z.string().max(200).optional(),
        from: isoDay().optional(),
        to: isoDay().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      ...O,
    },
    async (a) => listTransactions({ bankAccountId: a.bankAccountId, companyId: await companyId(ctx, a.company), status: (a.status ?? "all") as TxnStatus, sign: a.sign, q: a.q, from: a.from, to: a.to, limit: a.limit ?? 50, offset: a.offset }),
  );

  tool(
    r,
    "update_transaction",
    { title: "Ignore or note a transaction", description: "ignored=true marks a payment as needing no invoice (own transfer, salary, tax, bank charges), with an optional reason; note adds your note.", input: { transactionId: uuid(), ignored: z.boolean().optional(), ignoreReason: z.string().max(200).optional(), note: z.string().max(1000).nullable().optional() }, ...M },
    async ({ transactionId, ignored, ignoreReason, note }) => {
      const [t] = await db.select({ id: schema.bankTransactions.id }).from(schema.bankTransactions).where(eq(schema.bankTransactions.id, transactionId));
      if (!t) fail("Transaction not found");
      if (ignored === undefined && note === undefined) fail("Nothing to change");
      if (ignored !== undefined) {
        await setTransactionIgnored(transactionId, ignored, ignoreReason ?? null);
        await logAs(ctx, ignored ? "billing.txn.ignored" : "billing.txn.unignored", transactionId);
      }
      if (note !== undefined) await setTransactionNote(transactionId, note);
      return { ok: true };
    },
  );

  tool(
    r,
    "find_invoice_mail",
    {
      title: "Find the invoice mail for a payment",
      description: `Mails (sent or received) whose attachment holds this payment's amount, best first, from the inboxes of the bank account's company. Also starts collecting older mail around the payment when needed. Link one with use_mail_for_transaction. ${UNTRUSTED_NOTE}`,
      input: { transactionId: uuid() },
      ...O,
    },
    async ({ transactionId }) => {
      const [t] = await db
        .select({ bankAccountId: schema.bankTransactions.bankAccountId, txnDate: schema.bankTransactions.txnDate, companyId: schema.bankAccounts.companyId })
        .from(schema.bankTransactions)
        .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
        .where(eq(schema.bankTransactions.id, transactionId));
      if (!t) fail("Transaction not found");
      const noInbox = await noInboxMessage(t!.companyId);
      if (noInbox) return { candidates: [], noInbox };
      await ensureHarvestFor(t!.bankAccountId, { from: t!.txnDate, to: t!.txnDate }).catch(() => {});
      return { candidates: await searchMailForTransaction(transactionId, { limit: 10 }), mailCollection: await harvestSummaryForCompany(t!.companyId) };
    },
  );

  tool(
    r,
    "use_mail_for_transaction",
    {
      title: "Link a mail's invoice to a payment",
      description: "Read the invoice in a mail (from find_invoice_mail) and link it to the payment. If the invoice is in another currency the answer says needsAmount: call again with amount = how much of the invoice this payment settles.",
      input: { transactionId: uuid(), messageId: uuid(), attachmentId: uuid().optional(), amount: z.union([z.string(), z.number()]).optional() },
      ...M,
    },
    async ({ transactionId, messageId, attachmentId, amount }) => {
      const res = await linkMailToTransaction(ctx.user, transactionId, { messageId, attachmentId: attachmentId ?? null, settle: settleAmount(amount) });
      if (!res.ok) {
        if (res.needsAmount) return { linked: false, ...res };
        fail(res.error);
      }
      await logAs(ctx, "billing.use_mail", transactionId, { messageId, invoiceId: res.ok ? res.invoiceId : null });
      return res;
    },
  );

  tool(
    r,
    "match_payment",
    {
      title: "Confirm, reject or make a payment match",
      description:
        "confirm / reject a suggested match (matchId from get_invoice or list_transactions; reject also undoes a confirmed one), or link an invoice to a transaction by hand (action=link with invoiceId + transactionId). amount (invoice currency) is needed for a foreign-currency payment.",
      input: { action: z.enum(["confirm", "reject", "link"]), matchId: uuid().optional(), invoiceId: uuid().optional(), transactionId: uuid().optional(), amount: z.union([z.string(), z.number()]).optional() },
      ...M,
    },
    async ({ action, matchId, invoiceId, transactionId, amount }) => {
      const amt = settleAmount(amount);
      if (action === "link") {
        if (!invoiceId || !transactionId) fail("Give invoiceId and transactionId");
        const id = await manualMatch(invoiceId!, transactionId!, amt, ctx.user.id);
        await logAs(ctx, "billing.match.link", id, { invoiceId, transactionId });
        return { matchId: id };
      }
      if (!matchId) fail("Give matchId");
      if (action === "confirm") await confirmMatch(matchId!, ctx.user.id, amt);
      else await rejectMatch(matchId!, ctx.user.id);
      await logAs(ctx, `billing.match.${action}`, matchId);
      return { ok: true };
    },
  );

  tool(r, "run_matching", { title: "Match invoices to payments", description: "Re-run invoice ↔ payment matching now (for one company or all). Returns how many were confirmed / suggested.", input: { company: z.string().optional() }, ...M }, async ({ company }) =>
    runMatching({ companyId: (await companyId(ctx, company)) ?? null }),
  );

  tool(
    r,
    "find_invoices_for_payments",
    {
      title: "Find invoices for unmatched payments",
      description: "Search the mail for the invoice of every unmatched payment (of one bank account or statement, or all). Queued in the background unless now=true (a small batch while you wait).",
      input: { bankAccountId: uuid().optional(), statementId: uuid().optional(), now: z.boolean().optional() },
      ...M,
    },
    async ({ bankAccountId, statementId, now }) => {
      const job = { bankAccountId: bankAccountId ?? null, statementId: statementId ?? null, userId: ctx.user.id };
      if (now) return { queued: false, ...(await findInvoicesForTransactions(job, { maxTxns: 25, maxExtractions: 10 })) };
      await (await getBoss()).send(JOBS.invoiceFind, job, { singletonKey: `find-${statementId ?? bankAccountId ?? "all"}`, retryLimit: 1 });
      return { queued: true };
    },
  );

  tool(r, "mail_collection_status", { title: "Mail collection status", description: "Runs that collect mail with attachments for the invoice finder, newest first.", input: { account: z.string().optional() }, ...O }, async ({ account }) =>
    harvestStatus(account ? (await accountRef(ctx, account)).id : undefined),
  );

  tool(
    r,
    "collect_mail",
    {
      title: "Collect mail for invoices",
      description: "Collect every mail with attachments (sent too) from one inbox, or all inboxes of a company, between two dates, so the invoice finder can search it. Runs in the background.",
      input: { account: z.string().optional(), company: z.string().optional(), fromDate: isoDay(), toDate: isoDay() },
      ...M,
    },
    async ({ account, company, fromDate, toDate }) => {
      if (fromDate > toDate) fail("fromDate is after toDate");
      let ids: string[];
      if (account) ids = [(await accountRef(ctx, account)).id];
      else if (company) {
        ids = (await companyMailboxes((await companyId(ctx, company))!)).map((x) => x.id);
        if (!ids.length) fail("No inbox is connected for this company");
      } else return fail("Give account or company");
      const harvestIds: string[] = [];
      for (const id of ids) harvestIds.push(await startHarvest(id, fromDate, toDate));
      await logAs(ctx, "billing.collect_mail", null, { inboxes: ids.length, fromDate, toDate });
      return { queued: true, harvestIds };
    },
  );
}
