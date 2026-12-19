import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { linkMailToTransaction } from "@/lib/billing/linkMail";

// the invoice is read (AI, or on this computer: pdftotext / OCR + rules) while the owner waits
export const maxDuration = 60;

/**
 * POST { messageId, attachmentId?, amount? } — "Use this" on a finder candidate: read the mail's invoice and link it
 * to this payment. `amount` (in the invoice's currency) is how much of it the payment settles, needed when the
 * invoice turns out to be in another currency: then the first call answers 422 { needsAmount, invoiceId, currency }.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/billing/transactions/[id]/use-mail">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as { messageId?: unknown; attachmentId?: unknown; amount?: unknown };
  let settle: string | null = null;
  if (b.amount != null && b.amount !== "") {
    const v = typeof b.amount === "number" ? String(b.amount) : typeof b.amount === "string" ? b.amount.trim().replace(/,/g, "") : "";
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(v) || Number(v) <= 0) return jsonError("Enter the amount as a number, like 1250.00");
    settle = v;
  }
  if (!isUuid(b.messageId)) return jsonError("That mail wasn't found", 404);
  const attachmentId = b.attachmentId == null || b.attachmentId === "" ? null : b.attachmentId;
  if (attachmentId !== null && !isUuid(attachmentId)) return jsonError("That attachment wasn't found", 404);
  const r = await linkMailToTransaction(user, id, { messageId: b.messageId, attachmentId, settle });
  if (!r.ok) {
    const { status, error, invoiceId, needsAmount, currency, remaining } = r;
    return NextResponse.json({ error, invoiceId, needsAmount, currency, remaining }, { status });
  }
  return NextResponse.json(r);
}
