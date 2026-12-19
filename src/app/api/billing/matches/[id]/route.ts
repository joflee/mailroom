import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { confirmMatch, MatchError, rejectMatch } from "@/lib/billing/match";

/**
 * PATCH { action: "confirm" | "reject", amount? } — accept or turn down a suggested match (reject also undoes a confirmed one).
 * amount (invoice currency) is required to confirm a foreign-currency payment.
 */
export async function PATCH(req: Request, ctx: RouteContext<"/api/billing/matches/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as { action?: string; amount?: string | number | null };
  let amount: string | null = null;
  if (b.amount != null && String(b.amount).trim() !== "") {
    amount = String(b.amount).replace(/,/g, "").trim();
    if (!/^\d*\.?\d*$/.test(amount) || !/\d/.test(amount)) return jsonError("Enter the amount as a number, like 1180.00");
  }
  try {
    if (b.action === "confirm") await confirmMatch(id, user.id, amount);
    else if (b.action === "reject") await rejectMatch(id, user.id);
    else return jsonError("Unknown action");
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof MatchError) return jsonError(e.message, e.message === "Match not found" ? 404 : 400);
    throw e;
  }
}
