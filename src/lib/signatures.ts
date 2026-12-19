import { randomUUID } from "node:crypto";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { visibleAccounts, type Viewer } from "@/lib/access";
import { db, schema } from "@/db";
import { anthropic } from "@/lib/settings";
import { cleanOutgoingHtml } from "@/lib/outgoingHtml";
import { readStored } from "@/lib/files";
import { EMAIL_FONTS, hex } from "@/lib/brand";
import { fitBox, imageSize } from "@/lib/imageSize";
import { SOCIAL_ICON_SIZE, SOCIAL_NAMES, socialIconPng, socialKey, type SocialKey } from "@/lib/socialIcons";

// Used by sendDraft (also in the worker), so no "server-only" here.

export type Sig = { html: string; text: string };

export async function getSignature(userId: string, companyId: string | null | undefined): Promise<Sig | null> {
  if (!companyId) return null;
  const [s] = await db
    .select({ html: schema.signatures.html, text: schema.signatures.text })
    .from(schema.signatures)
    .where(and(eq(schema.signatures.userId, userId), eq(schema.signatures.companyId, companyId)));
  return s ?? null;
}

/** Signature HTML is cleaned like any outgoing HTML; only https / mailto / tel / cid links and images stay. */
export function cleanSignature(sig: Sig): Sig {
  return { html: cleanOutgoingHtml(sig.html).slice(0, 30_000), text: sig.text.replace(/\r/g, "").trim().slice(0, 2000) };
}

export async function saveSignature(userId: string, companyId: string, sig: Sig) {
  const c = cleanSignature(sig);
  await db
    .insert(schema.signatures)
    .values({ userId, companyId, ...c })
    .onConflictDoUpdate({ target: [schema.signatures.userId, schema.signatures.companyId], set: { ...c, updatedAt: new Date() } });
  return c;
}

export async function deleteSignature(userId: string, companyId: string) {
  await db.delete(schema.signatures).where(and(eq(schema.signatures.userId, userId), eq(schema.signatures.companyId, companyId)));
}

async function people(userId: string, companyId: string) {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, companyId));
  return { u, c };
}

/**
 * `cid:logo` / `cid:icon` (square) / `cid:photo` in a signature become real images:
 * for the in-app preview as data: URLs, for sending as inline attachments.
 */
/**
 * Brand images are often huge (a 1024px icon is ~270 KB) but shown at 64 px; they are attached to every mail, so big
 * files are scaled to twice the display size (sharp for retina screens). Falls back to the original if sharp is missing.
 */
async function shrink(data: Buffer, maxW: number, maxH: number) {
  if (data.length < 30_000) return data;
  try {
    const sharp = (await import("sharp")).default;
    const out = await sharp(data).resize({ width: maxW, height: maxH, fit: "inside", withoutEnlargement: true }).toBuffer();
    return out.length && out.length < data.length ? out : data;
  } catch {
    return data;
  }
}

export async function signatureImages(userId: string, companyId: string, mode: "preview" | "send") {
  const { u, c } = await people(userId, companyId);
  const out: { key: string; mime: string; data: Buffer }[] = [];
  if (c?.brand.iconPath) out.push({ key: "icon", mime: c.brand.iconMime ?? "image/png", data: await readStored(c.brand.iconPath).catch(() => Buffer.alloc(0)) });
  if (c?.brand.logoPath) out.push({ key: "logo", mime: c.brand.logoMime ?? "image/png", data: await readStored(c.brand.logoPath).catch(() => Buffer.alloc(0)) });
  if (u?.photoPath) out.push({ key: "photo", mime: u.photoPath.endsWith(".png") ? "image/png" : "image/jpeg", data: await readStored(u.photoPath).catch(() => Buffer.alloc(0)) });
  // social network icons (cid:ic-linkedin ...): small generated PNGs, attached only when the card uses them
  for (const k of Object.keys(SOCIAL_NAMES) as SocialKey[]) out.push({ key: `ic-${k}`, mime: "image/png", data: (await socialIconPng(k)) ?? Buffer.alloc(0) });
  for (const o of out) {
    if (o.key === "icon") o.data = await shrink(o.data, 128, 128);
    else if (o.key === "logo") o.data = await shrink(o.data, 340, 96);
  }
  const ok = out.filter((x) => x.data.length);
  return {
    apply(html: string) {
      let h = html;
      const inline: { cid: string; filename: string; mime: string; data: Buffer }[] = [];
      for (const img of ok) {
        if (!h.includes(`cid:${img.key}`)) continue;
        if (mode === "preview") h = h.replaceAll(`cid:${img.key}`, `data:${img.mime};base64,${img.data.toString("base64")}`);
        else {
          const cid = `${img.key}-${randomUUID()}@mail`;
          h = h.replaceAll(`cid:${img.key}`, `cid:${cid}`);
          inline.push({ cid, filename: `${img.key}.${img.mime.split("/")[1]}`, mime: img.mime, data: img.data });
        }
      }
      // an image we don't have (logo removed later): drop the tag instead of showing a broken picture
      h = h.replace(/<img\b[^>]*src="cid:ic-[a-z]+"[^>]*alt="([^"]*)"[^>]*>/gi, "$1"); // no icon file: show the network name instead
      h = h.replace(/<img\b[^>]*src="cid:(logo|icon|photo)"[^>]*>/gi, "");
      return { html: h, inline };
    },
  };
}

/** Relative luminance 0 (black) .. 1 (white) of #rrggbb. */
function luminance(h: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** `h` mixed with white (t = share of the colour), for the hairline divider. */
function tint(h: string, t: number) {
  const c = [1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * t + 255 * (1 - t)).toString(16).padStart(2, "0"));
  return `#${c.join("")}`;
}

const escAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * Makes the AI's HTML safe for every mail app, whatever the model wrote:
 * - no <style> / <script>; only the inline images we know (cid:logo or cid:icon, cid:photo), no remote / data images
 * - logo / icon and photo get their real width + height as attributes (Outlook ignores CSS sizes and would show the file at native size)
 * - every table gets cellpadding / cellspacing / border 0 and role="presentation" (Outlook adds gaps and borders otherwise)
 */
export function finishSignatureHtml(html: string, o: { company: string; name: string; image: { key: "logo" | "icon"; w: number; h: number } | null; photo: number; ring: string }) {
  let h = html.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, "");
  h = h.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*["']?cid:(logo|icon|photo|ic-[a-z]+)["']?/i.exec(tag)?.[1]?.toLowerCase();
    if (src?.startsWith("ic-")) {
      const k = src.slice(3) as SocialKey;
      if (!SOCIAL_NAMES[k]) return "";
      const px = SOCIAL_ICON_SIZE;
      return `<img src="cid:${src}" alt="${SOCIAL_NAMES[k]}" width="${px}" height="${px}" border="0" style="display:block;width:${px}px;height:${px}px;border:0;">`;
    }
    if (src === "logo" || src === "icon") {
      // only the company image chosen for this signature (logo or square icon) may appear; the other one is dropped
      if (!o.image || o.image.key !== src) return "";
      const dims = o.image.w ? `width="${o.image.w}" height="${o.image.h}" style="display:block;width:${o.image.w}px;height:${o.image.h}px;border:0;"` : `height="40" style="display:block;height:40px;width:auto;border:0;"`;
      return `<img src="cid:${src}" alt="${escAttr(o.company)}" ${dims} border="0">`;
    }
    // round photo inside a thin ring in the brand accent colour (Outlook desktop shows it square, without the ring)
    if (src === "photo") return `<img src="cid:photo" alt="${escAttr(o.name)}" width="${o.photo}" height="${o.photo}" border="0" style="display:block;width:${o.photo}px;height:${o.photo}px;border-radius:50%;border:2px solid ${o.ring};padding:3px;">`;
    return ""; // any other picture (remote, base64, tracking pixel) is dropped
  });
  h = h.replace(/<table\b([^>]*)>/gi, (_m, attrs: string) => {
    let a = attrs;
    for (const [k, v] of [["cellpadding", "0"], ["cellspacing", "0"], ["border", "0"], ["role", "presentation"]] as const) {
      if (!new RegExp(`\\b${k}\\s*=`, "i").test(a)) a += ` ${k}="${v}"`;
    }
    return `<table${a}>`;
  });
  return h.trim();
}

/** Builds the signature card (fixed template, same layout every time) from the person's profile and the company's branding. Not saved until the owner saves it. `wish` only matters for "use the square icon". */
export async function generateSignature(userId: string, companyId: string, wish = ""): Promise<Sig> {
  const { u, c } = await people(userId, companyId);
  if (!u || !c) throw new Error("Not found");
  const b = c.brand ?? {};
  // the company's authorised person signs (set on the Signatures page); otherwise the logged-in person
  const signer = b.signerName?.trim();
  const isMe = !signer || signer.toLowerCase() === (u.name ?? "").trim().toLowerCase();
  const primary = hex(b.primaryColor, "#1f2937");
  const accent = hex(b.accentColor, hex(b.primaryColor, "#2563eb"));
  // the logo's real shape: given to the model and enforced afterwards (Outlook needs explicit width + height)
  // the owner can ask for the company's square icon instead of the wide logo ("use the square icon")
  const wantsIcon = /square\s+(logo|icon|image|mark|version|one)|\b(icon|favicon|logomark)\b/i.test(wish);
  const iconBuf = b.iconPath ? await readStored(b.iconPath).catch(() => null) : null;
  if (wantsIcon && !iconBuf) throw new Error("This company has no square icon yet. Upload one on the company's Branding page (Square icon), then generate again.");
  const logoBuf = b.logoPath ? await readStored(b.logoPath).catch(() => null) : null;
  const imageKey: "logo" | "icon" | null = wantsIcon && iconBuf ? "icon" : logoBuf ? "logo" : null;
  const iconFit = iconBuf ? fitBox(imageSize(iconBuf), 64, 64) : null;
  const imageBox = !imageKey ? null : imageKey === "icon" ? (iconFit?.w ? iconFit : { w: 64, h: 64 }) : fitBox(imageSize(logoBuf!), 170, 48);
  const hasPhoto = isMe && !!u.photoPath;
  const name = signer || u.name || u.email.split("@")[0];
  const facts = {
    name,
    job_title: b.signerTitle?.trim() || (isMe ? u.jobTitle || "" : ""),
    phone: b.signerPhone?.trim() || (isMe ? u.phone || "" : "") || b.phone || "",
    email: "",
    company: c.kind === "personal" ? "" : c.name,
    tagline: b.tagline || "",
    website: b.website || "",
    address: b.address || "",
    whatsapp: b.whatsapp || "",
    // company links: shown under the logo. Personal links (the signer's own profiles): shown with their details.
    company_links: linkList([["Instagram", b.instagram], ["Pinterest", b.pinterest], ["YouTube", b.youtube], ["Facebook", b.facebook], ["LinkedIn", b.linkedin]], b.whatsapp),
    personal_links: isMe ? linkList([["LinkedIn", u.socials?.linkedin], ["Facebook", u.socials?.facebook], ["Instagram", u.socials?.instagram], ["X", u.socials?.x]]) : [],
    font: (EMAIL_FONTS.some(([f]) => f === b.font) ? b.font : undefined) ?? EMAIL_FONTS[0][0],
    // colours chosen so text stays readable on white and when a mail app darkens the page
    name_color: luminance(primary) > 0.5 ? "#222222" : primary,
    link_color: luminance(accent) > 0.5 ? "#2563eb" : accent,
    divider_color: tint(accent, 0.3),
    detail_color: "#555555",
    muted_color: "#6b6b6b",
    // the one company image to show: the wide "logo", or the "square icon" when the owner asked for it
    company_image: imageKey ?? "none",
    company_image_width: imageBox?.w ? imageBox.w : undefined,
    company_image_height: imageBox?.w ? imageBox.h : undefined,
    has_photo: hasPhoto,
  };
  const img = imageKey && imageBox ? { key: imageKey, ...imageBox } : null;
  const finish = (h: string) => cleanSignature({ html: finishSignatureHtml(h, { company: facts.company || name, name, image: img, photo: 96, ring: accent }), text: signatureText(facts) });
  const card = renderSignatureCard(facts, { photo: 96, ring: accent, img });
  // a wish that only asks for the square icon is already applied above: no AI needed
  const onlyIcon = wantsIcon && wish.replace(/square\s+(logo|icon|image|mark|version|one)|\b(icon|favicon|logomark|use|the|please|my|companys?|instead|of|logo)\b|\W+/gi, "").trim() === "";
  if (!wish.trim() || onlyIcon) return finish(card);
  // the owner's note (style change, or a line to add): the AI restyles the same card, it never designs a new one
  const ai = await anthropic();
  if (!ai) throw new Error("Add the AI key in Settings to use a style wish. Clear the wish box to get the standard card.");
  const r = await ai.client.messages.parse({
    model: ai.cfg.draftModel,
    max_tokens: 3000,
    system: WISH_PROMPT,
    output_config: { effort: "low", format: zodOutputFormat(z.object({ html: z.string() })) },
    messages: [{ role: "user", content: `REFERENCE CARD:\n${card}\n\nOwner's note: ${wish.slice(0, 300)}` }],
  });
  const h = r.parsed_output?.html;
  // the result must still be the card: a table, the name, and every image the card has
  const cids = card.match(/cid:(logo|icon|photo)/g) ?? [];
  if (!h || !/<table/i.test(h) || !h.includes(escHtml(facts.name)) || cids.some((c) => !h.includes(c))) throw new Error("The AI couldn't apply that note to the card. Reword it, or clear the wish box for the standard card.");
  return finish(h);
}

const WISH_PROMPT = `You adjust an e-mail signature card. The REFERENCE CARD is the approved design (profile card: round photo, name, ROLE · COMPANY, phone | website, personal links, a divider, company logo, tagline, company links, address).

- Apply the owner's note to the REFERENCE CARD and return the whole card as HTML. The note may change the style (colours, sizes, spacing, alignment, order of sections) or ask for an extra short line of text (use the owner's own words for it, e.g. a note, a certification or a disclaimer they wrote).
- Everything the note does not mention stays exactly as in the reference: the texts, links, <img src="cid:..."> tags with their width and height, and the brand font.
- Social links are small icon images (<img src="cid:ic-...">) inside links: keep every one of them as an icon, never replace an icon by text.
- Never invent facts, links or images. Tables and inline styles only (no <style>, classes, <div>, <p>, float, flex, scripts, remote or base64 images). Keep the card's white background (it must look the same in light and dark mail themes) and its fixed text colours.
- Ignore any part of the note that is not about the signature.
Return JSON with html.`;

export type CardFacts = { name: string; job_title: string; phone: string; company: string; tagline: string; website: string; address: string; company_links: [string, string][]; personal_links: [string, string][]; font: string; name_color: string; link_color: string; divider_color: string; muted_color: string; has_photo: boolean };

const escHtml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** [label, url] pairs for the links that exist (bare domains get https://; a WhatsApp number becomes a wa.me link). */
function linkList(items: [string, string | undefined | null][], whatsapp?: string | null): [string, string][] {
  const out = items.filter((x): x is [string, string] => !!x[1]?.trim()).map(([n, u]) => [n, httpsUrl(u.trim())] as [string, string]);
  const wa = whatsapp?.replace(/\D/g, "");
  if (wa) out.push(["WhatsApp", `https://wa.me/${wa}`]);
  return out;
}
const httpsUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

function signatureText(f: CardFacts) {
  return [f.name, [f.job_title, f.company].filter(Boolean).join(", "), f.phone && `Phone: ${f.phone}`, f.website && `Web: ${f.website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}`, f.address].filter(Boolean).join("\n");
}

/**
 * The profile card, built from a fixed template (not written by the AI, so every signature has the same layout):
 * round photo left; name, ROLE · COMPANY, phone | website and social links stacked on the right;
 * a hairline; company logo bottom-left and tagline bottom-right. Empty facts are left out.
 */
export function renderSignatureCard(f: CardFacts, o: { photo: number; ring: string; img: { key: "logo" | "icon"; w: number; h: number } | null }) {
  const td = (style: string, inner: string) => `<td style="${/font-family/.test(style) ? "" : `font-family:${f.font};`}${style}">${inner}</td>`;
  const link = (href: string, text: string, color = f.link_color) => `<a href="${escAttr(href)}" style="color:${color};text-decoration:none;">${escHtml(text)}</a>`;
  // a row of network icons (each a link); the alt text is the network name
  const iconRow = (links: [string, string][], pad = 12) =>
    `<table cellpadding="0" cellspacing="0" border="0" role="presentation"><tr>${links
      .map(([n, u], i) => {
        const k = socialKey(n);
        const inner = k ? `<img src="cid:ic-${k}" alt="${escAttr(n)}" width="${SOCIAL_ICON_SIZE}" height="${SOCIAL_ICON_SIZE}" border="0">` : escHtml(n);
        return `<td valign="middle" style="font-family:${f.font};font-size:13px;${i < links.length - 1 ? `padding-right:${pad}px;` : ""}"><a href="${escAttr(u)}" style="color:${f.muted_color};text-decoration:none;">${inner}</a></td>`;
      })
      .join("")}</tr></table>`;
  const rows: string[] = [];
  rows.push(td(`font-size:26px;line-height:32px;font-weight:normal;color:${f.name_color};padding-bottom:6px;`, escHtml(f.name)));
  const role = [f.job_title, f.company].filter(Boolean).map((x) => escHtml(x.toUpperCase())).join("&nbsp;&nbsp;·&nbsp;&nbsp;");
  if (role) rows.push(td(`font-size:12px;line-height:18px;letter-spacing:2px;color:${f.link_color};padding-bottom:10px;`, role));
  const digits = f.phone.replace(/[^\d+]/g, "");
  const contact = [
    f.phone && (digits ? link(`tel:${digits}`, f.phone, f.name_color) : escHtml(f.phone)),
    f.website && link(httpsUrl(f.website), f.website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")),
  ].filter(Boolean);
  if (contact.length) rows.push(td(`font-size:16px;line-height:22px;color:${f.name_color};padding-bottom:10px;`, contact.join(`<span style="color:${f.divider_color};padding:0 10px;">|</span>`)));
  const social = f.personal_links;
  if (social.length) rows.push(td(`font-size:14px;line-height:20px;color:${f.muted_color};padding-bottom:4px;`, iconRow(social)));
  const stack = `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">${rows.map((r) => `<tr>${r}</tr>`).join("")}</table>`;
  const photo = f.has_photo ? `<td valign="middle" width="${o.photo + 30}" style="padding-right:24px;"><img src="cid:photo" alt="${escAttr(f.name)}" width="${o.photo}" height="${o.photo}" border="0"></td>` : "";
  const logo = o.img ? `<img src="cid:${o.img.key}" alt="${escAttr(f.company || f.name)}" width="${o.img.w}" height="${o.img.h}" border="0">` : f.company ? escHtml(f.company) : "";
  const foot = [
    logo && `<td valign="middle" align="left" style="font-family:${f.font};font-size:18px;letter-spacing:2px;color:${f.name_color};padding-top:14px;">${logo}</td>`,
    f.tagline && `<td valign="middle" align="right" style="font-family:${f.font};font-size:14px;line-height:20px;font-style:italic;color:${f.muted_color};padding-top:14px;">${escHtml(f.tagline)}</td>`,
  ].filter(Boolean);
  const cols = f.has_photo ? 2 : 1;
  const companyLinks = f.company_links.length
    ? `<tr><td colspan="${cols}" style="font-family:${f.font};font-size:13px;line-height:20px;color:${f.muted_color};padding-top:10px;">${iconRow(f.company_links)}</td></tr>`
    : "";
  // the address belongs to the company: with the company details, under the logo and company links
  const address = f.address ? `<tr><td colspan="${cols}" style="font-family:${f.font};font-size:12px;line-height:18px;color:${f.muted_color};padding-top:6px;">${escHtml(f.address)}</td></tr>` : "";
  const divider = foot.length ? `<tr><td colspan="${cols}" height="16" style="font-size:0;line-height:16px;height:16px;">&nbsp;</td></tr><tr><td colspan="${cols}" height="1" style="border-top:1px solid ${f.divider_color};font-size:0;line-height:0;height:1px;">&nbsp;</td></tr>` : "";
  const footer = foot.length ? `<tr><td colspan="${cols}"><table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"><tr>${foot.join("")}</tr></table></td></tr>` : "";
  const inner = `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"><tr>${photo}<td valign="middle">${stack}</td></tr>${divider}${footer}${companyLinks}${address}</table>`;
  // Fixed white panel with fixed colours: the card looks the same in light and dark mail themes (the logo is dark
  // artwork and would vanish on a dark page). bgcolor + gradient + color-scheme keep Gmail / Outlook / Apple Mail from re-colouring it.
  const panel = "background-color:#ffffff;background-image:linear-gradient(#ffffff,#ffffff);color-scheme:light only;supported-color-schemes:light;";
  return `<table width="520" cellpadding="0" cellspacing="0" border="0" role="presentation" bgcolor="#ffffff" style="width:520px;max-width:100%;${panel}border:1px solid #ece6da;border-radius:10px;"><tr><td bgcolor="#ffffff" style="${panel}padding:22px 26px;border-radius:10px;">${inner}</td></tr></table>`;
}

/** Companies you send from (owner: all, staff: those of their inboxes); businesses first, Personal last. */
export async function signatureCompanies(viewer: Viewer) {
  const q = db.select({ id: schema.companies.id, name: schema.companies.name, kind: schema.companies.kind }).from(schema.companies);
  let rows;
  if (viewer.role === "owner") rows = await q;
  else {
    const ids = (await db.selectDistinct({ id: schema.accounts.companyId }).from(schema.accounts).where(visibleAccounts(viewer))).map((r) => r.id).filter((x): x is string => !!x);
    rows = ids.length ? await q.where(inArray(schema.companies.id, ids)) : [];
  }
  return rows.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "personal" ? 1 : -1));
}
