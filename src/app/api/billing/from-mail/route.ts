import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError, messageVisible } from "@/lib/api";
import { audit } from "@/lib/audit";
import { extractInvoiceFromMessage } from "@/lib/billing/extract";
import { InvoiceError } from "@/lib/billing/invoices";

export const maxDuration = 60;

/**
 * POST { messageId, attachmentId?, direction?, companyId? } — "Add to Billing" on a mail: read it now (the AI when
 * Settings allow it and a key is set, else on this computer). The owner's picks go to the reader as hints.
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const b = (await req.json().catch(() => ({}))) as { messageId?: unknown; attachmentId?: unknown; direction?: unknown; companyId?: unknown };
  if (!isUuid(b.messageId) || !(await messageVisible(user, b.messageId))) return jsonError("Not found", 404);
  const attachmentId = b.attachmentId == null || b.attachmentId === "" ? null : b.attachmentId;
  if (attachmentId !== null) {
    if (!isUuid(attachmentId)) return jsonError("Not found", 404);
    const [a] = await db
      .select({ id: schema.attachments.id })
      .from(schema.attachments)
      .where(and(eq(schema.attachments.id, attachmentId), eq(schema.attachments.messageId, b.messageId)));
    if (!a) return jsonError("Not found", 404);
  }
  const companyId = b.companyId == null || b.companyId === "" ? null : b.companyId;
  if (companyId !== null) {
    if (!isUuid(companyId)) return jsonError("Pick a company");
    const [c] = await db.select({ id: schema.companies.id }).from(schema.companies).where(and(eq(schema.companies.id, companyId), eq(schema.companies.kind, "business")));
    if (!c) return jsonError("Pick a company");
  }
  const direction = b.direction === "received" || b.direction === "sent" ? b.direction : null;

  let r;
  try {
    r = await extractInvoiceFromMessage(
      { messageId: b.messageId, attachmentId, direction, companyId, userId: user.id, auto: false },
      { hints: { ...(direction ? { direction } : {}), ...(companyId ? { companyId } : {}) } },
    );
  } catch (err) {
    if (err instanceof InvoiceError) return jsonError(err.message, 422);
    console.error("[billing] from-mail", (err as Error).message);
    return jsonError("Couldn't read this mail right now. Try again in a minute.", 502);
  }
  if (r.skipped === "no_company") return jsonError("Couldn't tell which of your companies this invoice is for. Pick the company and try again.", 422);
  if (r.skipped === "duplicate") return NextResponse.json({ ok: true, invoiceId: r.invoiceId, duplicate: true });
  if (!r.invoiceId) return jsonError("Couldn't find an invoice total in this mail. You can add it by hand in Billing.", 422);
  await audit("billing.invoice_added", { userId: user.id, target: r.invoiceId, details: { source: r.reader === "rules" ? "rules" : "mail", messageId: b.messageId } });
  return NextResponse.json({ ok: true, invoiceId: r.invoiceId, reader: r.reader ?? null });
}
