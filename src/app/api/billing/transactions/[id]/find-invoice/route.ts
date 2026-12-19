import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { ensureHarvestFor, harvestSummaryForCompany, noInboxMessage, searchMailForTransaction } from "@/lib/billing/finder/search";

/**
 * GET — the mails (sent or received) whose attachment holds this payment's amount, best first, plus how far
 * mail collection has got. Also starts collecting the mail around this payment when that was never done.
 * Only the inboxes linked to the bank account's company are read: without one, { candidates: [], noInbox: "…" }.
 */
export async function GET(req: Request, ctx: RouteContext<"/api/billing/transactions/[id]/find-invoice">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const [t] = await db
    .select({ bankAccountId: schema.bankTransactions.bankAccountId, txnDate: schema.bankTransactions.txnDate, companyId: schema.bankAccounts.companyId })
    .from(schema.bankTransactions)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.bankTransactions.bankAccountId))
    .where(eq(schema.bankTransactions.id, id));
  if (!t) return jsonError("Not found", 404);

  const noInbox = await noInboxMessage(t.companyId);
  if (noInbox) return NextResponse.json({ candidates: [], harvest: null, noInbox });

  try {
    // this line's window only ([date − 120 days, date + 10 days]), not the account's whole history
    await ensureHarvestFor(t.bankAccountId, { from: t.txnDate, to: t.txnDate });
  } catch (e) {
    console.error("[finder] harvest start failed", (e as Error).message);
  }
  const candidates = await searchMailForTransaction(id, { limit: 10 });
  const harvest = await harvestSummaryForCompany(t.companyId);
  return NextResponse.json({ candidates, harvest, noInbox: null });
}
