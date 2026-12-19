import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { manualMatch, MatchError } from "@/lib/billing/match";

/** POST { invoiceId, transactionId, amount? } — link an invoice to a bank payment by hand (confirmed right away). */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const b = (await req.json().catch(() => ({}))) as { invoiceId?: string; transactionId?: string; amount?: string | number | null };
  if (!isUuid(b.invoiceId) || !isUuid(b.transactionId)) return jsonError("Pick an invoice and a transaction");
  let amount: string | null = null;
  if (b.amount != null && String(b.amount).trim() !== "") {
    amount = String(b.amount).trim();
    if (!/^[\d,]*\.?\d*$/.test(amount) || !/\d/.test(amount)) return jsonError("Enter the amount as a number, like 1180.00");
  }
  try {
    const id = await manualMatch(b.invoiceId, b.transactionId, amount, user.id);
    return NextResponse.json({ ok: true, id });
  } catch (e) {
    if (e instanceof MatchError) return jsonError(e.message);
    throw e;
  }
}
