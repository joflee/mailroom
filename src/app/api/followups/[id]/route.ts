import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";
import { followUpDays } from "@/lib/followups";

/** { action: "dismiss" } stops the reminder; { action: "later", days } checks again later. */
export async function POST(req: Request, ctx: RouteContext<"/api/followups/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const d = schema.drafts;
  const [row] = await db
    .select({ id: d.id })
    .from(d)
    .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${d.accountId}, (select m.account_id from messages m where m.id = ${d.messageId}))`)
    .where(and(eq(d.id, id), eq(d.status, "sent"), visibleAccounts(user)));
  if (!row) return jsonError("Not found", 404);
  const body = (await req.json().catch(() => ({}))) as { action?: string; days?: number };
  if (body.action === "dismiss") {
    await db.update(d).set({ followUpState: "dismissed" }).where(eq(d.id, id));
  } else if (body.action === "later") {
    const days = followUpDays(body.days) || 3;
    await db.update(d).set({ followUpState: "waiting", followUpAt: new Date(Date.now() + days * 86_400_000) }).where(eq(d.id, id));
  } else return jsonError("Unknown action");
  return NextResponse.json({ ok: true });
}
