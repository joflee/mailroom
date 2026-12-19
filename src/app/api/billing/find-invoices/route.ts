import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { JOBS, getBoss, type InvoiceFindJob } from "@/lib/queue";
import { findInvoicesForTransactions } from "@/lib/billing/finder/search";

// ?now=1 runs a small batch inside the request (no worker running); AI reads take a while each.
export const maxDuration = 300;

/** POST { bankAccountId?, statementId? } — look for the invoice of every unmatched payment in the mail. Queued unless ?now=1. */
export async function POST(req: NextRequest) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const b = (await req.json().catch(() => ({}))) as { bankAccountId?: unknown; statementId?: unknown };
  const bankAccountId = b.bankAccountId == null || b.bankAccountId === "" ? null : b.bankAccountId;
  const statementId = b.statementId == null || b.statementId === "" ? null : b.statementId;
  if (bankAccountId !== null) {
    if (!isUuid(bankAccountId)) return jsonError("Unknown bank account", 404);
    const [a] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, bankAccountId));
    if (!a) return jsonError("Unknown bank account", 404);
  }
  if (statementId !== null) {
    if (!isUuid(statementId)) return jsonError("Unknown statement", 404);
    const [s] = await db.select({ id: schema.bankStatements.id }).from(schema.bankStatements).where(eq(schema.bankStatements.id, statementId));
    if (!s) return jsonError("Unknown statement", 404);
  }

  const job: InvoiceFindJob = { bankAccountId, statementId, userId: user.id };
  if (req.nextUrl.searchParams.get("now") === "1") {
    const r = await findInvoicesForTransactions(job, { maxTxns: 25, maxExtractions: 10 });
    return NextResponse.json({ ok: true, queued: false, ...r });
  }
  const boss = await getBoss();
  await boss.send(JOBS.invoiceFind, job, { singletonKey: `find-${statementId ?? bankAccountId ?? "all"}`, retryLimit: 1 });
  return NextResponse.json({ ok: true, queued: true });
}
