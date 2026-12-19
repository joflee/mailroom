import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import type { ParsedMessage } from "@/lib/google/parse";
import { ruleFor } from "@/lib/blocking";
import { enqueueMailAction } from "@/lib/queue";

export type StoreAttachment = ParsedMessage["attachments"][number] & { cachedPath?: string | null };

/**
 * Upserts one message (any provider) and its thread. Returns the new row id when this is a freshly
 * inserted incoming message (so it gets classified), else null.
 */
// Postgres text can't hold NUL (some mails carry \0 in body/subject → every sync of that account failed)
export const stripNul = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v.replace(/\u0000/g, "") : v])) as T;

export async function storeMessage(account: Account, p: Omit<ParsedMessage, "attachments"> & { attachments: StoreAttachment[] }, isOutgoing: boolean, isRead: boolean) {
  p = { ...stripNul(p), attachments: p.attachments.map((a) => stripNul(a)) };
  // muted sender (unsubscribe) → straight to Promotions, no notification;
  // blocked sender or domain ("Never show") → hidden everywhere, read, archived in Gmail, no AI
  const rule = !isOutgoing ? await ruleFor(p.fromEmail) : null;
  const muted = !!rule;
  const blocked = rule?.mode === "block";
  if (blocked) isRead = true;
  const [thread] = await db
    .insert(schema.threads)
    .values({ accountId: account.id, gmailThreadId: p.gmailThreadId, subject: p.subject, lastMessageAt: p.receivedAt })
    .onConflictDoUpdate({
      target: [schema.threads.accountId, schema.threads.gmailThreadId],
      set: { lastMessageAt: sql`greatest(${schema.threads.lastMessageAt}, excluded.last_message_at)` },
    })
    .returning({ id: schema.threads.id });

  const [row] = await db
    .insert(schema.messages)
    .values({
      accountId: account.id,
      threadId: thread.id,
      gmailId: p.gmailId,
      rfcMessageId: p.rfcMessageId,
      referencesHeader: p.referencesHeader,
      replyTo: p.replyTo,
      fromName: p.fromName,
      fromEmail: p.fromEmail,
      to: p.to,
      cc: p.cc,
      subject: p.subject,
      snippet: p.snippet,
      bodyText: p.bodyText,
      bodyHtml: p.bodyHtml,
      receivedAt: p.receivedAt,
      labels: p.labels,
      isOutgoing,
      isRead,
      hasAttachments: p.attachments.length > 0,
      hidden: muted,
      blocked,
      listUnsubscribe: p.listUnsubscribe ?? null,
      listUnsubscribePost: p.listUnsubscribePost ?? null,
    })
    .onConflictDoUpdate({ target: [schema.messages.accountId, schema.messages.gmailId], set: { labels: p.labels, isRead } })
    // xmax = 0 only for a freshly inserted row (Postgres upsert idiom)
    .returning({ id: schema.messages.id, threadId: schema.messages.threadId, isNew: sql<boolean>`(xmax = 0)` });

  if (row.isNew && p.attachments.length) {
    await db
      .insert(schema.attachments)
      .values(p.attachments.map((a) => ({ filename: a.filename, mime: a.mime, size: a.size, gmailAttachmentId: a.gmailAttachmentId, cachedPath: a.cachedPath ?? null, messageId: row.id })))
      .onConflictDoNothing();
  }
  if (row.isNew && blocked) {
    await enqueueMailAction({ kind: "read", messageIds: [row.id] }).catch(() => {});
    await enqueueMailAction({ kind: "archive", messageIds: [row.id] }).catch(() => {});
  }
  if (row.isNew) {
    await db.insert(schema.threadStatus).values({ threadId: row.threadId }).onConflictDoNothing();
    // a new mail from them reopens a conversation marked Done, so it can come back into Priority
    if (!isOutgoing)
      await db
        .update(schema.threadStatus)
        .set({ status: "new", updatedAt: new Date() })
        .where(and(eq(schema.threadStatus.threadId, row.threadId), eq(schema.threadStatus.status, "closed")));
    await refreshThreadPointers(row.threadId);
  }
  // blocked mail is not handed on for AI sorting, tasks or notifications
  return row.isNew && !isOutgoing && !blocked ? row.id : null;
}

/** Keeps threads.last_incoming_id / message_count right (the inbox reads these instead of scanning messages). */
export async function refreshThreadPointers(threadId: string) {
  await db.execute(sql`
    update threads set
      message_count = (select count(*)::int from messages where thread_id = ${threadId}),
      last_incoming_id = (select id from messages where thread_id = ${threadId} and is_outgoing = false order by received_at desc limit 1)
    where id = ${threadId}`);
}
