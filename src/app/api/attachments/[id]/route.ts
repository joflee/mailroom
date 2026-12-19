import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError, messageVisible } from "@/lib/api";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { SendError, attachmentBytes } from "@/lib/google/send";

/** Download an incoming attachment (cached after the first fetch from Gmail). */
export async function GET(req: Request, ctx: RouteContext<"/api/attachments/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  // check access before anything is fetched from Gmail
  const [ref] = await db.select({ messageId: schema.attachments.messageId }).from(schema.attachments).where(eq(schema.attachments.id, id));
  if (!ref || !(await messageVisible(user, ref.messageId))) return jsonError("Not found", 404);
  try {
    const { row, data } = await attachmentBytes(id);
    // the mime is whatever the sender wrote: only an exact known type is shown inline, and sent as that fixed value
    const base = (row.a.mime ?? "").split(";")[0].trim().toLowerCase();
    const inlineType = INLINE_TYPES.has(base) ? base : null;
    const inline = new URL(req.url).searchParams.get("inline") === "1" && inlineType !== null;
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "content-type": inline ? inlineType! : "application/octet-stream",
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.a.filename)}`,
        "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=3600",
      },
    });
  } catch (err) {
    if (err instanceof SendError) return jsonError(err.message, 404);
    return jsonError("Could not fetch the attachment from Gmail", 502);
  }
}

const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);
