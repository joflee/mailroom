import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { getUser } from "@/lib/auth/session";
import { clientFromUA } from "@/lib/tracking";
import { pushToUsers } from "@/lib/push";

// 1×1 transparent GIF
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const pixel = () =>
  new NextResponse(new Uint8Array(GIF), {
    headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate, private", pragma: "no-cache", expires: "0" },
  });

/** Public read-receipt image. Records an open, ignores the owner viewing his own sent mail in the app. */
export async function GET(req: Request, ctx: RouteContext<"/api/t/[token]">) {
  const { token: raw } = await ctx.params;
  const token = raw.replace(/\.gif$/, "");
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return pixel();
  if (await getUser().catch(() => null)) return pixel(); // the owner looking at his own mail

  const [o] = await db.select().from(schema.mailOpens).where(eq(schema.mailOpens.token, token));
  if (!o) return pixel();
  const ua = req.headers.get("user-agent") ?? "";
  const client = clientFromUA(ua);
  const secsSinceSend = (Date.now() - o.sentAt.getTime()) / 1000;
  // first minute: mail scanners, and the owner glancing at his own Sent copy in Gmail right after sending
  const likelyAuto = client === "scanner" || secsSinceSend < 60;

  await db
    .update(schema.mailOpens)
    .set({
      openCount: likelyAuto ? o.openCount : sql`${schema.mailOpens.openCount} + 1`,
      firstOpenedAt: likelyAuto ? o.firstOpenedAt : (o.firstOpenedAt ?? new Date()),
      lastOpenedAt: likelyAuto ? o.lastOpenedAt : new Date(),
      lastClient: likelyAuto ? o.lastClient : (client ?? o.lastClient),
    })
    .where(eq(schema.mailOpens.id, o.id));

  // Notify on the first real open, and again if it is re-opened after a gap of 2 hours.
  const gapOk = !o.lastOpenedAt || Date.now() - o.lastOpenedAt.getTime() > 2 * 3600_000;
  if (!likelyAuto && gapOk) {
    const who = o.recipient?.replace(/<.*>/, "").replace(/"/g, "").trim() || "Someone";
    const again = o.openCount > 0 ? "opened again" : "opened";
    await pushToUsers({ title: `${who} ${again} your mail`, body: o.subject ?? "", url: "/sent", tag: `open-${o.id}` }, { ownersOnly: true }).catch(() => {});
  }
  return pixel();
}
