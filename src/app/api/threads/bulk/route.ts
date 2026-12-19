import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { applyThreadAction, BULK_ACTIONS, type BulkAction } from "@/lib/threadActions";

/** POST { ids: string[], action: trash|untrash|read|unread|addLabel|removeLabel, labelId? } — multi-select and group actions. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown; action?: string; labelId?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter(isUuid).slice(0, 500) : [];
  if (!ids.length) return jsonError("Pick at least one conversation");
  if (!BULK_ACTIONS.includes(body.action as BulkAction)) return jsonError("Unknown action");
  let labelId: string | undefined;
  if (body.action === "addLabel" || body.action === "removeLabel") {
    if (!isUuid(body.labelId)) return jsonError("Pick a label");
    const [label] = await db.select({ id: schema.labels.id }).from(schema.labels).where(eq(schema.labels.id, body.labelId));
    if (!label) return jsonError("That label no longer exists", 404);
    labelId = label.id;
  }
  const n = await applyThreadAction(user, ids, body.action as BulkAction, labelId);
  await audit(`thread.bulk.${body.action}`, { userId: user.id, details: { count: n } });
  return NextResponse.json({ ok: true, count: n });
}
