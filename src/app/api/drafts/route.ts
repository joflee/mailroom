import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError, messageVisible } from "@/lib/api";
import { generateDraft } from "@/lib/ai/draft";
import { aiEnabled } from "@/lib/settings";
import { draftBelongsToViewer } from "@/lib/google/send";

export const maxDuration = 120;

/** Create or regenerate a draft. With an instruction the AI writes it; without one an empty draft is created. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { messageId?: string; instruction?: string; draftId?: string };
  if (!isUuid(body.messageId) || !(await messageVisible(user, body.messageId))) return jsonError("Message not found", 404);
  if (body.draftId && (!isUuid(body.draftId) || !(await draftBelongsToViewer(body.draftId, user)))) return jsonError("Draft not found", 404);
  const instruction = (body.instruction ?? "").trim().slice(0, 2000);

  if (!instruction) {
    if (body.draftId) return NextResponse.json({ draftId: body.draftId, text: "", warnings: [] });
    const [d] = await db.insert(schema.drafts).values({ messageId: body.messageId, draftText: "", createdByUserId: user.id }).returning({ id: schema.drafts.id });
    return NextResponse.json({ draftId: d.id, text: "", warnings: [] });
  }
  if (!(await aiEnabled())) return jsonError("No AI key yet. Add your Anthropic API key in Settings.", 503);

  try {
    const r = await generateDraft({ messageId: body.messageId, instruction, userId: user.id, draftId: body.draftId });
    return NextResponse.json(r);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return jsonError("The AI is busy right now. Try again in a minute.", 429);
    if (err instanceof Anthropic.APIError) return jsonError(`AI error (${err.status ?? "network"}). Try again.`, 502);
    return jsonError((err as Error).message || "Could not write the draft", 500);
  }
}

/** Discard an unsent draft. */
export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id) || !(await draftBelongsToViewer(id, user))) return jsonError("Draft not found", 404);
  await db.update(schema.drafts).set({ status: "discarded" }).where(and(eq(schema.drafts.id, id), eq(schema.drafts.status, "draft")));
  return NextResponse.json({ ok: true });
}
