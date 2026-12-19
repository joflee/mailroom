import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { setTransactionIgnored, setTransactionNote } from "@/lib/billing/statements";

/** PATCH { ignored?, ignoreReason?, note? } — mark a payment as not needing an invoice (own transfer, salary, tax…) or add a note. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/billing/transactions/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const [t] = await db.select({ id: schema.bankTransactions.id }).from(schema.bankTransactions).where(eq(schema.bankTransactions.id, id));
  if (!t) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as { ignored?: unknown; ignoreReason?: unknown; note?: unknown };
  if (b.ignored === undefined && b.note === undefined) return jsonError("Nothing to change");
  if (b.ignored !== undefined) {
    if (typeof b.ignored !== "boolean") return jsonError("ignored must be true or false");
    await setTransactionIgnored(id, b.ignored, typeof b.ignoreReason === "string" ? b.ignoreReason : null);
    await audit(b.ignored ? "billing.txn.ignored" : "billing.txn.unignored", { userId: user.id, target: id });
  }
  if (b.note !== undefined) await setTransactionNote(id, typeof b.note === "string" ? b.note : null);
  return NextResponse.json({ ok: true });
}
