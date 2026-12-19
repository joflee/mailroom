import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { BankAccountInputSchema, StatementError, createBankAccount, listBankAccounts } from "@/lib/billing/statements";

/** GET ?companyId= — bank / card / wallet / gateway accounts with transaction counts. */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const companyId = new URL(req.url).searchParams.get("companyId");
  if (companyId && !isUuid(companyId)) return jsonError("Unknown company");
  return NextResponse.json({ accounts: await listBankAccounts(companyId ?? undefined) });
}

/** POST { companyId, name, bankName?, accountLast4?, currency?, kind? } — only the last 4 digits of a number are kept. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const parsed = BankAccountInputSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError(z.prettifyError(parsed.error));
  try {
    const id = await createBankAccount(parsed.data);
    await audit("billing.bank_account.created", { userId: user.id, target: id, details: { name: parsed.data.name, companyId: parsed.data.companyId } });
    return NextResponse.json({ ok: true, id });
  } catch (e) {
    if (e instanceof StatementError) return jsonError(e.message);
    throw e;
  }
}
