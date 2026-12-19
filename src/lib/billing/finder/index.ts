// Invoice finder: reads the text of mail attachments (PDF text layer via pdftotext/unpdf, local Tesseract OCR for
// scans and images, .docx / .xlsx; no AI, no network) and stores every money amount found in it (and in the mail
// body) so "which mail has this bank amount?" is one indexed query.
// No "server-only": the worker runs JOBS.docIndex through src/lib/billing/jobs.ts.
// Mail bodies and file contents are UNTRUSTED: they are only scanned for numbers here.
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { messagePlainText } from "@/lib/ai/classify";
import { attachmentBytes, SendError } from "@/lib/google/send";
import { readXlsx, XlsxTooLargeError } from "@/lib/billing/parse/xlsx";
import { findMoney, isBankAlert, isBankStatement, isInvoiceLike, sheetText, type FoundMoney } from "./amounts";
import { ocrImages, ocrPdf, OcrTimeoutError, OcrUnavailableError, type OcrResult } from "./ocr";
import { MAX_SCAN_CHARS, pdfToText } from "./pdftext";

const MAX_DOC_BYTES = 15 * 1024 * 1024;
/** text kept in doc_texts (what the ranker reads for the name check) */
const MAX_TEXT_CHARS = 200_000;
const MIN_TEXT_CHARS = 40; // non-space characters; fewer = scanned / image-only PDF
/** OCR text below this mean confidence is noise, not a document */
const MIN_OCR_CONFIDENCE = 45;
/** OCR'd documents per indexDocuments run (each costs ~1-5 s of CPU) */
const OCR_PER_RUN = 20;
/** doc_texts.method of a scan / image left for a later run because the run's OCR budget was spent */
export const OCR_PENDING = "ocr_pending";
/** a file that can't be fetched for a passing reason (rate limit, network) is retried this often before it is recorded as an error */
const MAX_FETCH_TRIES = 5;
const fetchTries = new Map<string, number>();

/** The file couldn't be fetched right now (rate limit, network): the message stays un-indexed and is tried again later. */
export class TransientFetchError extends Error {}

type DocStatus = "ok" | "no_text" | "skipped" | "error";
export type DocMethod = "pdftotext" | "unpdf" | "ocr" | "xlsx" | "docx" | "text" | typeof OCR_PENDING;
/** `text` = the full cleaned text (≤ 2M chars) for the amount scan; only its first 200k chars are stored */
type DocResult = { status: DocStatus; text: string | null; pages: number | null; error: string | null; method?: DocMethod | null; ocrConfidence?: number | null };

/**
 * OCR permission for one call: `ocr: false` never OCRs; `budget.left` is shared across the messages of one run and
 * counts OCR'd documents down (a doc that needed OCR once it is 0 is stored as method "ocr_pending", status no_text).
 */
export type IndexOpts = { ocr?: boolean; budget?: { left: number } };

const isPdf = (a: { filename: string; mime: string | null }) => (a.mime ?? "").toLowerCase() === "application/pdf" || /\.pdf$/i.test(a.filename);
const isImage = (a: { filename: string; mime: string | null }) =>
  (a.mime ?? "").toLowerCase().startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|heif|tiff?|bmp)$/i.test(a.filename);
/** images Tesseract reads (after sharp): the rest (gif, heic, tiff, svg…) stay no_text */
const isOcrImage = (a: { filename: string; mime: string | null }) =>
  /\.(jpe?g|png|webp)$/i.test(a.filename) || /^image\/(png|jpe?g|pjpeg|webp)$/i.test(a.mime ?? "");
const isDocx = (a: { filename: string; mime: string | null }) =>
  /\.docx$/i.test(a.filename) || (a.mime ?? "").toLowerCase().includes("wordprocessingml");
const isXlsx = (a: { filename: string; mime: string | null }) =>
  /\.xlsx$/i.test(a.filename) || (a.mime ?? "").toLowerCase().includes("spreadsheetml.sheet");
/** legacy binary Excel (OLE): not read */
const isXls = (a: { filename: string; mime: string | null }) => /\.xls$/i.test(a.filename) || (a.mime ?? "").toLowerCase() === "application/vnd.ms-excel";
const isPlain = (a: { filename: string; mime: string | null }) =>
  /\.(txt|csv|html?)$/i.test(a.filename) || /^text\/(plain|csv|html)/i.test(a.mime ?? "");

function clean(text: string) {
  return text
    .replace(/\u0000/g, "") // Postgres text can't hold NUL
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlToText(html: string) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8377;/g, "₹")
    .replace(/&euro;/g, "€")
    .replace(/&pound;/g, "£");
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

const nonSpace = (t: string) => t.replace(/\s/g, "").length;

function textResult(raw: string, pages: number | null, method: DocMethod): DocResult {
  const text = clean(raw).slice(0, MAX_SCAN_CHARS);
  if (nonSpace(text) < MIN_TEXT_CHARS) return { status: "no_text", text: text || null, pages, error: null, method };
  return { status: "ok", text, pages, error: null, method };
}

function ocrResult(r: OcrResult, pages: number | null): DocResult {
  const text = clean(r.text).slice(0, MAX_SCAN_CHARS);
  const ok = r.confidence >= MIN_OCR_CONFIDENCE && nonSpace(text) >= MIN_TEXT_CHARS;
  return {
    status: ok ? "ok" : "no_text",
    text: text || null,
    pages,
    error: ok ? null : text ? `OCR text too unsure (confidence ${Math.round(r.confidence)})` : null,
    method: "ocr",
    ocrConfidence: r.confidence,
  };
}

/** OCR when this call may (and the run's budget allows); otherwise the doc waits as "ocr_pending" */
async function tryOcr(run: () => Promise<OcrResult>, fallback: DocResult, opts: IndexOpts): Promise<DocResult> {
  if (opts.ocr === false) return fallback;
  if (opts.budget && opts.budget.left <= 0) return { ...fallback, method: OCR_PENDING, error: "Waiting for OCR" };
  if (opts.budget) opts.budget.left--;
  try {
    return ocrResult(await run(), fallback.pages);
  } catch (e) {
    // OCR not installed here (the app process; the worker has it) or out of time: the docIndex job reads it later
    if (e instanceof OcrUnavailableError) {
      if (opts.budget) opts.budget.left++; // nothing was spent
      return { ...fallback, method: OCR_PENDING, error: e.message };
    }
    if (e instanceof OcrTimeoutError) return { ...fallback, method: OCR_PENDING, error: e.message };
    return { ...fallback, error: `OCR failed: ${errMsg(e)}` };
  }
}

async function readAttachment(a: typeof schema.attachments.$inferSelect, opts: IndexOpts): Promise<DocResult> {
  const kind = isPdf(a) ? "pdf" : isDocx(a) ? "docx" : isXlsx(a) ? "xlsx" : isPlain(a) ? "plain" : isImage(a) ? "image" : null;
  // images other than png / jpeg / webp (gif, heic, tiff…) are not read; archives, calendar invites… neither
  if (kind === "image" && !isOcrImage(a)) return { status: "no_text", text: null, pages: null, error: null };
  if (!kind && isXls(a)) return { status: "skipped", text: null, pages: null, error: "Old Excel format (.xls) is not read: save it as .xlsx" };
  if (!kind) return { status: "skipped", text: null, pages: null, error: null };
  if (a.size != null && a.size > MAX_DOC_BYTES) return { status: "skipped", text: null, pages: null, error: "File is over 15 MB" };

  let data: Buffer;
  try {
    data = (await attachmentBytes(a.id)).data;
    fetchTries.delete(a.id);
  } catch (e) {
    // not stored / gone for good (SendError), or tried often enough: record it; else leave the mail pending
    const tries = (fetchTries.get(a.id) ?? 0) + 1;
    if (!(e instanceof SendError) && tries < MAX_FETCH_TRIES) {
      fetchTries.set(a.id, tries);
      if (fetchTries.size > 10_000) fetchTries.clear();
      throw new TransientFetchError(`Could not get ${a.filename} right now: ${errMsg(e)}`);
    }
    fetchTries.delete(a.id);
    return { status: "error", text: null, pages: null, error: `Could not get the file: ${errMsg(e)}` };
  }
  if (data.length > MAX_DOC_BYTES) return { status: "skipped", text: null, pages: null, error: "File is over 15 MB" };

  try {
    if (kind === "image") return await tryOcr(() => ocrImages([data]), { status: "no_text", text: null, pages: 1, error: null }, opts);
    if (kind === "pdf") {
      const p = await pdfToText(data);
      const r = textResult(p.text, p.pages, p.method);
      // no text layer (scan, photo, image-only bank confirmation): read the first pages' pixels
      if (r.status === "no_text") return await tryOcr(() => ocrPdf(data), r, opts);
      return r;
    }
    if (kind === "docx") {
      const mammoth = await import("mammoth");
      return textResult((await mammoth.extractRawText({ buffer: data })).value, null, "docx");
    }
    if (kind === "xlsx") return textResult(sheetText(await readXlsx(data)), null, "xlsx");
    const s = data.toString("utf8");
    return textResult(/\.html?$/i.test(a.filename) || /html/i.test(a.mime ?? "") ? htmlToText(s) : s, null, "text");
  } catch (e) {
    if (e instanceof XlsxTooLargeError) return { status: "skipped", text: null, pages: null, error: e.message };
    // encrypted / broken PDFs, bad zips
    return { status: "error", text: null, pages: null, error: `Could not read the file: ${errMsg(e)}` };
  }
}

/** Reads one message's body + attachments and replaces its docTexts / docAmounts rows. */
export async function indexMessage(messageId: string, opts: IndexOpts = {}): Promise<{ docs: number; amounts: number }> {
  const [row] = await db
    .select({ m: schema.messages, billing: schema.companies.billing })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .leftJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
    .where(eq(schema.messages.id, messageId));
  if (!row) return { docs: 0, amounts: 0 };
  const m = row.m;
  const defaultCurrency = row.billing?.baseCurrency || undefined; // only decides what a bare "$" means

  const atts = await db.select().from(schema.attachments).where(eq(schema.attachments.messageId, messageId));

  type AmountRow = typeof schema.docAmounts.$inferInsert;
  const amountRows: AmountRow[] = [];
  const push = (attachmentId: string | null, list: FoundMoney[]) => {
    for (const f of list)
      amountRows.push({ messageId, attachmentId, amountMinor: f.minor, currency: f.currency, kind: f.kind, context: f.context.replace(/\u0000/g, "") });
  };

  // mail body (subject too: "Invoice for $5,000"); a bank's transaction alert holds the payment itself, not an invoice
  const body = clean(`${m.subject ?? ""}\n${messagePlainText(m)}`).slice(0, MAX_SCAN_CHARS);
  if (!isBankAlert(body) && !isBankStatement(body)) push(null, findMoney(body, { defaultCurrency }));

  const docRows: (typeof schema.docTexts.$inferInsert)[] = [];
  for (const a of atts) {
    let r: DocResult;
    try {
      r = await readAttachment(a, opts);
    } catch (e) {
      if (e instanceof TransientFetchError) throw e; // nothing written: the message stays pending
      r = { status: "error", text: null, pages: null, error: errMsg(e) };
    }
    // a bank / card statement holds every bank amount: keep its text, but never offer it as an invoice
    const statement = r.status === "ok" && !!r.text && isBankStatement(r.text);
    const invoiceLike = r.status === "ok" && !!r.text && !statement && isInvoiceLike(r.text);
    const stored = r.text ? r.text.slice(0, MAX_TEXT_CHARS) : r.text;
    docRows.push({
      attachmentId: a.id,
      messageId,
      status: r.status,
      text: stored,
      pages: r.pages,
      invoiceLike,
      method: r.method ?? null,
      ocrConfidence: r.ocrConfidence ?? null,
      error: statement ? "Bank statement: amounts not indexed" : r.error,
      extractedAt: new Date(),
    });
    if (r.status === "ok" && r.text && !statement) push(a.id, findMoney(r.text, { defaultCurrency }));
  }

  await db.transaction(async (tx) => {
    await tx.delete(schema.docAmounts).where(eq(schema.docAmounts.messageId, messageId));
    await tx.delete(schema.docTexts).where(eq(schema.docTexts.messageId, messageId));
    if (docRows.length) await tx.insert(schema.docTexts).values(docRows);
    for (let i = 0; i < amountRows.length; i += 500) await tx.insert(schema.docAmounts).values(amountRows.slice(i, i + 500));
  });
  return { docs: docRows.length, amounts: amountRows.length };
}

/**
 * Indexes the given messages, or by default the newest messages that have attachments and no docTexts rows yet, then
 * the ones whose scans waited for OCR. At most 20 documents are OCR'd per run (`ocr: false` = none).
 * One bad file / message never stops the run.
 */
export async function indexDocuments(opts: { messageIds?: string[]; limit?: number; ocr?: boolean } = {}): Promise<{ indexed: number }> {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000));
  let ids: string[];
  if (opts.messageIds?.length) {
    ids = [...new Set(opts.messageIds)].slice(0, limit);
  } else {
    const rows = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.blocked, false),
          sql`exists (select 1 from ${schema.attachments} a where a.message_id = ${schema.messages.id})`,
          sql`not exists (select 1 from ${schema.docTexts} d where d.message_id = ${schema.messages.id})`,
        ),
      )
      .orderBy(desc(schema.messages.receivedAt))
      .limit(limit);
    ids = rows.map((r) => r.id);
    if (ids.length < limit && opts.ocr !== false) {
      const pending = await db
        .selectDistinct({ id: schema.docTexts.messageId, at: schema.messages.receivedAt })
        .from(schema.docTexts)
        .innerJoin(schema.messages, eq(schema.messages.id, schema.docTexts.messageId))
        .where(and(eq(schema.docTexts.method, OCR_PENDING), eq(schema.messages.blocked, false)))
        .orderBy(desc(schema.messages.receivedAt))
        .limit(Math.min(OCR_PER_RUN, limit - ids.length));
      ids.push(...pending.map((r) => r.id));
    }
  }
  return runIndex(ids, { ocr: opts.ocr, budget: { left: OCR_PER_RUN } });
}

async function runIndex(ids: string[], opts: IndexOpts): Promise<{ indexed: number; failed: number }> {
  let indexed = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      await indexMessage(id, opts);
      indexed++;
    } catch (e) {
      failed++;
      console.error("[finder] index failed", id, errMsg(e));
    }
  }
  return { indexed, failed };
}

/**
 * Re-reads already indexed messages with the current readers (pdftotext / OCR), e.g. after a reader upgrade.
 * `onlyMethod`: only messages with a doc read by that method (`null` = rows from before methods were recorded);
 * omitted = every indexed message. `ocrLimit` caps OCR'd docs for the whole run (default 500). Oldest-indexed first.
 */
export async function reindexAll(
  opts: { onlyMethod?: string | null; limit?: number; ocrLimit?: number } = {},
): Promise<{ messages: number; indexed: number; failed: number }> {
  const filter =
    opts.onlyMethod === undefined ? sql`true` : opts.onlyMethod === null ? sql`d.method is null` : sql`d.method = ${opts.onlyMethod}`;
  const rows = await db.execute<{ id: string }>(sql`
    select d.message_id as id from ${schema.docTexts} d
    join ${schema.messages} m on m.id = d.message_id
    where m.blocked = false and ${filter}
    group by d.message_id
    order by min(d.extracted_at)
    limit ${Math.max(1, Math.min(opts.limit ?? 100_000, 100_000))}`);
  const ids = [...rows].map((r) => r.id);
  const r = await runIndex(ids, { budget: { left: opts.ocrLimit ?? 500 } });
  return { messages: ids.length, ...r };
}
