import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { canSeeTask } from "@/lib/tasks";

/** PATCH { status?: open|done|dismissed, title?, due? } */
export async function PATCH(req: Request, ctx: RouteContext<"/api/tasks/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await canSeeTask(user, id))) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as { status?: string; title?: string; due?: string | null };
  const set: Partial<typeof schema.tasks.$inferInsert> = {};
  if (b.status !== undefined) {
    if (!["open", "done", "dismissed"].includes(b.status)) return jsonError("Unknown status");
    set.status = b.status as "open";
    set.doneAt = b.status === "open" ? null : new Date();
    // ticked by you (or reopened): forget any proof the AI recorded
    set.doneBy = b.status === "done" ? "user" : null;
    set.doneNote = null;
    set.doneMessageId = null;
  }
  if (b.title !== undefined) {
    const title = String(b.title).trim().slice(0, 200);
    if (!title) return jsonError("Title can't be empty");
    set.title = title;
  }
  if (b.due !== undefined) set.due = b.due && /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : null;
  if (!Object.keys(set).length) return jsonError("Nothing to change");
  await db.update(schema.tasks).set(set).where(eq(schema.tasks.id, id));
  return NextResponse.json({ ok: true });
}
