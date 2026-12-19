import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { listTransactions, type TxnStatus } from "@/lib/billing/statements";

const STATUSES: TxnStatus[] = ["unmatched", "matched", "suggested", "ignored", "open", "all"];

/** GET ?bankAccountId=&companyId=&status=&sign=credit|debit&q=&from=&to=&limit=&offset= → { rows, total } */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const sp = new URL(req.url).searchParams;
  const bankAccountId = sp.get("bankAccountId") || undefined;
  const companyId = sp.get("companyId") || undefined;
  if ((bankAccountId && !isUuid(bankAccountId)) || (companyId && !isUuid(companyId))) return jsonError("Not found", 404);
  const status = (sp.get("status") || "all") as TxnStatus;
  if (!STATUSES.includes(status)) return jsonError("Unknown status");
  const signParam = sp.get("sign");
  const sign = signParam === "credit" || signParam === "debit" ? signParam : undefined;
  const num = (k: string) => {
    const n = Number(sp.get(k));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
  };
  const result = await listTransactions({
    bankAccountId,
    companyId,
    status,
    sign,
    q: sp.get("q")?.slice(0, 200) || undefined,
    from: sp.get("from") || undefined,
    to: sp.get("to") || undefined,
    limit: num("limit"),
    offset: num("offset"),
  });
  return NextResponse.json(result);
}
