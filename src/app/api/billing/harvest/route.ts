import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { harvestStatus, runHarvest, startHarvest } from "@/lib/billing/finder/harvest";
import { companyMailboxes } from "@/lib/billing/finder/search";

// ?now=1 collects one page inside the request (no worker running); the worker carries on from the cursor
export const maxDuration = 120;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** GET ?accountId= — mail collection runs, newest first. */
export async function GET(req: NextRequest) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const accountId = req.nextUrl.searchParams.get("accountId") || undefined;
  if (accountId && !isUuid(accountId)) return jsonError("Unknown mailbox", 404);
  return NextResponse.json({ harvests: await harvestStatus(accountId) });
}

/** POST { accountId?, companyId?, fromDate, toDate } — collect every mail with attachments (sent too) in that period. Queued unless ?now=1. */
export async function POST(req: NextRequest) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const b = (await req.json().catch(() => ({}))) as { accountId?: unknown; companyId?: unknown; fromDate?: unknown; toDate?: unknown };
  if (!isDay(b.fromDate) || !isDay(b.toDate)) return jsonError("Pick a start and end date");
  if (b.fromDate > b.toDate) return jsonError("The start date is after the end date");

  const A = schema.accounts;
  let accountIds: string[];
  if (b.accountId != null && b.accountId !== "") {
    if (!isUuid(b.accountId)) return jsonError("Unknown mailbox", 404);
    const [a] = await db.select({ id: A.id }).from(A).where(eq(A.id, b.accountId));
    if (!a) return jsonError("Unknown mailbox", 404);
    accountIds = [a.id];
  } else if (b.companyId != null && b.companyId !== "") {
    if (!isUuid(b.companyId)) return jsonError("Unknown company", 404);
    const [c] = await db.select({ id: schema.companies.id }).from(schema.companies).where(eq(schema.companies.id, b.companyId));
    if (!c) return jsonError("Unknown company", 404);
    accountIds = (await companyMailboxes(b.companyId)).map((r) => r.id);
    if (!accountIds.length) return jsonError("No mailbox is connected for this company", 422);
  } else return jsonError("Pick a mailbox or a company");

  const harvestIds: string[] = [];
  try {
    for (const id of accountIds) harvestIds.push(await startHarvest(id, b.fromDate, b.toDate));
  } catch (e) {
    return jsonError((e as Error).message || "Couldn't start collecting mail");
  }
  if (req.nextUrl.searchParams.get("now") === "1") {
    let r;
    try {
      r = await runHarvest(harvestIds[0], { maxPages: 1 });
    } catch (e) {
      console.error("[finder] harvest now", (e as Error).message);
      return jsonError("Couldn't read the mailbox right now. It will keep trying in the background.", 502);
    }
    return NextResponse.json({ ok: true, queued: harvestIds.length > 1, harvestIds, ...r });
  }
  return NextResponse.json({ ok: true, queued: true, harvestIds });
}
