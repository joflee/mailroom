import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";
import { audit } from "@/lib/audit";
import { applyThreadAction } from "@/lib/threadActions";

type Body =
  | { action: "pin" | "unpin" | "unsnooze" | "trash" | "untrash" | "done" }
  | { action: "reopen"; status?: "new" | "assigned" }
  | { action: "snooze"; until: string }
  | { action: "addLabel" | "removeLabel"; labelId: string };

/** App-side thread actions: pin, snooze, labels, delete, done. */
export async function POST(req: Request, ctx: RouteContext<"/api/threads/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const [t] = await db
    .select({ id: schema.threads.id })
    .from(schema.threads)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.threads.accountId))
    .where(and(eq(schema.threads.id, id), visibleAccounts(user)));
  if (!t) return jsonError("Not found", 404);

  const body = (await req.json().catch(() => ({}))) as Body;
  const upsert = (set: Partial<typeof schema.threadStatus.$inferInsert>) =>
    db
      .insert(schema.threadStatus)
      .values({ threadId: id, ...set })
      .onConflictDoUpdate({ target: schema.threadStatus.threadId, set: { ...set, updatedAt: new Date() } });

  switch (body.action) {
    case "pin":
    case "unpin":
      await upsert({ pinned: body.action === "pin" });
      break;
    case "snooze": {
      const until = new Date(body.until);
      if (isNaN(until.getTime()) || until.getTime() < Date.now() + 60_000) return jsonError("Pick a time in the future");
      if (until.getTime() > Date.now() + 365 * 86_400_000) return jsonError("Pick a time within a year");
      await upsert({ snoozedUntil: until });
      break;
    }
    // Done: handled without a reply, so it leaves Priority (a new mail in the thread reopens it)
    case "done":
      await upsert({ status: "closed" });
      break;
    case "reopen":
      await upsert({ status: body.status === "assigned" ? "assigned" : "new" });
      break;
    case "unsnooze":
      await upsert({ snoozedUntil: null });
      break;
    case "trash":
    case "untrash":
      // Delete = Gmail / server Trash (kept 30 days), after a short Undo window
      await applyThreadAction(user, [id], body.action);
      break;
    case "addLabel":
    case "removeLabel": {
      if (!isUuid(body.labelId)) return jsonError("Pick a label");
      const [label] = await db.select({ id: schema.labels.id }).from(schema.labels).where(eq(schema.labels.id, body.labelId));
      if (!label) return jsonError("That label no longer exists", 404);
      if (body.action === "addLabel") await db.insert(schema.threadLabels).values({ threadId: id, labelId: body.labelId }).onConflictDoNothing();
      else await db.delete(schema.threadLabels).where(and(eq(schema.threadLabels.threadId, id), eq(schema.threadLabels.labelId, body.labelId)));
      break;
    }
    default:
      return jsonError("Unknown action");
  }
  await audit(`thread.${body.action}`, { userId: user.id, target: id, details: body });
  return NextResponse.json({ ok: true });
}
