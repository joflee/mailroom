import type { Brand } from "@/db/schema";
import { fitBox } from "@/lib/imageSize";

/** Fonts every mail app can show (custom web fonts are ignored by Gmail/Outlook). */
export const EMAIL_FONTS = [
  ["Helvetica, Arial, sans-serif", "Helvetica / Arial (clean)"],
  ["Georgia, 'Times New Roman', serif", "Georgia (elegant serif)"],
  ["'Trebuchet MS', Tahoma, sans-serif", "Trebuchet (friendly)"],
  ["Verdana, Geneva, sans-serif", "Verdana (wide, readable)"],
  ["'Palatino Linotype', Palatino, serif", "Palatino (classic)"],
] as const;

export const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const url = (u?: string) => {
  if (!u) return null;
  const v = /^https?:\/\//i.test(u) ? u : `https://${u}`;
  try {
    return new URL(v).toString();
  } catch {
    return null;
  }
};

export function hasBrand(b: Brand | null | undefined) {
  return !!b && !!(b.logoPath || b.primaryColor);
}

/** Text → safe HTML paragraphs; bare links become clickable. */
function textToHtml(text: string, color: string) {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => {
      const safe = esc(p).replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="color:${color};">$1</a>`).replace(/\n/g, "<br>");
      return `<p style="margin:0 0 14px 0;">${safe}</p>`;
    })
    .join("");
}

/**
 * Table-based, inline-styled branded e-mail (works in Gmail web/mobile and Outlook).
 * `logoSrc` is "cid:…" when sending, or a data: URL for the in-app preview.
 */
/** Formatted / HTML body inside the branded frame: links in the accent colour, paragraphs spaced like plain text. */
function styleBody(html: string, color: string) {
  return html
    .replace(/<a\b(?![^>]*\bstyle=)/gi, `<a style="color:${color};"`)
    .replace(/<p\b(?![^>]*\bstyle=)/gi, '<p style="margin:0 0 14px 0;"');
}

/**
 * `bodyHtml` (already cleaned) is used instead of `text` when the mail was written in Formatted or HTML mode.
 */
/** Logo fitted into a 240×48 box with its own shape (explicit width + height: Outlook ignores CSS sizes). */
function logoTag(src: string, alt: string, size?: { w: number; h: number } | null) {
  const { w, h } = fitBox(size ?? null, 240, 48);
  return w
    ? `<img src="${esc(src)}" alt="${esc(alt)}" width="${w}" height="${h}" style="display:block;width:${w}px;height:${h}px;border:0;">`
    : `<img src="${esc(src)}" alt="${esc(alt)}" height="44" style="display:block;height:44px;width:auto;max-width:240px;border:0;">`;
}

export function brandedHtml(opts: { brand: Brand; companyName: string; text: string; bodyHtml?: string | null; signature?: string; signatureHtml?: string; logoSrc?: string | null; logoSize?: { w: number; h: number } | null }) {
  const b = opts.brand;
  const primary = hex(b.primaryColor, "#1f2937");
  const accent = hex(b.accentColor, primary);
  const font = EMAIL_FONTS.some(([f]) => f === b.font) ? b.font! : EMAIL_FONTS[0][0];
  const site = url(b.website);
  const socials = (
    [
      ["Instagram", url(b.instagram)],
      ["Facebook", url(b.facebook)],
      ["LinkedIn", url(b.linkedin)],
      ["WhatsApp", b.whatsapp ? `https://wa.me/${b.whatsapp.replace(/\D/g, "")}` : null],
    ] as const
  ).filter(([, u]) => u);
  const contact = [b.phone && esc(b.phone), site && `<a href="${esc(site)}" style="color:${accent};text-decoration:none;">${esc(site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</a>`].filter(Boolean).join(" &nbsp;·&nbsp; ");

  const header = opts.logoSrc
    ? logoTag(opts.logoSrc, opts.companyName, opts.logoSize)
    : `<span style="font-size:20px;font-weight:bold;color:#ffffff;letter-spacing:.3px;">${esc(opts.companyName)}</span>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.companyName)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:${font};">
<tr><td style="background:${opts.logoSrc ? "#ffffff" : primary};padding:22px 28px;border-bottom:3px solid ${primary};">${header}</td></tr>
${b.tagline ? `<tr><td style="padding:10px 28px 0 28px;font-size:12px;letter-spacing:.6px;text-transform:uppercase;color:${accent};">${esc(b.tagline)}</td></tr>` : ""}
<tr><td style="padding:22px 28px 6px 28px;font-size:15px;line-height:1.6;color:#1f2937;">${opts.bodyHtml?.trim() ? styleBody(opts.bodyHtml, accent) : textToHtml(opts.text, accent)}</td></tr>
${opts.signatureHtml ? `<tr><td style="padding:0 28px 18px 28px;">${opts.signatureHtml}</td></tr>` : opts.signature ? `<tr><td style="padding:0 28px 18px 28px;font-size:13px;line-height:1.5;color:#6b7280;">${esc(opts.signature).replace(/\n/g, "<br>")}</td></tr>` : ""}
<tr><td style="padding:16px 28px 22px 28px;border-top:1px solid #eeeeee;font-size:12px;line-height:1.6;color:#6b7280;">
<div style="font-weight:bold;color:${primary};">${esc(opts.companyName)}</div>
${contact ? `<div>${contact}</div>` : ""}
${b.address ? `<div>${esc(b.address)}</div>` : ""}
${socials.length ? `<div style="padding-top:6px;">${socials.map(([n, u]) => `<a href="${esc(u!)}" style="color:${accent};text-decoration:none;margin-right:12px;">${n}</a>`).join("")}</div>` : ""}
${b.footerNote ? `<div style="padding-top:8px;color:#9ca3af;">${esc(b.footerNote)}</div>` : ""}
</td></tr></table></td></tr></table></body></html>`;
}

/** Facts from the branding the AI may use in replies. */
export function brandFacts(b: Brand | null | undefined) {
  if (!b) return "";
  const lines = [
    b.tagline && `Tagline: ${b.tagline}`,
    b.website && `Website: ${b.website}`,
    b.phone && `Phone: ${b.phone}`,
    b.whatsapp && `WhatsApp: ${b.whatsapp}`,
    b.address && `Address: ${b.address}`,
    b.instagram && `Instagram: ${b.instagram}`,
  ].filter(Boolean);
  return lines.length ? `Company contact details (use only when relevant, never invent others):\n${lines.join("\n")}` : "";
}
