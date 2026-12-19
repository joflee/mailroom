import * as webpush from "web-push";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";

let configured = false;
function setup() {
  if (configured) return true;
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return false;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@localhost", pub, priv);
  configured = true;
  return true;
}

export type PushPayload = { title: string; body: string; url: string; tag?: string };

/** Sends to every subscription of the given users (or all owners when omitted). Dead subscriptions are removed. */
export async function pushToUsers(payload: PushPayload, opts: { ownersOnly?: boolean } = {}) {
  if (!setup()) return 0;
  const users = await db
    .select({ id: schema.users.id, role: schema.users.role })
    .from(schema.users)
    .where(opts.ownersOnly ? eq(schema.users.role, "owner") : undefined);
  if (!users.length) return 0;
  const subs = await db
    .select()
    .from(schema.pushSubscriptions)
    .where(inArray(schema.pushSubscriptions.userId, users.map((u) => u.id)));
  let sent = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 });
        sent++;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, s.id));
        else console.error("[push]", code ?? err);
      }
    }),
  );
  return sent;
}

/** Per-inbox rule: important = urgent / lead / order; all = every new mail except spam and promotions; off = never. */
export function shouldNotify(mode: "important" | "all" | "off", c: { category: string; priority: string } | null) {
  if (mode === "off") return false;
  if (mode === "all") return !c || (c.category !== "spam" && c.category !== "promotion");
  return !!c && (c.priority === "urgent" || c.category === "lead" || c.category === "order");
}
