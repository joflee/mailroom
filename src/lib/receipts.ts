import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";

/**
 * seen: the image was loaded by the recipient's mail app. maybe: only Apple Mail loaded it, which it also does by itself.
 * replied: never seen, but they wrote back. unseen: nothing loaded it yet (or they block images).
 */
export type ReceiptState = "seen" | "maybe" | "replied" | "unseen";
export type Receipt = { state: ReceiptState; count: number; at: Date | null; firstAt: Date | null };

export function toReceipt(o: { openCount: number; firstOpenedAt: Date | null; lastOpenedAt: Date | null; autoLoadedAt: Date | null; replied?: boolean }): Receipt {
  if (o.openCount > 0) return { state: "seen", count: o.openCount, at: o.lastOpenedAt, firstAt: o.firstOpenedAt };
  const state = o.replied ? "replied" : o.autoLoadedAt ? "maybe" : "unseen";
  return { state, count: 0, at: state === "maybe" ? o.autoLoadedAt : null, firstAt: null };
}

/** replied: they wrote back after this mail, whatever its state */
export type SentReceipt = Receipt & { messageId: string; threadId: string; replied: boolean };

/** Read status of the tracked mail we sent in these conversations, newest first. (Callers pass conversations the viewer may see.) */
export async function receiptsForThreads(threadIds: string[]): Promise<SentReceipt[]> {
  if (!threadIds.length) return [];
  const m = schema.messages;
  const rows = await db
    .select({
      messageId: m.id,
      threadId: m.threadId,
      openCount: schema.mailOpens.openCount,
      firstOpenedAt: schema.mailOpens.firstOpenedAt,
      lastOpenedAt: schema.mailOpens.lastOpenedAt,
      autoLoadedAt: schema.mailOpens.autoLoadedAt,
      replied: sql<boolean>`exists (select 1 from messages r where r.thread_id = ${m.threadId} and not r.is_outgoing and r.received_at > ${m.receivedAt})`,
    })
    .from(schema.mailOpens)
    .innerJoin(schema.drafts, eq(schema.drafts.id, schema.mailOpens.draftId))
    // the app's own copy is stored as "sent:<id>" (IMAP, Zoho); Gmail's has the id itself
    .innerJoin(m, and(eq(m.accountId, schema.mailOpens.accountId), sql`${m.gmailId} in (${schema.drafts.sentGmailId}, 'sent:' || ${schema.drafts.sentGmailId})`))
    .where(and(inArray(m.threadId, threadIds), eq(m.isOutgoing, true)))
    .orderBy(sql`${m.receivedAt} desc`);
  return rows.map((r) => ({ ...toReceipt(r), messageId: r.messageId, threadId: r.threadId, replied: r.replied }));
}
