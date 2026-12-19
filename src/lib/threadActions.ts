import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts, type Viewer } from "@/lib/access";
import { enqueueMailAction } from "@/lib/queue";

export const BULK_ACTIONS = ["trash", "untrash", "read", "unread", "addLabel", "removeLabel", "done"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

/** Seconds a Delete waits before it reaches Gmail / the mail server (so Undo is instant and complete). */
export const TRASH_DELAY = 12;

/**
 * Delete (to Trash) / restore / read / unread / add or remove a label on many conversations at once.
 * Only threads the viewer may see are touched. Returns how many were changed.
 */
export async function applyThreadAction(viewer: Viewer, threadIds: string[], action: BulkAction, labelId?: string) {
  if (!threadIds.length) return 0;
  const threads = (
    await db
      .select({ id: schema.threads.id })
      .from(schema.threads)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.threads.accountId))
      .where(and(inArray(schema.threads.id, threadIds.slice(0, 500)), visibleAccounts(viewer)))
  ).map((t) => t.id);
  if (!threads.length) return 0;
  const msgs = (await db.select({ id: schema.messages.id }).from(schema.messages).where(inArray(schema.messages.threadId, threads))).map((m) => m.id);
  const chunks = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, i * 200 + 200));

  switch (action) {
    case "addLabel":
      if (!labelId) return 0;
      await db.insert(schema.threadLabels).values(threads.map((threadId) => ({ threadId, labelId }))).onConflictDoNothing();
      break;
    case "removeLabel":
      if (!labelId) return 0;
      await db.delete(schema.threadLabels).where(and(eq(schema.threadLabels.labelId, labelId), inArray(schema.threadLabels.threadId, threads)));
      break;
    case "trash":
      await db
        .update(schema.messages)
        .set({ labels: sql`array_append(array_remove(${schema.messages.labels}, 'TRASH'), 'TRASH')` })
        .where(inArray(schema.messages.id, msgs));
      for (const c of chunks(msgs)) await enqueueMailAction({ kind: "trash", messageIds: c }, { delaySeconds: TRASH_DELAY });
      break;
    case "untrash":
      await db
        .update(schema.messages)
        .set({ labels: sql`array_remove(${schema.messages.labels}, 'TRASH')` })
        .where(inArray(schema.messages.id, msgs));
      // only needed if the delete already reached the server
      for (const c of chunks(msgs)) await enqueueMailAction({ kind: "untrash", messageIds: c });
      break;
    case "done":
      // handled without a reply: out of Priority, still in the inbox (replied threads stay "replied")
      await db
        .insert(schema.threadStatus)
        .values(threads.map((threadId) => ({ threadId, status: "closed" as const })))
        .onConflictDoUpdate({ target: schema.threadStatus.threadId, set: { status: sql`case when ${schema.threadStatus.status} = 'replied' then ${schema.threadStatus.status} else 'closed'::thread_state end`, updatedAt: new Date() } });
      break;
    case "read":
    case "unread":
      await db.update(schema.messages).set({ isRead: action === "read" }).where(and(inArray(schema.messages.id, msgs), eq(schema.messages.isOutgoing, false)));
      for (const c of chunks(msgs)) await enqueueMailAction({ kind: action, messageIds: c });
      break;
  }
  return threads.length;
}
