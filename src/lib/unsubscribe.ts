import { publicHttpsRequest } from "@/lib/publicHttps";

export type UnsubInfo = { oneClick: string | null; url: string | null; mailto: string | null };

/** From the List-Unsubscribe header, else an "unsubscribe" link in the mail body. */
export function unsubscribeInfo(m: { listUnsubscribe: string | null; listUnsubscribePost: string | null; bodyHtml: string | null }): UnsubInfo | null {
  const parts = [...(m.listUnsubscribe ?? "").matchAll(/<([^>]+)>/g)].map((x) => x[1].trim());
  const https = parts.find((u) => /^https:\/\//i.test(u)) ?? null;
  const mailto = parts.find((u) => /^mailto:/i.test(u)) ?? null;
  const oneClick = https && /One-Click/i.test(m.listUnsubscribePost ?? "") ? https : null;
  let url = https;
  if (!url && m.bodyHtml) {
    for (const a of m.bodyHtml.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
      const href = a[1].replace(/&amp;/g, "&");
      const label = a[2].replace(/<[^>]+>/g, " ");
      if (/^https:\/\//i.test(href) && /unsubscribe|opt[- ]?out|unsub|email preferences/i.test(`${label} ${href}`)) {
        url = href;
        break;
      }
    }
  }
  if (!oneClick && !url && !mailto) return null;
  return { oneClick, url, mailto };
}

/**
 * RFC 8058 one-click unsubscribe: POST "List-Unsubscribe=One-Click" to the sender's https URL.
 * The URL comes from an e-mail, so only public https hosts are allowed, no redirects, short timeout.
 */
export async function oneClickUnsubscribe(url: string) {
  const u = new URL(url);
  const res = await publicHttpsRequest(u, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "Mail-Unsubscribe/1.0" },
    body: "List-Unsubscribe=One-Click",
  });
  return res.status < 400;
}
