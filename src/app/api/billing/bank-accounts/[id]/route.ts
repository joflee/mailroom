import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { BankAccountInputSchema, StatementError, deleteBankAccount, updateBankAccount } from "@/lib/billing/statements";

async function exists(id: string) {
  const [a] = await db.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.id, id));
  return !!a;
}

/** PATCH { name?, bankName?, accountLast4?, currency?, kind?, archived?, companyId? } */
export async function PATCH(req: Request, ctx: RouteContext<"/api/billing/bank-accounts/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await exists(id))) return jsonError("Not found", 404);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = BankAccountInputSchema.partial().safeParse(body);
  if (!parsed.success) return jsonError(z.prettifyError(parsed.error));
  try {
    // pass the raw keys through so "clear this field" (null) is told apart from "not sent"
    await updateBankAccount(id, body as Parameters<typeof updateBankAccount>[1]);
  } catch (e) {
    if (e instanceof StatementError) return jsonError(e.message);
    throw e;
  }
  await audit("billing.bank_account.updated", { userId: user.id, target: id, details: Object.keys(body) });
  return NextResponse.json({ ok: true });
}

/** DELETE — removes the account, its statements and transactions (matched invoices go back to unpaid / part-paid). */
export async function DELETE(req: Request, ctx: RouteContext<"/api/billing/bank-accounts/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await exists(id))) return jsonError("Not found", 404);
  await deleteBankAccount(id);
  await audit("billing.bank_account.deleted", { userId: user.id, target: id });
  return NextResponse.json({ ok: true });
}
