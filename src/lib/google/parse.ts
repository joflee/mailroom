import type { gmail_v1 } from "googleapis";

export type ParsedAttachment = { filename: string; mime: string | null; size: number | null; gmailAttachmentId: string | null };

export type ParsedMessage = {
  gmailId: string;
  gmailThreadId: string;
  rfcMessageId: string | null;
  referencesHeader: string | null;
  replyTo: string | null;
  fromName: string | null;
  fromEmail: string | null;
  to: string | null;
  cc: string | null;
  subject: string | null;
  snippet: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  receivedAt: Date;
  labels: string[];
  attachments: ParsedAttachment[];
  listUnsubscribe?: string | null;
  listUnsubscribePost?: string | null;
};

function b64url(data: string | null | undefined) {
  if (!data) return "";
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

export function parseAddress(raw: string | null): { name: string | null; email: string | null } {
  if (!raw) return { name: null, email: null };
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() };
  const e = raw.match(/[^\s<>"]+@[^\s<>"]+/);
  return { name: null, email: e ? e[0].toLowerCase() : null };
}

export function parseGmailMessage(msg: gmail_v1.Schema$Message): ParsedMessage {
  const headers = new Map<string, string>();
  for (const h of msg.payload?.headers ?? []) {
    if (h.name && h.value != null) headers.set(h.name.toLowerCase(), h.value);
  }

  let bodyText: string | null = null;
  let bodyHtml: string | null = null;
  const attachments: ParsedAttachment[] = [];

  const walk = (part: gmail_v1.Schema$MessagePart | undefined) => {
    if (!part) return;
    const mime = part.mimeType ?? "";
    if (part.filename && (part.body?.attachmentId || part.body?.data)) {
      attachments.push({
        filename: part.filename,
        mime: part.mimeType ?? null,
        size: part.body?.size ?? null,
        gmailAttachmentId: part.body?.attachmentId ?? null,
      });
    } else if (mime === "text/plain" && bodyText == null && part.body?.data) {
      bodyText = b64url(part.body.data);
    } else if (mime === "text/html" && bodyHtml == null && part.body?.data) {
      bodyHtml = b64url(part.body.data);
    }
    for (const p of part.parts ?? []) walk(p);
  };
  walk(msg.payload);

  const from = parseAddress(headers.get("from") ?? null);
  const internal = msg.internalDate ? new Date(Number(msg.internalDate)) : null;
  const headerDate = headers.get("date") ? new Date(headers.get("date")!) : null;

  return {
    gmailId: msg.id!,
    gmailThreadId: msg.threadId!,
    rfcMessageId: headers.get("message-id") ?? null,
    referencesHeader: headers.get("references") ?? null,
    replyTo: headers.get("reply-to") ?? null,
    fromName: from.name,
    fromEmail: from.email,
    to: headers.get("to") ?? null,
    cc: headers.get("cc") ?? null,
    subject: headers.get("subject") ?? null,
    snippet: msg.snippet ?? null,
    bodyText,
    bodyHtml,
    receivedAt: internal ?? (headerDate && !isNaN(headerDate.getTime()) ? headerDate : new Date()),
    labels: msg.labelIds ?? [],
    attachments,
    listUnsubscribe: headers.get("list-unsubscribe")?.slice(0, 2000) ?? null,
    listUnsubscribePost: headers.get("list-unsubscribe-post")?.slice(0, 200) ?? null,
  };
}
