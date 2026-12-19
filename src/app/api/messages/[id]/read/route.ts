import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError, messageVisible } from "@/lib/api";
import { enqueueMailAction } from "@/lib/queue";

/** Mark a message (and, when reading, the rest of its thread) read or unread — in the app now, on Gmail/IMAP in the background. */
export async function POST(req: Request, ctx: RouteContext<"/api/messages/[id]/read">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await messageVisible(user, id))) return jsonError("Not found", 404);
  const { read } = (await req.json().catch(() => ({}))) as { read?: boolean };
  const [m] = await db.select({ threadId: schema.messages.threadId }).from(schema.messages).where(eq(schema.messages.id, id));
  const targets = read
    ? await db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(and(eq(schema.messages.threadId, m.threadId), eq(schema.messages.isRead, false)))
    : [{ id }];
  if (!targets.length) return NextResponse.json({ ok: true, changed: 0 });
  const ids = targets.map((t) => t.id);
  for (const tid of ids) await db.update(schema.messages).set({ isRead: !!read }).where(eq(schema.messages.id, tid));
  await enqueueMailAction({ kind: read ? "read" : "unread", messageIds: ids });
  return NextResponse.json({ ok: true, changed: ids.length });
}
