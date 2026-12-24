import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { appUrl } from "@/lib/google/oauth";

/** Read receipts are on unless turned off in Settings. They need a public APP_URL (not localhost). */
export async function trackingEnabled() {
  const [row] = await db.select({ v: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, "track_opens"));
  return row?.v !== "off";
}

export function publicAppUrl() {
  const u = appUrl();
  return /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u) ? null : u;
}

/**
 * UK / EU / EEA addresses are never tracked: under UK PECR and the EU ePrivacy rules a tracking pixel needs
 * the recipient's prior consent. (Generic domains like gmail.com can't be placed and stay tracked unless the
 * company switches read status off.)
 */
const NO_TRACK_TLDS = /\.(uk|eu|ie|de|fr|it|es|nl|be|lu|at|dk|se|fi|no|is|pt|pl|cz|sk|hu|ro|bg|gr|cy|mt|si|hr|ee|lv|lt|li|ch)$/i;
export function canTrackRecipients(addrs: string[]) {
  const emails = addrs.flatMap((a) => a.match(/[^\s<>"',]+@[^\s<>"',]+/g) ?? []);
  return emails.length > 0 && emails.every((e) => !NO_TRACK_TLDS.test(e.split("@")[1] ?? ""));
}

/**
 * True when one of the recipients is an inbox connected here (or a user of this app): opening that copy is us
 * reading our own mail, which can't be told apart from the customer opening theirs, so such mail is not tracked.
 */
export async function hasOwnRecipient(addrs: string[]) {
  const emails = new Set(addrs.flatMap((a) => a.toLowerCase().match(/[^\s<>"',]+@[^\s<>"',]+/g) ?? []));
  if (!emails.size) return false;
  const [accounts, users] = await Promise.all([db.select({ e: schema.accounts.email }).from(schema.accounts), db.select({ e: schema.users.email }).from(schema.users)]);
  return [...accounts, ...users].some((x) => emails.has(x.e.toLowerCase()));
}

export function newTrackingToken() {
  return randomBytes(18).toString("base64url");
}

export const pixelTag = (token: string, base: string) => `<img src="${base}/api/t/${token}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0;" />`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Plain-looking HTML version of a text mail (so it can carry the read-receipt image). */
export function plainHtml(text: string) {
  const body = esc(text.trim())
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px 0;">${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222;">${body}</body></html>`;
}

/** Puts the read-receipt image into an HTML mail. */
export function withPixel(html: string, token: string, base: string) {
  const tag = pixelTag(token, base);
  return html.includes("</body>") ? html.replace("</body>", `${tag}</body>`) : html + tag;
}

/**
 * Removes our own read-status image from an HTML mail. Used for the copy kept in Sent, for mail shown in the app
 * (a customer's reply quotes our mail, image included) and before a new image is added.
 */
export function stripOwnPixels(html: string) {
  // also matches Gmail's rewritten form: src="https://ci3.googleusercontent.com/…#https://<app>/api/t/<token>"
  const host = appUrl().replace(/^https?:\/\//, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.replace(new RegExp(`<img\\b[^>]*${host}/api/t/[A-Za-z0-9_-]{16,40}[^>]*>`, "gi"), "");
}

/**
 * True when a mail in one of the connected inboxes contains this image: a customer's reply that quotes our mail, a copy
 * sent to ourselves, or an old Sent copy that still has it. From then on a load may just be the owner reading that mail
 * in another mail app, so it says nothing about the customer.
 * (Gmail accounts: the API keeps exactly what was sent, so the Sent copy always has the image; it is left out here,
 * otherwise nothing sent from Gmail could ever show as seen.)
 */
export async function pixelInOwnMail(token: string, sentAt: Date) {
  const [hit] = await db.execute<{ one: number }>(sql`
    select 1 as one from messages m join accounts a on a.id = m.account_id
    where m.received_at > ${new Date(sentAt.getTime() - 3600_000).toISOString()}::timestamptz
      and not (m.is_outgoing and a.provider = 'gmail')
      and position(${token} in m.body_html) > 0
    limit 1`);
  return !!hit;
}

/**
 * Who loaded the image. "scanner" = a machine check, never a person. "apple_proxy" = Apple's Mail Privacy Protection,
 * which loads every image by itself, often without the mail being opened.
 */
export function clientFromUA(ua: string) {
  if (/^Mozilla\/5\.0$/.test(ua.trim())) return "apple_proxy"; // Apple sends exactly this, nothing more
  if (/Edge\/12\.246/.test(ua)) return "scanner"; // Gmail's own check when the mail arrives
  if (/GoogleImageProxy|ggpht\.com/i.test(ua)) return "gmail";
  if (/YahooMailProxy/i.test(ua)) return "yahoo";
  if (/Microsoft|Outlook|ms-office/i.test(ua)) return "outlook";
  if (/bot|crawler|spider|scanner|preview|proofpoint|mimecast|barracuda|symantec/i.test(ua)) return "scanner";
  if (/Mac OS X.*AppleWebKit(?!.*Safari)|iPhone|iPad/i.test(ua)) return "apple";
  return null;
}
