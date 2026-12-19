import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { followUpDays } from "@/lib/followups";
import { SendError, draftBelongsToViewer, sendDraft } from "@/lib/google/send";
import { ReconnectNeededError } from "@/lib/google/gmail";
import { enqueueSync } from "@/lib/queue";

export const maxDuration = 120;

/** The only place mail leaves the app — always from the owner pressing Send. */
export async function POST(req: Request, ctx: RouteContext<"/api/drafts/[id]/send">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await draftBelongsToViewer(id, user))) return jsonError("Draft not found", 404);
  const body = (await req.json().catch(() => ({}))) as { to?: string; cc?: string; text?: string; overrideRules?: boolean; branded?: boolean; subject?: string; bcc?: string; followUpDays?: number; html?: string; withSignature?: boolean };
  try {
    const r = await sendDraft({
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
    });
    await enqueueSync(r.accountId, "sent").catch(() => {});
    // (a new mail has no thread yet; the next sync brings in the sent copy)
    return NextResponse.json({ ok: true, gmailId: r.gmailId });
  } catch (err) {
    if (err instanceof SendError) return NextResponse.json({ error: err.message, warnings: err.warnings }, { status: 400 });
    if (err instanceof ReconnectNeededError) return jsonError("Google access expired. Reconnect this account and try again.", 409);
    console.error("[send]", (err as Error)?.message ?? err);
    return jsonError("The mail server did not accept the message. Nothing was sent. Try again.", 502);
  }
}
