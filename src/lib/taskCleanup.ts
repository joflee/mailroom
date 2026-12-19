// a task belongs to the mail it was made from. When that mail is deleted (in this app after the Undo window,
// or in another mail app), its OPEN task goes with it. Done / dismissed tasks stay as the record of what was handled.
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";

export async function deleteOpenTasksForMessages(messageIds: string[]) {
  let n = 0;
  for (let i = 0; i < messageIds.length; i += 500) {
    const r = await db
      .delete(schema.tasks)
      .where(and(eq(schema.tasks.status, "open"), inArray(schema.tasks.messageId, messageIds.slice(i, i + 500))))
      .returning({ id: schema.tasks.id });
    n += r.length;
  }
  return n;
}
