# Billing module — shared contract (all agents code against this)

Tables: see `src/db/schema.ts` (bottom: bankAccounts, bankStatements, bankTransactions, invoices, invoiceMatches; companies.billing = BillingProfile).
Money: numeric columns are strings in Drizzle (mode "string"). Do arithmetic in integer paise/cents via `src/lib/billing/money.ts`
(`toMinor(s: string|number): bigint`, `fromMinor(n: bigint): string` "123.45", `formatMoney(amount: string, currency: string): string`). NEVER float-add money.
Bank transaction sign: amount > 0 = credit (money in), < 0 = debit (money out).
Invoice direction: "received" = a bill we must pay (matches DEBITS); "sent" = we invoiced a customer (matches CREDITS).
Invoice status: review (AI found, unconfirmed) | open | partial | paid | void. Only open/partial invoices are auto-matched; review invoices may get *suggested* matches but never auto-confirmed.
Access: Billing is OWNER-ONLY everywhere (pages use `requireOwner()` from `@/lib/auth/session`; API routes: `apiUser(req)` then `if (user.role !== "owner") return jsonError("Owner only", 403)`).

## Module ownership & exported functions (exact signatures)

### src/lib/billing/money.ts  (agent: MATCH)
  toMinor, fromMinor, formatMoney, sumMinor(list: string[]): bigint

### src/lib/billing/invoices.ts + src/lib/billing/extract.ts  (agent: INVOICES)
  extractInvoiceFromMessage(job: BillingExtractJob): Promise<{ invoiceId: string | null; skipped?: string }>
     - reads message body + PDF/image attachments (Claude native PDF/image input, base64 doc blocks; fallback unpdf text), returns structured fields,
       inserts invoice (status "review" when job.auto, "open" when user-triggered), dedupes on (companyId, direction, counterparty, invoiceNumber) and on (messageId, attachmentId).
       Company: job.companyId ?? the mail account's company (personal inbox → AI picks among business companies using names/aliases/GSTIN, else null → skipped).
       Direction: job.direction ?? (message.isOutgoing ? "sent" : "received") refined by AI (our GSTIN/name appears as seller → sent).
  shouldAutoExtract(messageId: string, category: string | null): Promise<boolean>  — true for vendor_billing incoming mail and outgoing mail with a PDF attachment whose name/subject looks like an invoice; false if an invoice row already exists for that message.
  createInvoice(input: InvoiceInput, userId: string|null): Promise<string>; updateInvoice(id, patch: Partial<InvoiceInput> & {status?}): Promise<void>; deleteInvoice(id): Promise<void>
  listInvoices(filter: { companyId?: string; direction?: "received"|"sent"; status?: string|string[]; q?: string; from?: string; to?: string; limit?: number }): Promise<InvoiceRow[]>  (InvoiceRow = invoice + companyName + matchedTxnCount)
  getInvoice(id): Promise<{ invoice, company, matches: (match + txn + bankAccountName)[] } | null>
  invoicesForMessage(messageId): Promise<Invoice[]>
  InvoiceInput zod schema exported as `InvoiceInputSchema`.

### src/lib/billing/statements.ts + src/lib/billing/parse/*.ts  (agent: STATEMENTS)
  parseStatement(statementId: string): Promise<{ inserted: number; duplicates: number }>  — reads file, CSV/XLSX: detect header row & map columns (date, narration, ref, debit, credit, single amount + Dr/Cr, balance), handles Indian formats (DD/MM/YY, DD-MMM-YYYY, "1,23,456.78", "Dr"/"Cr" suffix) and US (MM/DD/YYYY, "(12.50)" negatives); falls back to AI for unknown layouts and for PDFs (unpdf text → Claude in chunks, structured output). Validates with running balance when present. Sets status/period/txnCount/duplicateCount. Inserts with onConflictDoNothing on dedupe hash. Finally enqueues JOBS.billingMatch { bankAccountId }.
  createBankAccount / updateBankAccount / listBankAccounts(companyId?) / deleteBankAccount
  listTransactions(filter: { bankAccountId?: string; companyId?: string; status?: "unmatched"|"matched"|"suggested"|"ignored"|"all"; q?: string; from?: string; to?: string; limit?: number; offset?: number })
  setTransactionIgnored(id, ignored: boolean, reason?: string)

### src/lib/billing/match.ts  (agent: MATCH)
  runMatching(opts: BillingMatchJob): Promise<{ confirmed: number; suggested: number }>
     - candidate pairs: same company, invoice.currency == account currency (cross-currency: allow with 3% tolerance + flag), sign matches direction,
       txnDate within [issueDate - 5d, (dueDate ?? issueDate) + 60d].
     - score: amount (exact total, total − TDS, remaining balance, within 1% for gateway/FX fees), invoice number in narration, counterparty name/alias token overlap with narration/counterparty, date proximity.
     - one transaction paying several invoices (subset-sum over same counterparty open invoices, ≤ 8) and part payments.
     - auto-confirm only when score ≥ 0.9 AND unique best candidate on both sides AND invoice status open/partial; else insert "suggested". Never touch rejected pairs again.
     - optional AI tie-breaker (classify model) for ambiguous top-2 candidates.
  confirmMatch(matchId, userId), rejectMatch(matchId, userId), manualMatch(invoiceId, transactionId, amount: string|null, userId) — each calls recomputeInvoicePaid.
  recomputeInvoicePaid(invoiceId): Promise<void>  — paidAmount = sum(confirmed); status → paid / partial / open (never changes review/void).
  billingSummary(companyId?: string): per company & currency: payable outstanding, receivable outstanding, overdue counts, review count, unmatched txn count, suggested match count.

### src/lib/billing/jobs.ts  (pre-written by lead — wires the worker)

### API routes (agent owning the lib owns its routes), all under src/app/api/billing/
  INVOICES:   POST /api/billing/invoices (create manual / multipart upload with file → AI extract), GET (list),
              GET|PATCH|DELETE /api/billing/invoices/[id], GET /api/billing/invoices/[id]/file (stream the PDF: attachment via attachmentBytes() or filePath),
              POST /api/billing/from-mail { messageId, attachmentId?, direction?, companyId? } → runs extractInvoiceFromMessage synchronously (user waiting, ≤ 60s) and returns { invoiceId }.
  STATEMENTS: GET|POST /api/billing/bank-accounts, PATCH|DELETE /api/billing/bank-accounts/[id],
              POST /api/billing/statements (multipart: bankAccountId + file; saveFile("billing", …); insert row; enqueue JOBS.billingStatement), GET /api/billing/statements?bankAccountId=,
              DELETE /api/billing/statements/[id] (deletes its transactions too, and their matches),
              GET /api/billing/transactions, PATCH /api/billing/transactions/[id] { ignored, ignoreReason, note }
  MATCH:      POST /api/billing/matches { invoiceId, transactionId, amount? } (manual), PATCH /api/billing/matches/[id] { action: "confirm"|"reject" }, POST /api/billing/match-run { companyId? } (enqueue), GET /api/billing/summary

### UI (agent: UI) — pages only call the lib functions above (server components) and the API routes (client components).

## Added: mail scan ledger (table `billingScans`, PK messageId)
INVOICES agent also exports from src/lib/billing/extract.ts:
  scanMailForInvoices(opts: { days: number; limit: number }): Promise<{ queued: number; messageIds: string[] }>
     - candidates: (outgoing mail with a PDF/image attachment and invoice-like subject/filename: invoice|bill|tax invoice|proforma|receipt|INV-…)
       OR (incoming mail classified vendor_billing with attachment or amount-like body), in the last `days`, with NO billingScans row and no invoice row. Newest first, `limit`.
       Inserts nothing itself (the extract job writes billingScans with the result). Skip blocked/hidden mail.
  extractInvoiceFromMessage MUST upsert a billingScans row for every outcome (invoice / not_invoice / no_company / duplicate / error),
  and shouldAutoExtract returns false when a billingScans row exists.
  When AI says the mail is a payment receipt/confirmation (not an invoice), result "not_invoice" (a later version may use these as payment evidence).

# Invoice finder (bank line → the mail whose attachment has that amount)

Tables (schema.ts bottom): docTexts (attachment text, status ok|no_text|skipped|error, invoiceLike), docAmounts (messageId, attachmentId|null=body, amountMinor bigint, currency, kind total|other, context), mailHarvests (accountId, fromDate, toDate, status, cursor, listed/stored/indexed counts).
Queues (src/lib/queue.ts): JOBS.mailHarvest {harvestId}, JOBS.docIndex {messageIds?, limit?}, JOBS.invoiceFind {bankAccountId?, statementId?, transactionIds?, userId?}. Wired in src/lib/billing/jobs.ts by the lead.

FACTS: the only live mailbox is Zoho over MCP (provider "zoho_mcp"); the app holds just Nov 2026 of its mail and its sync never reads Sent. The Zoho MCP server has NO search tool, but `ZohoMail_list_mails` takes query_params { hasAttachment: true, includeSent: true, folderId?, limit ≤ 200, start (1-based), sortBy "time", sortOrder false, fields } and `ZohoMail_get_mail_attachment` / `getOriginal` exist (see src/lib/zoho/mail.ts, src/lib/zoho/sync.ts for how mails are listed, converted and stored with attachments cached to FILES_DIR). Gmail: users.messages.list q supports `has:attachment after:YYYY/MM/DD before:… in:anywhere` (and `-in:chats`), Gmail full-text-indexes PDF contents. IMAP: imapflow SEARCH since/before over INBOX + the Sent folder (accounts.imap.sentFolder), attachments from BODYSTRUCTURE.

## Module ownership & exports

### src/lib/billing/finder/amounts.ts  (agent: INDEX) — PURE, no DB
  findMoney(text: string, opts?: { defaultCurrency?: string }): { minor: bigint; currency: string | null; kind: "total" | "other"; context: string }[]
    - money = numbers with 2 decimals ("1,01,500.50", "101,500.50", "101500.50", "101.500,50" EU) or currency-tagged integers ("$5,000", "USD 5000", "₹ 12,000", "Rs. 12000/-", "INR 12,000.00"); ignore bare integers without a currency, dates, phone numbers, GSTIN/PAN, invoice numbers, percentages, quantities x rate lines are fine to keep as "other".
    - kind "total" when within the same line / ~40 chars after words: total, grand total, amount due, balance due, total due, amount payable, net payable, invoice total, total amount, amount (USD), to pay, total (incl. tax).
    - dedupe identical (minor, kind) per document; cap 400 per doc.
  isInvoiceLike(text: string): boolean
### src/lib/billing/finder/index.ts  (agent: INDEX)
  indexMessage(messageId: string): Promise<{ docs: number; amounts: number }>  — body amounts (attachmentId null) + each PDF/image attachment: bytes via attachmentBytes() (src/lib/google/send.ts; works when cachedPath is set or Gmail) → unpdf text → docTexts + docAmounts (replace that message's rows). Images & PDFs without a text layer → status no_text (no AI here). Size cap 15 MB.
  indexDocuments(opts: { messageIds?: string[]; limit?: number }): Promise<{ indexed: number }>  — default: messages with attachments and no docTexts rows, newest first.
### src/lib/billing/finder/harvest.ts  (agent: HARVEST)
  startHarvest(accountId: string, fromDate: string, toDate: string): Promise<string>  — insert mailHarvests row, enqueue JOBS.mailHarvest; reuse a running/queued one for the same account+overlapping range.
  runHarvest(harvestId: string): Promise<{ listed: number; stored: number }>  — provider adapter lists every mail WITH ATTACHMENTS (incl. Sent) in [fromDate, toDate], stores the ones not yet in `messages` (unique (accountId, gmailId) — use the same id scheme as the provider's normal sync: Zoho uses zohoId()) through the normal store path with isRead=true, NOT calling onNew (no classify, no push), caching PDF/image attachments to disk like Zoho sync does; then calls indexMessage for each new or not-yet-indexed message. Saves cursor/progress after each page so a restart resumes; respects provider rate limits (sequential pages, small delay, backoff on 429). Stops paging once mails are older than fromDate (lists are newest first).
  harvestStatus(accountId?: string): Promise<MailHarvest rows newest first>
### src/lib/billing/finder/search.ts  (agent: SEARCH) — scoring core pure in src/lib/billing/finder/rank.ts
  searchMailForTransaction(transactionId: string, opts?: { limit?: number }): Promise<FinderCandidate[]>
  FinderCandidate = { messageId, attachmentId: string | null, filename: string | null, subject, from, to, isOutgoing, receivedAt, amountMinor: string, matchKind: "exact_total"|"exact"|"tds"|"fee"|"wire_fee", context, score: number (0..1), reasons: string[], alreadyInvoiceId: string | null }
    - targets for |txn| = A (minor): exact A; credits (money in, sent invoices): T with T−A ∈ TDS (T×1%, 2%, 10% of T/1.18 or of T) ±1, gateway fee (A ≤ T ≤ A×1.045 + 50 cents/₹), wire fee (T − A ∈ [500, 5000] cents for USD); debits: exact, T−A ≤ 1% (FX / card fees) weaker.
    - window: receivedAt ∈ [txnDate − 120d, txnDate + 10d]; direction: credit → outgoing mails first, also incoming from the payer (remittance advice) weaker; debit → incoming mails.
    - same company ONLY: the message's inbox is linked to the bank account's company (accounts.companyId) or lists it in accounts.alsoCompanyIds ("Also used for" on the Accounts page) — see inboxServes(); personal, unassigned and other companies' inboxes are never read.
    - score = amount kind (exact_total 0.5, exact 0.35, tds/fee 0.3, wire_fee 0.25) + counterparty (narration/counterparty tokens vs from/to name + email domain + doc text, stop-words like match.ts/score.ts) up to 0.3 + date proximity up to 0.1 + invoiceLike 0.1; −0.2 if direction is the weak kind; currency mismatch with the doc's printed currency −0.3.
    - currency: doc amounts with currency null or equal to the bank account currency.
  findInvoicesForTransactions(job: InvoiceFindJob): Promise<{ checked: number; created: number; suggested: number }>  — for unmatched non-ignored txns in scope: run search; if top score ≥ 0.75 AND (no 2nd or 2nd < top − 0.15) AND the doc isn't already an invoice → extractInvoiceFromMessage({ messageId, attachmentId, direction: credit?"sent":"received", companyId, auto: true }) then insert a "suggested" invoice_match (never confirmed) via the match module (use runMatching({invoiceId}) or a direct suggested insert with reason "Found in mail: …"). If the doc already is an invoice → just suggest the match. Bounded: max 200 txns per run, max 40 AI extractions per run.
  Before searching a bank account's period, ensure a harvest covering [periodFrom − 120d, periodTo] exists for every mailbox of that company (startHarvest) — if a harvest is still running, search what's indexed and report it.
### API (agent: SEARCH): GET /api/billing/transactions/[id]/find-invoice → { candidates, harvest: {status, listed, stored, indexed} | null }; POST /api/billing/transactions/[id]/use-mail { messageId, attachmentId? } → extract (user-triggered, not auto) + manualMatch → { invoiceId, matchId }; POST /api/billing/find-invoices { bankAccountId? statementId? } → enqueue JOBS.invoiceFind (+ ?now=1 runs sync up to 25 txns); POST /api/billing/harvest { accountId?, companyId?, fromDate, toDate } → startHarvest (+?now=1 runs one page synchronously); GET /api/billing/harvest → status. All owner-only.
### UI (agent: UI): in the Bank tab transaction "Find invoice" flow, show the mail candidates (subject, from/to, date, matched amount + context, reasons, score as Strong/Possible, PDF preview link /api/attachments/<id>?inline=1, mail link /m/<messageId>), "Use this" → use-mail, plus the existing manual invoice picker below. Bank tab: "Find invoices in mail" button per account/statement → find-invoices, progress of mail collection (poll /api/billing/harvest every 5 s while running): "Reading mail: 1,240 mails with attachments, 380 PDFs read".

# Local invoice reader (no AI API)
Text: pdftotext -layout (poppler) → unpdf fallback (finder/pdftext.ts); image PDFs / screenshots: local Tesseract OCR (finder/ocr.ts, pages rendered by pdftoppm).
Fields: parseInvoiceText (finder/invoiceRules.ts, pure) + hints from the bank line and vendor_profiles (billing/vendors.ts, learned when the owner confirms or edits).
Setting billing_reader: "auto" (AI when a key is set, else local) | "local". Local results: source "rules", status "review". "Read with AI" only fills empty fields.
