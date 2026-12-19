// mail the app sends carries the company logo (or, in a signature, the square icon) as an inline image
// "cid:logo-<uuid>@mail" / "cid:icon-<uuid>@mail" (a MIME part in the sent mail). The copy kept in the app has the same
// HTML but not the image part, so the viewer showed a broken picture. Every such cid starts with "logo-" or "icon-",
// so at display time they are swapped for the company's own image.
import { readStored } from "@/lib/files";
import { socialIconPng, SOCIAL_NAMES, type SocialKey } from "@/lib/socialIcons";

type B = { logoPath?: string; logoMime?: string; iconPath?: string; iconMime?: string } | null | undefined;

async function dataUrl(path: string | undefined, mime: string | undefined) {
  if (!path) return null;
  try {
    return `data:${mime ?? "image/png"};base64,${(await readStored(path)).toString("base64")}`;
  } catch {
    return null; // file gone: leave the reference as is
  }
}

export async function inlineOwnLogo(html: string, brand: B) {
  if (!brand || !/cid:(logo|icon|ic)-/i.test(html)) return html;
  let h = html;
  // social network icons: regenerated (they are fixed artwork, not stored files)
  for (const m of new Set([...h.matchAll(/cid:ic-([a-z]+)-[^"'\s)>]*/gi)].map((x) => x[1].toLowerCase()))) {
    const png = SOCIAL_NAMES[m as SocialKey] ? await socialIconPng(m as SocialKey) : null;
    if (png) h = h.replace(new RegExp(`cid:ic-${m}-[^"'\\s)>]*`, "gi"), `data:image/png;base64,${png.toString("base64")}`);
  }
  if (/cid:logo-/i.test(h)) {
    const url = await dataUrl(brand.logoPath, brand.logoMime);
    if (url) h = h.replace(/cid:logo-[^"'\s)>]*/gi, url);
  }
  if (/cid:icon-/i.test(h)) {
    const url = await dataUrl(brand.iconPath, brand.iconMime);
    if (url) h = h.replace(/cid:icon-[^"'\s)>]*/gi, url);
  }
  return h;
}
