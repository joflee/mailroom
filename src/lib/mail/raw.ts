import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account } from "@/db/schema";
import { saveFile, MAX_ATTACH_BYTES } from "@/lib/files";
import { storeMessage, stripNul, type StoreAttachment } from "@/lib/mail/store";

/** Stores a raw RFC 5322 message from any non-Gmail provider (IMAP, Zoho MCP). */

const addr = (a: AddressObject | AddressObject[] | undefined) => (a ? (Array.isArray(a) ? a.map((x) => x.text).join(", ") : a.text) : null);
const refsOf = (m: ParsedMail) => (Array.isArray(m.references) ? m.references : m.references ? m.references.split(/\s+/) : []).filter(Boolean);

/** Thread key: reuse the thread of any message this one replies to, else start one from its first reference / own id. */
async function threadKey(account: Account, m: ParsedMail, prefix: string) {
  const refs = [...refsOf(m), ...(m.inReplyTo ? [m.inReplyTo] : [])];
  if (refs.length) {
    const [hit] = await db
      .select({ key: schema.threads.gmailThreadId })
      .from(schema.messages)
      .innerJoin(schema.threads, eq(schema.threads.id, schema.messages.threadId))
      .where(and(eq(schema.messages.accountId, account.id), inArray(schema.messages.rfcMessageId, refs)))
      .limit(1);
    if (hit) return hit.key;
  }
  return `${prefix}${refs[0] ?? m.messageId ?? `${Date.now()}-${Math.random()}`}`;
}

/** a header's raw value ("List-Unsubscribe: <…>" → "<…>"), unfolded */
function rawHeader(m: ParsedMail, name: string) {
  const line = m.headerLines?.find((h) => h.key === name)?.line;
  return line ? line.slice(line.indexOf(":") + 1).replace(/\r?\n[ \t]+/g, " ").trim() : null;
}

async function saveAttachments(m: ParsedMail) {
  const out: StoreAttachment[] = [];
  for (const a of m.attachments ?? []) {
    if (a.contentDisposition === "inline" && a.related) continue; // embedded images
    const cachedPath = a.size <= MAX_ATTACH_BYTES ? await saveFile("att", a.filename || "attachment", a.content) : null;
    out.push({ filename: a.filename || "attachment", mime: a.contentType ?? null, size: a.size ?? null, gmailAttachmentId: null, cachedPath });
  }
  return out;
}

/**
 * Fills in a message that was first stored from a preview only (the raw mail could not be fetched then).
 * Keeps its row, thread, read state and AI sorting; replaces body, headers and attachments.
 */
export async function completeFromRaw(messageId: string, source: Buffer) {
  const m = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true });
  const from = m.from?.value?.[0];
  const attachments = await saveAttachments(m);
  const text = m.text ?? null;
  await db.transaction(async (tx) => {
    await tx
      .update(schema.messages)
      .set(stripNul({
        rfcMessageId: m.messageId ?? null,
        referencesHeader: refsOf(m).join(" ") || null,
        replyTo: addr(m.replyTo),
        ...(from?.address ? { fromName: from.name || null, fromEmail: from.address.toLowerCase() } : {}),
        to: addr(m.to),
        cc: addr(m.cc),
        subject: m.subject ?? null,
        snippet: (text ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null,
        bodyText: text,
        bodyHtml: typeof m.html === "string" ? m.html : null,
        hasAttachments: attachments.length > 0,
        listUnsubscribe: rawHeader(m, "list-unsubscribe")?.slice(0, 2000) ?? null,
        listUnsubscribePost: rawHeader(m, "list-unsubscribe-post")?.slice(0, 200) ?? null,
      }))
      .where(eq(schema.messages.id, messageId));
    if (attachments.length) {
      await tx.insert(schema.attachments).values(attachments.map((a) => stripNul({ filename: a.filename, mime: a.mime, size: a.size, gmailAttachmentId: null, cachedPath: a.cachedPath ?? null, messageId }))).onConflictDoNothing();
    }
  });
}

/**
 * Parses and stores one incoming message. `id` is the provider's stable id (messages.gmail_id).
 * Returns the new row id when it was freshly stored (so it gets classified), else null.
 */
// `outgoing` stores a mail from the IMAP Sent folder as the owner's own sent mail (label SENT)
export async function ingestRaw(account: Account, opts: { id: string; source: Buffer; isRead: boolean; receivedAt?: Date; threadPrefix: string; outgoing?: boolean }) {
  const m = await simpleParser(opts.source, { skipImageLinks: true, skipTextToHtml: true });
  // same mail seen before under another id (e.g. after an IMAP UIDVALIDITY reset): skip it
  // (a sent mail also matches one the app sent itself, so it is not stored twice)
  if (m.messageId) {
    const [dupe] = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(and(eq(schema.messages.accountId, account.id), eq(schema.messages.rfcMessageId, m.messageId), opts.outgoing ? undefined : eq(schema.messages.isOutgoing, false)))
      .limit(1);
    if (dupe) return null;
  }
  const from = m.from?.value?.[0];
  const attachments = await saveAttachments(m);
  const text = m.text ?? null;
  return storeMessage(
    account,
    {
      gmailId: opts.id,
      gmailThreadId: await threadKey(account, m, opts.threadPrefix),
      rfcMessageId: m.messageId ?? null,
      referencesHeader: refsOf(m).join(" ") || null,
      replyTo: addr(m.replyTo),
      fromName: from?.name || null,
      fromEmail: from?.address?.toLowerCase() ?? null,
      to: addr(m.to),
      cc: addr(m.cc),
      subject: m.subject ?? null,
      snippet: (text ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null,
      bodyText: text,
      bodyHtml: typeof m.html === "string" ? m.html : null,
      receivedAt: opts.receivedAt ?? m.date ?? new Date(),
      labels: opts.outgoing ? ["SENT"] : ["INBOX", ...(opts.isRead ? [] : ["UNREAD"])],
      listUnsubscribe: rawHeader(m, "list-unsubscribe")?.slice(0, 2000) ?? null,
      listUnsubscribePost: rawHeader(m, "list-unsubscribe-post")?.slice(0, 200) ?? null,
      attachments,
    },
    opts.outgoing ?? false,
    opts.outgoing ? true : opts.isRead,
  );
}
