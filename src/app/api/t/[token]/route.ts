import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { getUser } from "@/lib/auth/session";
import { clientFromUA, pixelInOwnMail } from "@/lib/tracking";
import { appUrl } from "@/lib/google/oauth";
import { pushToUsers } from "@/lib/push";

// 1×1 transparent GIF
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const pixel = () =>
  new NextResponse(new Uint8Array(GIF), {
    headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate, private", pragma: "no-cache", expires: "0" },
  });

/** Public read-receipt image. Records an open by the recipient; anything that may be the owner or a machine is not counted. */
export async function GET(req: Request, ctx: RouteContext<"/api/t/[token]">) {
  const { token: raw } = await ctx.params;
  const token = raw.replace(/\.gif$/, "");
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return pixel();
  // shown inside the app: someone here looking at our own mail (signed in, or the session just ended)
  if (req.headers.get("referer")?.startsWith(`${appUrl()}/`)) return pixel();
  if (await getUser().catch(() => null)) return pixel();

  const [o] = await db.select().from(schema.mailOpens).where(eq(schema.mailOpens.token, token));
  if (!o) return pixel();
  const ua = req.headers.get("user-agent") ?? "";
  const client = clientFromUA(ua);
  const secsSinceSend = (Date.now() - o.sentAt.getTime()) / 1000;
  // first minute: mail servers checking the mail on arrival
  if (client === "scanner" || secsSinceSend < 60) return pixel();
  // the same image sits in a mail of ours (their reply quoting it, a copy to ourselves): could be the owner reading that
  if (await pixelInOwnMail(token, o.sentAt)) return pixel();

  // Apple Mail loads images on its own: remembered as "maybe", never counted as an open and never notified
  if (client === "apple_proxy") {
    await db
      .update(schema.mailOpens)
      .set({ autoLoadedAt: sql`coalesce(${schema.mailOpens.autoLoadedAt}, now())` })
      .where(eq(schema.mailOpens.id, o.id));
    return pixel();
  }

  await db
    .update(schema.mailOpens)
    .set({
      openCount: sql`${schema.mailOpens.openCount} + 1`,
      firstOpenedAt: sql`coalesce(${schema.mailOpens.firstOpenedAt}, now())`,
      lastOpenedAt: new Date(),
      lastClient: client ?? o.lastClient,
    })
    .where(eq(schema.mailOpens.id, o.id));

  // Notify on the first real open, and again if it is re-opened after a gap of 2 hours.
  const gapOk = !o.lastOpenedAt || Date.now() - o.lastOpenedAt.getTime() > 2 * 3600_000;
  if (gapOk) {
    const who = o.recipient?.replace(/<.*>/, "").replace(/"/g, "").trim() || "Someone";
    const again = o.openCount > 0 ? "opened again" : "opened";
    await pushToUsers({ title: `${who} ${again} your mail`, body: o.subject ?? "", url: "/sent", tag: `open-${o.id}` }, { ownersOnly: true }).catch(() => {});
  }
  return pixel();
}
