import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit } from "@/lib/audit";
import { embed } from "@/lib/ai/embed";
import { checkHardRules } from "@/lib/ai/guard";
import { messagePlainText } from "@/lib/ai/classify";
import { MAX_ATTACH_BYTES, readStored, saveFile, storedExists } from "@/lib/files";
import { gmailFor } from "./gmail";
import { parseAddress } from "./parse";
import { buildMime, toBase64Url, type MimeAttachment } from "./mime";
import { randomUUID } from "node:crypto";
import { storeMessage } from "@/lib/mail/store";
import { brandedHtml } from "@/lib/brand";
import { cleanOutgoingHtml } from "@/lib/outgoingHtml";
import { getSignature, signatureImages } from "@/lib/signatures";
import { imageSize } from "@/lib/imageSize";
import { canTrackRecipients, hasOwnRecipient, newTrackingToken, plainHtml, publicAppUrl, stripOwnPixels, trackingEnabled, withPixel } from "@/lib/tracking";
import { accountImap, imapClient, smtpTransport } from "@/lib/imap/client";
import type { Account } from "@/db/schema";
import { ZohoAuthError, ZohoMcp } from "@/lib/zoho/mcp";
import { sendMail as zohoSendMail } from "@/lib/zoho/mail";
import { markZohoReconnect } from "@/lib/zoho/sync";

/** Save a sent message into the account's Sent folder over IMAP (so it shows in webmail too). */
export async function copyToSent(account: Account, raw: string) {
  const { settings, password } = accountImap(account);
  const client = imapClient(settings, password);
  await client.connect();
  try {
    let folder = settings.sentFolder;
    if (!folder) {
      const list = await client.list();
      folder = list.find((f) => f.specialUse === "\\Sent")?.path ?? list.find((f) => /^(inbox\.)?sent( items| messages)?$/i.test(f.path))?.path ?? "Sent";
    }
    const list = await client.list();
    if (!list.some((f) => f.path === folder)) await client.mailboxCreate(folder);
    await client.append(folder, Buffer.from(raw), ["\\Seen"]);
  } finally {
    await client.logout().catch(() => {});
  }
}

export class SendError extends Error {
  constructor(message: string, public warnings: { rule: string; match: string }[] = []) {
    super(message);
  }
}

/** Bytes of an incoming attachment, cached under FILES_DIR/att after the first download from Gmail. */
export async function attachmentBytes(attachmentId: string) {
  const [row] = await db
    .select({ a: schema.attachments, m: schema.messages, account: schema.accounts })
    .from(schema.attachments)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.attachments.messageId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(eq(schema.attachments.id, attachmentId));
  if (!row) throw new SendError("Attachment not found");
  if (row.a.cachedPath && (await storedExists(row.a.cachedPath))) return { row, data: await readStored(row.a.cachedPath) };
  if (!row.a.gmailAttachmentId || row.account.provider !== "gmail") throw new SendError("This attachment is too large or was not saved, so it can't be opened here");
  const gmail = gmailFor(row.account);
  const res = await gmail.users.messages.attachments.get({ userId: "me", messageId: row.m.gmailId, id: row.a.gmailAttachmentId });
  const data = Buffer.from(res.data.data ?? "", "base64url");
  const rel = await saveFile("att", row.a.filename, data);
  await db.update(schema.attachments).set({ cachedPath: rel }).where(eq(schema.attachments.id, attachmentId));
  return { row, data };
}

export function signatureText(html: string) {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitAddrs(s: string | null | undefined) {
  return (s ?? "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Who a reply goes to by default (Reply-To wins over From); reply-all adds the other To/Cc minus our own address. */
export function defaultRecipients(m: { replyTo: string | null; fromEmail: string | null; fromName: string | null; to: string | null; cc: string | null }, ownEmail: string, replyAll: boolean) {
  const primary = m.replyTo || (m.fromName ? `"${m.fromName}" <${m.fromEmail}>` : m.fromEmail || "");
  const primaryEmail = parseAddress(primary).email;
  if (!replyAll) return { to: primary, cc: "" };
  const others = [...splitAddrs(m.to), ...splitAddrs(m.cc)].filter((a) => {
    const e = parseAddress(a).email;
    return e && e !== ownEmail.toLowerCase() && e !== primaryEmail;
  });
  return { to: primary, cc: [...new Set(others)].join(", ") };
}

type SendInput = { draftId: string; userId: string; to: string; cc: string; text: string; overrideRules: boolean; branded?: boolean; subject?: string; bcc?: string; followUpDays?: number; html?: string | null; withSignature?: boolean };

/** "Remind me if no reply" fields; 0/undefined clears the reminder. */
function followUpFields(days: number | undefined, from: Date) {
  return days ? { followUpAt: new Date(from.getTime() + days * 86_400_000), followUpState: "waiting" } : { followUpAt: null, followUpState: null };
}

async function loadDraft(draftId: string) {
  const [row] = await db
    .select({ d: schema.drafts, m: schema.messages, account: schema.accounts, company: schema.companies })
    .from(schema.drafts)
    .leftJoin(schema.messages, eq(schema.messages.id, schema.drafts.messageId))
    .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${schema.drafts.accountId}, ${schema.messages.accountId})`)
    .leftJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
    .where(eq(schema.drafts.id, draftId));
  if (!row) throw new SendError("Draft not found");
  return row;
}

/** Checks done both when sending now and when scheduling. Throws SendError. */
async function preflight(row: Awaited<ReturnType<typeof loadDraft>>, opts: SendInput) {
  if (row.account.status !== "ok") throw new SendError(`Reconnect ${row.account.email} first`);
  const text = opts.text.trim();
  if (!text) throw new SendError("The message is empty");
  if (!row.m && !(opts.subject ?? row.d.subject)?.trim()) throw new SendError("Add a subject");
  if (!parseAddress(opts.to).email) throw new SendError("Add a recipient");
  if (/\[(price|date|amount|name|qty|quantity|tracking|link|hours|estimate|timeline|url|version)[^\]]*\]/i.test(text)) {
    throw new SendError("The reply still has a [placeholder]. Fill it in before sending.");
  }
  const warnings = checkHardRules(row.company?.hardRules ?? "", text);
  if (warnings.length && !opts.overrideRules) {
    throw new SendError(`Breaks a hard rule: ${warnings.map((w) => `${w.rule} (“${w.match}”)`).join("; ")}`, warnings);
  }
  const atts = await db.select().from(schema.draftAttachments).where(eq(schema.draftAttachments.draftId, row.d.id));
  if (atts.reduce((n, a) => n + a.size, 0) > MAX_ATTACH_BYTES) throw new SendError("Attachments are over 25 MB. Remove some (Drive links come later).");
  if (atts.length && row.account.provider === "zoho_mcp") {
    throw new SendError("This Zoho inbox can't send attachments yet (Zoho's MCP server has no upload tool). Remove them, or send from another inbox.");
  }
  return { text, warnings, atts };
}

/** Send Later: validates now, stores the final text, and the worker sends it at `at`. */
export async function scheduleDraft(opts: SendInput & { at: Date }) {
  const row = await loadDraft(opts.draftId);
  if (row.d.status !== "draft" && row.d.status !== "scheduled") throw new SendError("This reply was already sent or discarded");
  if (opts.at.getTime() < Date.now() + 60_000) throw new SendError("Pick a time at least a minute from now");
  if (opts.at.getTime() > Date.now() + 90 * 86_400_000) throw new SendError("Pick a time within the next 90 days");
  const { text } = await preflight(row, opts);
  await db
    .update(schema.drafts)
    .set({ status: "scheduled", scheduledAt: opts.at, draftText: text, toAddr: opts.to, ccAddr: opts.cc || null, bccAddr: opts.bcc || null, subject: opts.subject ?? row.d.subject, sendError: null, branded: !!opts.branded, withSignature: opts.withSignature !== false, bodyHtml: opts.html ? cleanOutgoingHtml(opts.html) : null, ...followUpFields(opts.followUpDays, opts.at) })
    .where(eq(schema.drafts.id, row.d.id));
  await audit("mail.scheduled", { userId: opts.userId, target: row.account.email, details: { draftId: row.d.id, at: opts.at.toISOString(), to: opts.to } });
}

export async function unscheduleDraft(draftId: string, userId: string) {
  await db.update(schema.drafts).set({ status: "draft", scheduledAt: null }).where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.status, "scheduled")));
  await audit("mail.unscheduled", { userId, target: draftId });
}

export async function sendDraft(opts: SendInput & { fromSchedule?: boolean }) {
  const row = await loadDraft(opts.draftId);
  const allowed = opts.fromSchedule ? row.d.status === "scheduled" : row.d.status === "draft" || row.d.status === "scheduled";
  if (!allowed) throw new SendError("This reply was already sent or discarded");
  const { text, warnings, atts } = await preflight(row, opts);

  // Claim the draft first so a double tap, a retry or the Send Later worker can never send it twice.
  const claimed = await db
    .update(schema.drafts)
    .set({ status: "sending" })
    .where(and(eq(schema.drafts.id, row.d.id), inArray(schema.drafts.status, opts.fromSchedule ? ["scheduled"] : ["draft", "scheduled"])))
    .returning({ id: schema.drafts.id });
  if (!claimed.length) throw new SendError("This mail was already sent or is being sent");
  let delivered = false;
  try {
    return await deliver();
  } catch (err) {
    // failed before the provider accepted it: give the draft back so it can be fixed and sent again
    if (!delivered) await db.update(schema.drafts).set({ status: row.d.status }).where(and(eq(schema.drafts.id, row.d.id), eq(schema.drafts.status, "sending")));
    throw err;
  }

  async function deliver() {
  // attachments
  const files: MimeAttachment[] = [];
  for (const a of atts) {
    if (a.source === "forward" && a.attachmentId) {
      const { data } = await attachmentBytes(a.attachmentId);
      files.push({ filename: a.filename, mime: a.mime ?? "application/octet-stream", data });
    } else if (a.path) {
      files.push({ filename: a.filename, mime: a.mime ?? "application/octet-stream", data: await readStored(a.path) });
    }
  }

  // the sender's own signature card for this company (when they made one and left "Signature" ticked);
  // otherwise the company's plain signature as before
  const card = opts.withSignature !== false ? await getSignature(opts.userId, row.company?.id) : null;
  const inline: { cid: string; filename: string; mime: string; data: Buffer }[] = [];
  let cardHtml = "";
  if (card && row.company) {
    const r = (await signatureImages(opts.userId, row.company.id, "send")).apply(card.html);
    cardHtml = r.html;
    inline.push(...r.inline);
  }
  const signature = card ? card.text : opts.withSignature !== false && row.company?.signatureHtml ? signatureText(row.company.signatureHtml) : "";
  const body = signature ? `${text}\n\n-- \n${signature}` : text;
  const sigBlock = cardHtml ? `<br><div style="margin-top:8px">${cardHtml}</div>` : "";
  // Branded: HTML version with the company logo inline (cid), sent alongside the plain text.
  let html: string | undefined;
  if (opts.branded && row.company) {
    let logoSrc: string | null = null;
    let logoSize: { w: number; h: number } | null = null;
    if (row.company.brand.logoPath) {
      const cid = `logo-${randomUUID()}@mail`;
      const data = await readStored(row.company.brand.logoPath);
      inline.push({ cid, filename: "logo.png", mime: row.company.brand.logoMime ?? "image/png", data });
      logoSrc = `cid:${cid}`;
      logoSize = imageSize(data);
    }
    html = brandedHtml({ brand: row.company.brand, companyName: row.company.name, text, bodyHtml: opts.html?.trim() ? cleanOutgoingHtml(opts.html) : null, signature: cardHtml ? undefined : signature || undefined, signatureHtml: cardHtml || undefined, logoSrc, logoSize });
  } else if (opts.html?.trim()) {
    // formatted / HTML mail from the composer; the company signature follows it
    const sigHtml = cardHtml ? sigBlock : signature ? `<br><br>-- <br>${cleanOutgoingHtml(row.company!.signatureHtml!)}` : "";
    html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.55;color:#1c1c1a">${cleanOutgoingHtml(opts.html)}${sigHtml}</div>`;
  }
  // a plain-text mail with a signature card still needs an HTML part to show the card
  if (!html && cardHtml) html = plainHtml(text).replace("</body>", `${sigBlock}</body>`);
  const sender = row.account.nickname || row.account.displayName;
  const from = sender ? `"${sender.replace(/"/g, "")}" <${row.account.email}>` : row.account.email;
  // Read status: a 1×1 image in an HTML part (needs a public APP_URL, so it is skipped on localhost).
  // Only the copy that goes out gets it (outHtml). The Sent copy and the app's own copy keep `html` without it, so
  // opening your own sent mail in any mail app can never count as "seen".
  if (html) html = stripOwnPixels(html);
  let outHtml = html;
  let trackToken: string | null = null;
  const trackBase = publicAppUrl();
  const companyAllowsTracking = row.company?.brand?.trackOpens !== false;
  const rcpts = [opts.to, opts.cc, opts.bcc ?? ""];
  if (trackBase && companyAllowsTracking && canTrackRecipients(rcpts) && (await trackingEnabled()) && !(await hasOwnRecipient(rcpts))) {
    trackToken = newTrackingToken();
    outHtml = withPixel(html ?? plainHtml(body), trackToken, trackBase);
  }

  let subject: string;
  let sentId: string | null = null;

  if (row.account.provider === "imap") {
    // IMAP/SMTP account: thread headers from what we stored; send by SMTP; keep a copy in the Sent folder.
    const msgId = row.m?.rfcMessageId ?? null;
    const refs = row.m ? [row.m.referencesHeader ?? "", msgId ?? ""].join(" ").trim() || null : null;
    const origSubject = row.m?.subject || "";
    subject = row.m ? (/^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`) : (opts.subject ?? row.d.subject ?? "").trim();
    const ownId = `<${randomUUID()}@${row.account.email.split("@")[1] ?? "mail.local"}>`;
    // Bcc goes only in the SMTP envelope, never in the headers
    const mime = { from, to: opts.to, cc: opts.cc || undefined, subject, inReplyTo: msgId, references: refs, text: body, inline, attachments: files, messageId: ownId };
    const raw = buildMime({ ...mime, html: outHtml });
    const { settings, password } = accountImap(row.account);
    const rcpt = [...splitAddrs(opts.to), ...splitAddrs(opts.cc), ...splitAddrs(opts.bcc)].map((a) => parseAddress(a).email).filter((e): e is string => !!e);
    await smtpTransport(settings, password).sendMail({ envelope: { from: row.account.email, to: rcpt }, raw });
    delivered = true;
    sentId = ownId;
    await markSent(subject, sentId);
    await copyToSent(row.account, buildMime({ ...mime, html })).catch((e) => console.error("[send] could not save to Sent:", (e as Error).message));
    await storeMessage(
      row.account,
      {
        gmailId: `sent:${ownId}`,
        gmailThreadId: row.m ? ((await db.select({ k: schema.threads.gmailThreadId }).from(schema.threads).where(eq(schema.threads.id, row.m.threadId)))[0]?.k ?? `imap:${ownId}`) : `imap:${ownId}`,
        rfcMessageId: ownId,
        referencesHeader: refs,
        replyTo: null,
        fromName: sender,
        fromEmail: row.account.email,
        to: opts.to,
        cc: opts.cc || null,
        subject,
        snippet: text.replace(/\s+/g, " ").slice(0, 200),
        bodyText: body,
        bodyHtml: html ?? null,
        receivedAt: new Date(),
        labels: ["SENT"],
        attachments: [],
      },
      true,
      true,
    ).catch((e) => console.error("[send] could not store the sent copy:", (e as Error).message));
  } else if (row.account.provider === "zoho_mcp") {
    // Zoho free plan: no SMTP, so the mail goes out through Zoho's MCP send tool (Zoho keeps it in Sent).
    const msgId = row.m?.rfcMessageId ?? null;
    const refs = row.m ? [row.m.referencesHeader ?? "", msgId ?? ""].join(" ").trim() || null : null;
    const origSubject = row.m?.subject || "";
    subject = row.m ? (/^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`) : (opts.subject ?? row.d.subject ?? "").trim();
    // cid: images (logo, signature photo) need MIME parts, which this tool can't carry: leave them out
    const noCid = (h: string | undefined) => h?.replace(/<img\b[^>]*\bsrc\s*=\s*["']?cid:[^>]*>/gi, "");
    const zohoHtml = noCid(outHtml);
    try {
      await zohoSendMail(new ZohoMcp(row.account), {
        fromAddress: from,
        toAddress: opts.to,
        ccAddress: opts.cc || undefined,
        bccAddress: opts.bcc || undefined,
        subject,
        content: zohoHtml ?? body,
        contentType: zohoHtml ? "html" : "plaintext",
        inReplyTo: msgId ?? undefined,
        referencesHeader: refs ?? undefined,
      });
    } catch (err) {
      if (err instanceof ZohoAuthError) {
        await markZohoReconnect(row.account, err.message);
        throw new SendError(`Zoho sign-in expired for ${row.account.email}. Reconnect it on the Accounts page, then send again.`);
      }
      throw err;
    }
    delivered = true;
    const ownId = `zoho-sent-${randomUUID()}`;
    sentId = ownId;
    await markSent(subject, sentId);
    // our own copy for the thread (Zoho's Sent folder isn't synced, so this is the only one in the app)
    await storeMessage(
      row.account,
      {
        gmailId: `sent:${ownId}`,
        gmailThreadId: row.m ? ((await db.select({ k: schema.threads.gmailThreadId }).from(schema.threads).where(eq(schema.threads.id, row.m.threadId)))[0]?.k ?? `zoho:${ownId}`) : `zoho:${ownId}`,
        rfcMessageId: null,
        referencesHeader: refs,
        replyTo: null,
        fromName: sender,
        fromEmail: row.account.email,
        to: opts.to,
        cc: opts.cc || null,
        subject,
        snippet: text.replace(/\s+/g, " ").slice(0, 200),
        bodyText: body,
        bodyHtml: noCid(html) ?? null,
        receivedAt: new Date(),
        labels: ["SENT"],
        attachments: [],
      },
      true,
      true,
    ).catch((e) => console.error("[send] could not store the sent copy:", (e as Error).message));
  } else {
    // Gmail: threading headers straight from Gmail (older rows may not have them stored)
    const gmail = gmailFor(row.account);
    let msgId: string | null = null;
    let refs: string | null = null;
    let threadId: string | undefined;
    if (row.m) {
      const meta = await gmail.users.messages.get({ userId: "me", id: row.m.gmailId, format: "metadata", metadataHeaders: ["Message-ID", "References", "Subject"] });
      const h = new Map((meta.data.payload?.headers ?? []).map((x) => [x.name?.toLowerCase(), x.value ?? ""]));
      msgId = h.get("message-id") || row.m.rfcMessageId || null;
      refs = [h.get("references") || row.m.referencesHeader || "", msgId ?? ""].join(" ").trim() || null;
      const origSubject = h.get("subject") || row.m.subject || "";
      subject = /^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`;
      threadId = meta.data.threadId ?? undefined;
    } else {
      subject = (opts.subject ?? row.d.subject ?? "").trim();
    }
    // Gmail reads the Bcc header, delivers to it and removes it from the sent copy
    const raw = buildMime({ from, to: opts.to, cc: opts.cc || undefined, bcc: opts.bcc || undefined, subject, inReplyTo: msgId, references: refs, text: body, html: outHtml, inline, attachments: files });
    const sent = await gmail.users.messages.send({ userId: "me", requestBody: { raw: toBase64Url(raw), threadId } });
    delivered = true;
    sentId = sent.data.id ?? null;
    await markSent(subject, sentId);
  }

  // The mail is out. Nothing below may turn this into a "not sent" error.
  try {
    await afterSend(subject, sentId);
  } catch (e) {
    console.error("[send] after-send bookkeeping failed:", (e as Error).message);
  }
  return { gmailId: sentId, threadId: row.m?.threadId ?? null, accountId: row.account.id };

  async function markSent(subject: string, sentId: string | null) {
    await db
      .update(schema.drafts)
      .set({ status: "sent", finalSentText: text, toAddr: opts.to, ccAddr: opts.cc || null, bccAddr: opts.bcc || null, subject, sentAt: new Date(), sentGmailId: sentId, ...(opts.fromSchedule ? {} : followUpFields(opts.followUpDays, new Date())) })
      .where(eq(schema.drafts.id, row.d.id))
      .catch((e) => console.error("[send] could not mark the draft sent:", (e as Error).message));
  }

  async function afterSend(subject: string, sentId: string | null) {
  if (trackToken) {
    await db.insert(schema.mailOpens).values({ draftId: row.d.id, token: trackToken, accountId: row.account.id, recipient: opts.to, subject }).catch((e) => console.error("[track]", e));
  }
  if (row.m) {
    await db
      .insert(schema.threadStatus)
      .values({ threadId: row.m.threadId, status: "replied" })
      .onConflictDoUpdate({ target: schema.threadStatus.threadId, set: { status: "replied", updatedAt: new Date() } });

    // learning: the final text (after the owner's edits) becomes a few-shot example for this company
    const incoming = messagePlainText(row.m);
    const embedding = await embed(incoming, "document").catch(() => null);
    await db.insert(schema.sentExamples).values({
      companyId: row.company?.id ?? null,
      messageId: row.m.id,
      instruction: row.d.instruction,
      incomingText: incoming.slice(0, 8000),
      finalReply: text,
      embedding: embedding ?? undefined,
    });
  }
  await audit("mail.sent", {
    userId: opts.userId,
    target: row.account.email,
    details: { draftId: row.d.id, kind: row.m ? "reply" : "new", to: opts.to, cc: opts.cc, bcc: opts.bcc, attachments: atts.length, sentId, provider: row.account.provider, overrideRules: warnings.length > 0 },
  });
  }
  }
}

/** The owner: any draft. Staff: drafts in business inboxes that they wrote themselves or the AI wrote (not another person's). */
export async function draftBelongsToViewer(draftId: string, viewer: { id: string; role: "owner" | "staff" }) {
  const [r] = await db
    .select({ isPersonal: schema.accounts.isPersonal, createdBy: schema.drafts.createdByUserId })
    .from(schema.drafts)
    .leftJoin(schema.messages, eq(schema.messages.id, schema.drafts.messageId))
    .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${schema.drafts.accountId}, ${schema.messages.accountId})`)
    .where(eq(schema.drafts.id, draftId));
  return !!r && (viewer.role === "owner" || (!r.isPersonal && (!r.createdBy || r.createdBy === viewer.id)));
}
