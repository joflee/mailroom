import { NextResponse, type NextRequest } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { JOBS, getBoss, type BillingMatchJob } from "@/lib/queue";
import { runMatching } from "@/lib/billing/match";

// ?now=1 matches inside the request (useful when no worker is running); allow for a big company.
export const maxDuration = 120;

/** POST { companyId? } — re-run invoice ↔ payment matching. Queued for the worker unless ?now=1. */
export async function POST(req: NextRequest) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const b = (await req.json().catch(() => ({}))) as { companyId?: string | null };
  const companyId = b.companyId || req.nextUrl.searchParams.get("companyId") || null;
  if (companyId && !isUuid(companyId)) return jsonError("Unknown company");
  const job: BillingMatchJob = { companyId };
  if (req.nextUrl.searchParams.get("now") === "1") {
    const r = await runMatching(job);
    return NextResponse.json({ ok: true, queued: false, ...r });
  }
  const boss = await getBoss();
  await boss.send(JOBS.billingMatch, job, { singletonKey: `match-${companyId ?? "all"}`, retryLimit: 2 });
  return NextResponse.json({ ok: true, queued: true });
}
