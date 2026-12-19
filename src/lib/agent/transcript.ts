import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "@/db";

export type ChatLine = { role: "user" | "assistant"; text: string; tools: string[] };

const TOOL_LABEL: Record<string, string> = {
  inbox_overview: "Looked at the inbox",
  list_pending: "Checked pending replies",
  search_mail: "Searched mail",
  get_thread: "Read a conversation",
  create_draft: "Wrote a draft",
  propose_memory: "Saved a note for approval",
};

/** Turns stored API messages into simple chat bubbles (tool results hidden). */
export async function transcript(userId: string, conversationId: string): Promise<ChatLine[]> {
  const rows = await db
    .select({ role: schema.agentChat.role, content: schema.agentChat.content })
    .from(schema.agentChat)
    .where(and(eq(schema.agentChat.userId, userId), eq(schema.agentChat.conversationId, conversationId)))
    .orderBy(asc(schema.agentChat.createdAt));
  const out: ChatLine[] = [];
  for (const r of rows) {
    if (r.role === "user") {
      if (typeof r.content === "string") out.push({ role: "user", text: r.content, tools: [] });
      continue;
    }
    const blocks = (r.content as { type: string; text?: string; name?: string }[]) ?? [];
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
    const tools = blocks.filter((b) => b.type === "tool_use").map((b) => TOOL_LABEL[b.name ?? ""] ?? b.name ?? "");
    const last = out[out.length - 1];
    if (last?.role === "assistant") {
      last.text = [last.text, text].filter(Boolean).join("\n\n");
      last.tools.push(...tools);
    } else out.push({ role: "assistant", text, tools });
  }
  return out;
}

export async function recentConversations(userId: string) {
  return db
    .select({
      id: schema.agentChat.conversationId,
      started: sql<Date>`min(${schema.agentChat.createdAt})`,
      first: sql<string>`(array_agg(${schema.agentChat.content} #>> '{}' order by ${schema.agentChat.createdAt}) filter (where jsonb_typeof(${schema.agentChat.content}) = 'string'))[1]`,
    })
    .from(schema.agentChat)
    .where(and(eq(schema.agentChat.userId, userId), isNotNull(schema.agentChat.conversationId)))
    .groupBy(schema.agentChat.conversationId)
    .orderBy(desc(sql`max(${schema.agentChat.createdAt})`))
    .limit(15);
}
