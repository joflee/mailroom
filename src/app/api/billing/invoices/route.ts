import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { MAX_ATTACH_BYTES } from "@/lib/files";
import { createInvoice, InvoiceError, InvoiceInputSchema, listInvoices, zodMessage } from "@/lib/billing/invoices";
import { extractInvoiceFromUpload } from "@/lib/billing/extract";

export const maxDuration = 60;

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const businessCompany = async (id: string) =>
  !!(await db.select({ id: schema.companies.id }).from(schema.companies).where(and(eq(schema.companies.id, id), eq(schema.companies.kind, "business"))))[0];

/** GET ?companyId&direction&status=open,partial&q&from&to&limit — invoices, newest first. */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const p = new URL(req.url).searchParams;
  const companyId = p.get("companyId");
  const direction = p.get("direction");
  const rows = await listInvoices({
    companyId: isUuid(companyId) ? companyId : undefined,
    direction: direction === "received" || direction === "sent" ? direction : undefined,
    status: p.get("status")?.split(",").filter(Boolean),
    q: p.get("q") ?? undefined,
    from: p.get("from") ?? undefined,
    to: p.get("to") ?? undefined,
    limit: Number(p.get("limit")) || undefined,
  });
  return NextResponse.json({ invoices: rows });
}

/**
 * POST JSON (InvoiceInput) — add an invoice by hand.
 * POST multipart { file, companyId?, direction? } — upload a PDF / photo; read by the AI, or on this computer (pdftotext / OCR + rules).
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);

  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File) || file.size === 0) return jsonError("Choose a file");
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const isImage = /^image\/(jpeg|png|webp|gif)$/.test(file.type) || /\.(jpe?g|png|webp|gif)$/i.test(file.name);
    if (!isPdf && !isImage) return jsonError("Upload the invoice as a PDF or a photo (JPG, PNG)");
    if (file.size > (isPdf ? MAX_ATTACH_BYTES : MAX_IMAGE_BYTES)) return jsonError(isPdf ? "Keep PDFs under 25 MB" : "Keep photos under 5 MB", 413);
    const companyId = String(form?.get("companyId") ?? "") || null;
    if (companyId && (!isUuid(companyId) || !(await businessCompany(companyId)))) return jsonError("Pick a company");
    const dir = String(form?.get("direction") ?? "");
    const direction = dir === "received" || dir === "sent" ? dir : null;

    let r;
    try {
      r = await extractInvoiceFromUpload({
        file: { name: file.name, mime: file.type, data: Buffer.from(await file.arrayBuffer()) },
        companyId,
        direction,
        userId: user.id,
      });
    } catch (err) {
      if (err instanceof InvoiceError) return jsonError(err.message, 422);
      console.error("[billing] upload extract", (err as Error).message);
      return jsonError("Couldn't read this file right now. Try again, or type the invoice in by hand.", 502);
    }
    if (r.skipped === "no_company") return jsonError("Couldn't tell which of your companies this invoice is for. Pick the company and upload again.", 422);
    if (r.skipped === "not_invoice" || !r.invoiceId) return jsonError("Couldn't find an invoice total in this file. Type the invoice in by hand.", 422);
    if (r.skipped === "duplicate") return NextResponse.json({ ok: true, id: r.invoiceId, duplicate: true });
    await audit("billing.invoice_added", { userId: user.id, target: r.invoiceId, details: { source: r.reader === "rules" ? "rules" : "upload", file: file.name } });
    return NextResponse.json({ ok: true, id: r.invoiceId, reader: r.reader ?? null });
  }

  const parsed = InvoiceInputSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError(zodMessage(parsed.error));
  if (!(await businessCompany(parsed.data.companyId))) return jsonError("Pick a company");
  try {
    const id = await createInvoice(parsed.data, user.id, { status: "open", source: "manual" });
    await audit("billing.invoice_added", { userId: user.id, target: id, details: { source: "manual", number: parsed.data.invoiceNumber, total: parsed.data.total, currency: parsed.data.currency } });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    if (err instanceof InvoiceError) return jsonError(err.message);
    throw err;
  }
}
