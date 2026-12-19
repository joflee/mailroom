import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { apiUser } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * A cheap fingerprint of "anything changed?" (unread count, newest mail, last status change,
 * scheduled / due follow-ups). The app polls this and only re-renders when it moves.
 */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const staff = user.role !== "owner";
  const rows = await db.execute<{ v: string }>(sql`
    select concat_ws('|',
      (select count(*) from messages m join accounts a on a.id = m.account_id
         where not m.is_read and not m.is_outgoing and not m.hidden and (not ${staff} or not a.is_personal)),
      (select max(m.received_at)::text from messages m join accounts a on a.id = m.account_id where (not ${staff} or not a.is_personal)),
      (select max(updated_at)::text from thread_status),
      (select count(*) from drafts where status = 'scheduled'),
      (select count(*) from drafts where follow_up_state = 'due')
    ) as v`);
  return NextResponse.json({ v: rows[0]?.v ?? "" }, { headers: { "cache-control": "no-store" } });
}
