import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { visibleAccounts } from "@/lib/access";
import { audit } from "@/lib/audit";
import { muteSender, unsubscribeSender } from "@/lib/senderActions";
import { blockSender, canBlockDomain, ownDomains, unblockRule } from "@/lib/blocking";
import { checkScope, deleteAllFrom, headerUnsub, parseUnsubMailto, previewDelete, showKey, similarKey, type Scope } from "@/lib/cleanup";
import { accountImap, smtpTransport } from "@/lib/imap/client";
import { buildMime } from "@/lib/google/mime";
import { copyToSent } from "@/lib/google/send";

type Body =
  | { action: "unsubscribe"; messageId: string }
  | { action: "unmute"; sender: string }
  | { action: "block"; messageId: string; scope: "sender" | "domain" }
  | { action: "unblock"; ruleId: string }
  // clean-up
  | { action: "unsubscribe_mail"; messageId: string }
  | { action: "delete_preview" | "delete_all"; scope: Scope; messageId?: string; value?: string };

const validEmail = (s: unknown): s is string => typeof s === "string" && /^[^\s@<>]+@[^\s@<>]+$/.test(s) && s.length < 200;

/**
 * Sender clean-up.
 * - unsubscribe: one-click unsubscribe when the sender supports it (else return their link / address),
 *   and from now on their mail goes quietly to Promotions.
 * - unmute: undo that.
 * - block: "Never show" this sender or their whole domain (owner only: it hides mail for everyone).
 * - unblock: undo a block or a mute by rule id (owner only).
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as Body;

  if (body.action === "unsubscribe") {
    if (!isUuid(body.messageId)) return jsonError("Not found", 404);
    const r = await unsubscribeSender(user, body.messageId);
    if (!r) return jsonError("Not found", 404);
    return NextResponse.json({ ok: true, ...r });
  }

  // second tap after "mailto_ready": send the sender's unsubscribe mail from the inbox that got their mail.
  // The address comes from an untrusted header, so: header mailto only, one recipient, short subject/body, IMAP only,
  // audited, and a copy goes to Sent.
  if (body.action === "unsubscribe_mail") {
    if (!isUuid(body.messageId)) return jsonError("Not found", 404);
    const [row] = await db
      .select({ m: schema.messages, a: schema.accounts })
      .from(schema.messages)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
      .where(and(eq(schema.messages.id, body.messageId), visibleAccounts(user)));
    if (!row) return jsonError("Not found", 404);
    if (row.a.provider !== "imap") return jsonError("Sending the unsubscribe mail works for IMAP inboxes only. Write it from Compose instead.");
    const head = headerUnsub(row.m.listUnsubscribe);
    const mail = head.mailto ? parseUnsubMailto(head.mailto) : null;
    if (!mail) return jsonError("This sender has no unsubscribe address.");
    const raw = buildMime({ from: row.a.email, to: mail.to, subject: mail.subject, text: mail.body });
    const { settings, password } = accountImap(row.a);
    await smtpTransport(settings, password).sendMail({ envelope: { from: row.a.email, to: [mail.to] }, raw });
    await copyToSent(row.a, raw).catch((e) => console.error("[unsubscribe] could not save to Sent:", (e as Error).message));
    await audit("sender.unsubscribe_mail", { userId: user.id, target: row.m.fromEmail?.toLowerCase(), details: { to: mail.to, from: row.a.email } });
    return NextResponse.json({ ok: true, to: mail.to });
  }

  // "Delete all from this sender / domain": preview (exact counts) and the delete itself
  if (body.action === "delete_preview" || body.action === "delete_all") {
    if (body.scope !== "sender" && body.scope !== "domain" && body.scope !== "similar") return jsonError("Pick sender or domain");
    let value = typeof body.value === "string" ? body.value.trim().toLowerCase() : "";
    let key: string | undefined;
    if (body.scope === "similar" && !body.messageId) return jsonError("Open a mail to delete mail like it");
    if (body.messageId) {
      if (!isUuid(body.messageId)) return jsonError("Not found", 404);
      const [m] = await db
        .select({ fromEmail: schema.messages.fromEmail })
        .from(schema.messages)
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
        .where(and(eq(schema.messages.id, body.messageId), visibleAccounts(user)));
      const from = m?.fromEmail?.toLowerCase() ?? "";
      value = body.scope === "domain" ? (from.split("@")[1] ?? "") : from;
      if (body.scope === "similar") {
        key = (m && (await similarKey(body.messageId))) || undefined;
        if (!key) return jsonError("This subject is too short or generic to match on. Use “Everything from this sender” instead.");
      }
    }
    const problem = await checkScope(user, body.scope, value);
    if (problem) return jsonError(problem);
    const pattern = key ? showKey(key) : undefined;
    if (body.action === "delete_preview") return NextResponse.json({ ok: true, value, pattern, ...(await previewDelete(user, body.scope, value, key)) });
    return NextResponse.json({ ok: true, value, pattern, ...(await deleteAllFrom(user, body.scope, value, key)) });
  }

  if (body.action === "unmute") {
    if (!validEmail(body.sender)) return jsonError("Bad sender");
    await muteSender(body.sender.toLowerCase(), false, user);
    await audit("sender.unmute", { userId: user.id, target: body.sender.toLowerCase() });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "block") {
    if (user.role !== "owner") return jsonError("Only the owner can block senders.", 403);
    if (!isUuid(body.messageId) || (body.scope !== "sender" && body.scope !== "domain")) return jsonError("Not found", 404);
    const [m] = await db
      .select({ fromEmail: schema.messages.fromEmail })
      .from(schema.messages)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
      .where(and(eq(schema.messages.id, body.messageId), visibleAccounts(user)));
    const sender = m?.fromEmail?.toLowerCase();
    if (!sender || !validEmail(sender)) return jsonError("This mail has no sender address to block.");
    const value = body.scope === "sender" ? sender : sender.split("@")[1];
    if (body.scope === "domain" && !canBlockDomain(value, await ownDomains())) return jsonError(`Can't block all of ${value} (a public mail service or your own domain). Block just this sender instead.`);
    const r = await blockSender(user, body.scope, value, body.messageId);
    await audit("sender.block", { userId: user.id, target: value, details: { scope: body.scope, count: r.count } });
    return NextResponse.json({ ok: true, ...r, value });
  }

  if (body.action === "unblock") {
    if (user.role !== "owner") return jsonError("Only the owner can change blocked senders.", 403);
    if (!isUuid(body.ruleId)) return jsonError("Not found", 404);
    const n = await unblockRule(body.ruleId);
    await audit("sender.unblock", { userId: user.id, target: body.ruleId, details: { count: n } });
    return NextResponse.json({ ok: true, count: n });
  }
  return jsonError("Unknown action");
}
