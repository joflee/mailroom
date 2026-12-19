import { cleanOutgoingHtml } from "@/lib/outgoingHtml";
import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";
import { draftBelongsToViewer } from "@/lib/google/send";
import { composeWithAi } from "@/lib/ai/compose";
import { aiEnabled } from "@/lib/settings";

export const maxDuration = 120;

/**
 * Start or update a new-mail draft. { accountId, draftId?, to?, subject?, text?, instruction? }
 * With an instruction the AI writes subject + body. Returns the draft.
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { accountId?: string; draftId?: string; to?: string; subject?: string; text?: string; instruction?: string; html?: string | null };
  if (!isUuid(b.accountId)) return jsonError("Pick the account to send from");
  const [acc] = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(and(eq(schema.accounts.id, b.accountId), visibleAccounts(user)));
  if (!acc) return jsonError("Account not found", 404);
  if (b.draftId && (!isUuid(b.draftId) || !(await draftBelongsToViewer(b.draftId, user)))) return jsonError("Draft not found", 404);

  let subject = String(b.subject ?? "").slice(0, 300);
  let text = String(b.text ?? "").slice(0, 100_000);
  let warnings: { rule: string; match: string }[] = [];
  const instruction = String(b.instruction ?? "").trim().slice(0, 2000);
  if (instruction) {
    if (!(await aiEnabled())) return jsonError("No AI key yet. Add your Anthropic API key in Settings.", 503);
    try {
      const r = await composeWithAi({ accountId: b.accountId, instruction, to: b.to, subject, current: text });
      subject = r.subject || subject;
      text = r.text;
      warnings = r.warnings;
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) return jsonError("The AI is busy right now. Try again in a minute.", 429);
      if (err instanceof Anthropic.APIError) return jsonError(`AI error (${err.status ?? "network"}). Try again.`, 502);
      return jsonError((err as Error).message || "Could not write the mail", 500);
    }
  }

  // formatted body is kept with the draft (the AI rewrites plain text, so a rewrite drops it)
  const bodyHtml = !instruction && typeof b.html === "string" && b.html.trim() ? cleanOutgoingHtml(b.html.slice(0, 500_000)) : null;
  const values = { accountId: b.accountId, messageId: null, toAddr: b.to ?? null, subject, draftText: text, bodyHtml, instruction: instruction || null, createdByUserId: user.id, status: "draft" as const };
  let draftId = b.draftId;
  if (draftId) {
    // only your own, still-unsent draft (a scheduled or sent mail is never changed back)
    const upd = await db
      .update(schema.drafts)
      .set(values)
      .where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.status, "draft"), eq(schema.drafts.createdByUserId, user.id)))
      .returning({ id: schema.drafts.id });
    if (!upd.length) return jsonError("This mail was already sent or scheduled", 409);
  } else draftId = (await db.insert(schema.drafts).values(values).returning({ id: schema.drafts.id }))[0].id;
  return NextResponse.json({ draftId, subject, text, warnings });
}
