import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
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

/** Who loaded the image: Gmail/Apple/Outlook proxies, or a link scanner. */
export function clientFromUA(ua: string) {
  if (/GoogleImageProxy|ggpht\.com/i.test(ua)) return "gmail";
  if (/YahooMailProxy/i.test(ua)) return "yahoo";
  if (/Microsoft|Outlook|ms-office/i.test(ua)) return "outlook";
  if (/bot|crawler|spider|scanner|preview|proofpoint|mimecast|barracuda|symantec/i.test(ua)) return "scanner";
  if (/Mac OS X.*AppleWebKit(?!.*Safari)|iPhone|iPad/i.test(ua)) return "apple";
  return null;
}
