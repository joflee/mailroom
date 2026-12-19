import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { visibleAccounts, type Viewer } from "@/lib/access";
import { audit } from "@/lib/audit";
import { oneClickUnsubscribe, unsubscribeInfo } from "@/lib/unsubscribe";
import { headerUnsub, parseUnsubMailto, requestUnsubscribeLink } from "@/lib/cleanup";

/** Quiet a sender (their mail goes to Promotions) or undo it; also updates mail already here. */
export async function muteSender(sender: string, on: boolean, viewer: Viewer) {
  const visible = db.select({ id: schema.accounts.id }).from(schema.accounts).where(visibleAccounts(viewer));
  if (on) {
    const [have] = await db.select({ id: schema.hideRules.id }).from(schema.hideRules).where(and(eq(schema.hideRules.scope, "sender"), eq(schema.hideRules.value, sender)));
    if (!have) await db.insert(schema.hideRules).values({ scope: "sender", value: sender });
  } else {
    // only the "quiet" (unsubscribe / mute) rule: a "block" rule is owner-only and is removed by unblock, never here
    await db.delete(schema.hideRules).where(and(eq(schema.hideRules.scope, "sender"), eq(schema.hideRules.value, sender), eq(schema.hideRules.mode, "quiet")));
  }
  await db
    .update(schema.messages)
    .set({ hidden: on })
    .where(and(sql`lower(${schema.messages.fromEmail}) = ${sender}`, eq(schema.messages.isOutgoing, false), inArray(schema.messages.accountId, visible)));
}

/**
 * Unsubscribe from the sender of one mail, the strongest way that sender allows: 1) RFC 8058 one-click POST,
 * 2) open the header link like a click, 3) header mailto → ready to send the unsubscribe mail (IMAP, second step),
 * 4) a link from the body → for the person to open. Their mail is muted (Promotions) in every case.
 * null when the mail isn't visible or has no sender.
 */
export async function unsubscribeSender(viewer: Viewer & { id: string }, messageId: string, auditAs = "sender.unsubscribe") {
  const [m] = await db
    .select({ fromEmail: schema.messages.fromEmail, listUnsubscribe: schema.messages.listUnsubscribe, listUnsubscribePost: schema.messages.listUnsubscribePost, bodyHtml: schema.messages.bodyHtml, provider: schema.accounts.provider })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(and(eq(schema.messages.id, messageId), visibleAccounts(viewer)));
  if (!m?.fromEmail) return null;
  const sender = m.fromEmail.toLowerCase();
  const info = unsubscribeInfo(m);
  const head = headerUnsub(m.listUnsubscribe);
  let how: "one_click" | "requested" | "mailto_ready" | "link" | "mailto" | "muted" = "muted";
  if (info?.oneClick) {
    const ok = await oneClickUnsubscribe(info.oneClick).catch(() => false);
    if (ok) how = "one_click";
  }
  if (how === "muted" && head.https && (await requestUnsubscribeLink(head.https).catch(() => false))) how = "requested";
  const mail = head.mailto ? parseUnsubMailto(head.mailto) : null;
  if (how === "muted" && mail && m.provider === "imap") how = "mailto_ready";
  else if (how === "muted" && info?.url) how = "link";
  else if (how === "muted" && info?.mailto) how = "mailto";
  await muteSender(sender, true, viewer);
  await audit(auditAs, { userId: viewer.id, target: sender, details: { how } });
  return {
    how,
    sender,
    url: how === "link" || how === "requested" ? (info?.url ?? head.https) : null,
    mailto: how === "mailto" ? info?.mailto : null,
    mailTo: how === "mailto_ready" ? mail?.to : null,
  };
}
