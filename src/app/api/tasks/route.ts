import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";

/** POST { title, due?, messageId? } — add a task by hand (optionally linked to a mail you can see). */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { title?: string; due?: string; messageId?: string };
  const title = String(b.title ?? "").trim().slice(0, 200);
  if (!title) return jsonError("Write what needs doing");
  let link: { accountId: string; threadId: string; messageId: string } | null = null;
  if (b.messageId) {
    if (!isUuid(b.messageId)) return jsonError("Not found", 404);
    const [m] = await db
      .select({ accountId: schema.messages.accountId, threadId: schema.messages.threadId, messageId: schema.messages.id })
      .from(schema.messages)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
      .where(and(eq(schema.messages.id, b.messageId), visibleAccounts(user)));
    if (!m) return jsonError("Not found", 404);
    link = m;
  }
  const due = /^\d{4}-\d{2}-\d{2}$/.test(b.due ?? "") ? b.due! : null;
  const [row] = await db
    .insert(schema.tasks)
    .values({ title, due, source: "manual", createdByUserId: user.id, ...(link ?? {}) })
    .onConflictDoNothing()
    .returning({ id: schema.tasks.id });
  return NextResponse.json({ ok: true, id: row?.id ?? null });
}
