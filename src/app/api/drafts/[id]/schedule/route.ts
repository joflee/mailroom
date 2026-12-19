import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { followUpDays } from "@/lib/followups";
import { SendError, draftBelongsToViewer, scheduleDraft, unscheduleDraft } from "@/lib/google/send";

/** Send Later: { to, cc, text, at (ISO), overrideRules } */
export async function POST(req: Request, ctx: RouteContext<"/api/drafts/[id]/schedule">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await draftBelongsToViewer(id, user))) return jsonError("Draft not found", 404);
  const body = (await req.json().catch(() => ({}))) as { to?: string; cc?: string; text?: string; at?: string; overrideRules?: boolean; branded?: boolean; subject?: string; bcc?: string; followUpDays?: number; html?: string; withSignature?: boolean };
  const at = new Date(String(body.at ?? ""));
  if (isNaN(at.getTime())) return jsonError("Pick a valid time");
  try {
    await scheduleDraft({
      draftId: id,
      userId: user.id,
      to: String(body.to ?? "").slice(0, 2000),
      cc: String(body.cc ?? "").slice(0, 2000),
      text: String(body.text ?? "").slice(0, 100_000),
      overrideRules: body.overrideRules === true,
      branded: body.branded === true,
      subject: typeof body.subject === "string" ? body.subject.slice(0, 300) : undefined,
      bcc: String(body.bcc ?? "").slice(0, 2000),
      followUpDays: followUpDays(body.followUpDays),
      html: typeof body.html === "string" && body.html.trim() ? body.html.slice(0, 500_000) : null,
      withSignature: body.withSignature !== false,
      at,
    });
    return NextResponse.json({ ok: true, at: at.toISOString() });
  } catch (err) {
    if (err instanceof SendError) return NextResponse.json({ error: err.message, warnings: err.warnings }, { status: 400 });
    throw err;
  }
}

/** Cancel a scheduled send; the reply goes back to being a draft. */
export async function DELETE(req: Request, ctx: RouteContext<"/api/drafts/[id]/schedule">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await draftBelongsToViewer(id, user))) return jsonError("Draft not found", 404);
  await unscheduleDraft(id, user.id);
  return NextResponse.json({ ok: true });
}
