import { randomBytes } from "node:crypto";

export type MimeAttachment = { filename: string; mime: string; data: Buffer };

/** RFC 2047 encode a header value when it has non-ASCII characters. */
export function encodeHeader(v: string) {
  return /^[\x00-\x7F]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

/** "Rāj Kumār <r@x.com>, b@y.com" → display names RFC 2047-encoded when not plain ASCII. */
export function encodeAddressList(list: string) {
  const parts = list.match(/(?:"[^"]*"|[^,])+/g) ?? [];
  return parts
    .map((p) => {
      const m = p.trim().match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
      if (!m) return p.trim();
      const name = m[1].trim();
      if (!name) return `<${m[2]}>`;
      return /^[\x20-\x7E]*$/.test(name) ? `"${name.replace(/"/g, "")}" <${m[2]}>` : `${encodeHeader(name)} <${m[2]}>`;
    })
    .filter(Boolean)
    .join(", ");
}

const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
const clean = (v: string) => v.replace(/[\r\n]+/g, " ").trim(); // no header injection

export function buildMime(opts: {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  inReplyTo?: string | null;
  references?: string | null;
  text: string;
  html?: string;
  inline?: (MimeAttachment & { cid: string })[];
  attachments?: MimeAttachment[];
  messageId?: string;
}): string {
  const headers = [
    `From: ${encodeAddressList(clean(opts.from))}`,
    `To: ${encodeAddressList(clean(opts.to))}`,
    ...(opts.cc ? [`Cc: ${encodeAddressList(clean(opts.cc))}`] : []),
    ...(opts.bcc ? [`Bcc: ${encodeAddressList(clean(opts.bcc))}`] : []),
    `Subject: ${encodeHeader(clean(opts.subject))}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${clean(opts.inReplyTo)}`] : []),
    ...(opts.references ? [`References: ${clean(opts.references)}`] : []),
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    ...(opts.messageId ? [`Message-ID: ${clean(opts.messageId)}`] : []),
    "MIME-Version: 1.0",
  ];
  const textPart = [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(Buffer.from(opts.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64")),
  ].join("\r\n");

  // body: text only, or multipart/alternative (text + html), wrapped in multipart/related when the html has inline images
  let bodyPart = textPart;
  if (opts.html) {
    const alt = `alt_${randomBytes(12).toString("hex")}`;
    const htmlPart = ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(opts.html, "utf8").toString("base64"))].join("\r\n");
    bodyPart = [`Content-Type: multipart/alternative; boundary="${alt}"`, "", `--${alt}\r\n${textPart}`, `--${alt}\r\n${htmlPart}`, `--${alt}--`, ""].join("\r\n");
    if (opts.inline?.length) {
      const rel = `rel_${randomBytes(12).toString("hex")}`;
      const imgs = opts.inline.map((i) =>
        [`Content-Type: ${clean(i.mime)}; name="${clean(i.filename)}"`, `Content-ID: <${clean(i.cid)}>`, `Content-Disposition: inline; filename="${clean(i.filename)}"`, "Content-Transfer-Encoding: base64", "", wrap76(i.data.toString("base64"))].join("\r\n"),
      );
      bodyPart = [`Content-Type: multipart/related; boundary="${rel}"`, "", `--${rel}\r\n${bodyPart}`, ...imgs.map((p) => `--${rel}\r\n${p}`), `--${rel}--`, ""].join("\r\n");
    }
  }

  if (!opts.attachments?.length) return [...headers, bodyPart].join("\r\n");

  const boundary = `mix_${randomBytes(12).toString("hex")}`;
  const parts = [
    bodyPart,
    ...opts.attachments.map((a) => {
      const name = encodeHeader(clean(a.filename).replace(/"/g, ""));
      return [
        `Content-Type: ${clean(a.mime || "application/octet-stream")}; name="${name}"`,
        `Content-Disposition: attachment; filename="${name}"`,
        "Content-Transfer-Encoding: base64",
        "",
        wrap76(a.data.toString("base64")),
      ].join("\r\n");
    }),
  ];
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    ...parts.map((p) => `--${boundary}\r\n${p}`),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export const toBase64Url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
