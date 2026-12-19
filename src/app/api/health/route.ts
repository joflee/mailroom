import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { getUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const out: Record<string, unknown> = { ok: true, time: new Date().toISOString() };

  try {
    await db.execute(sql`select 1`);
    out.db = "ok";
  } catch (e) {
    console.error("[health] db", (e as Error).message);
    return NextResponse.json({ ok: false, db: "error" }, { status: 503 });
  }

  // details only for a signed-in owner; uptime checks just get ok/fail
  const user = await getUser();
  if (user?.role !== "owner") return NextResponse.json({ ok: true });

  try {
    const rows = await db.execute<{ name: string; queued: number; active: number; failed: number }>(sql`
      select name,
        count(*) filter (where state in ('created','retry'))::int as queued,
        count(*) filter (where state = 'active')::int as active,
        count(*) filter (where state = 'failed' and created_on > now() - interval '1 day')::int as failed
      from pgboss.job group by name order by name`);
    out.queue = rows;
  } catch {
    out.queue = "not initialised (start the worker)";
  }

  const accts = await db
    .select({
      email: schema.accounts.email,
      status: schema.accounts.status,
      lastSyncedAt: schema.accounts.lastSyncedAt,
      watchExpiry: schema.accounts.watchExpiry,
      lastError: schema.accounts.lastError,
    })
    .from(schema.accounts);
  out.accounts = accts.map((a, i) => ({
    account: user?.role === "owner" ? a.email : `account-${i + 1}`,
    status: a.status,
    reconnectNeeded: a.status === "reconnect_needed",
    lastSyncedAt: a.lastSyncedAt,
    watchExpiry: a.watchExpiry,
    ...(user?.role === "owner" ? { lastError: a.lastError } : {}),
  }));
  if (accts.some((a) => a.status !== "ok")) out.ok = false;
  return NextResponse.json(out);
}
