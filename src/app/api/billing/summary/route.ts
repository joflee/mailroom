import { NextResponse, type NextRequest } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { billingSummary } from "@/lib/billing/summary";

/** GET ?companyId= — payables / receivables / overdue / to-review counts per company and currency. */
export async function GET(req: NextRequest) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const companyId = req.nextUrl.searchParams.get("companyId");
  if (companyId && !isUuid(companyId)) return jsonError("Unknown company");
  return NextResponse.json({ companies: await billingSummary(companyId ?? undefined) });
}
