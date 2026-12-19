import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError, messageVisible } from "@/lib/api";
import { brandedHtml } from "@/lib/brand";
import { readStored } from "@/lib/files";
import { imageSize } from "@/lib/imageSize";
import { signatureText } from "@/lib/google/send";
import { cleanOutgoingHtml } from "@/lib/outgoingHtml";
import { getSignature, signatureCompanies, signatureImages } from "@/lib/signatures";
import { plainHtml } from "@/lib/tracking";

/**
 * HTML preview of the mail as it will be sent: ({ messageId, text, html?, branded?, withSignature? } or { companyId, ... }).
 * Mirrors the send path in lib/google/send.ts: the sender's own signature card (logo / photo inlined as data URLs),
 * else the company's plain signature, wrapped in the branding only when `branded` is not false.
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { messageId?: string; companyId?: string; text?: string; html?: string; branded?: boolean; withSignature?: boolean };
  let companyId = body.companyId;
  if (isUuid(body.messageId)) {
    if (!(await messageVisible(user, body.messageId))) return jsonError("Not found", 404);
    const [r] = await db
      .select({ companyId: schema.accounts.companyId })
      .from(schema.messages)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
      .where(eq(schema.messages.id, body.messageId));
    companyId = r?.companyId ?? undefined;
  }
  if (!isUuid(companyId)) return jsonError("This inbox has no company, so there is no branding or signature to use.", 400);
  // a company id sent directly must be one this user can write for (staff: companies of the inboxes they can see)
  if (!isUuid(body.messageId) && !(await signatureCompanies(user)).some((x) => x.id === companyId)) return jsonError("Not found", 404);
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, companyId));
  if (!c) return jsonError("Not found", 404);
  const text = String(body.text ?? "Hi Sarah,\n\nThanks for your message. Here is the information you asked for.\n\nRegards,\nYour Name");
  const bodyHtml = typeof body.html === "string" && body.html.trim() ? cleanOutgoingHtml(body.html.slice(0, 500_000)) : null;
  const withSig = body.withSignature !== false;

  // the sender's own signature card (preview: images as data URLs), else the company's plain signature
  const card = withSig ? await getSignature(user.id, companyId) : null;
  const cardHtml = card ? (await signatureImages(user.id, companyId, "preview")).apply(card.html).html : "";
  const signature = card ? card.text : withSig && c.signatureHtml ? signatureText(c.signatureHtml) : "";
  const sigBlock = cardHtml ? `<br><div style="margin-top:8px">${cardHtml}</div>` : "";

  let html: string;
  if (body.branded !== false) {
    const logoBuf = c.brand.logoPath ? await readStored(c.brand.logoPath) : null;
    const logo = logoBuf ? `data:${c.brand.logoMime ?? "image/png"};base64,${logoBuf.toString("base64")}` : null;
    html = brandedHtml({ brand: c.brand, companyName: c.name, text, bodyHtml, signature: cardHtml ? undefined : signature || undefined, signatureHtml: cardHtml || undefined, logoSrc: logo, logoSize: logoBuf ? imageSize(logoBuf) : null });
  } else if (bodyHtml) {
    const sigHtml = cardHtml ? sigBlock : signature && c.signatureHtml ? `<br><br>-- <br>${cleanOutgoingHtml(c.signatureHtml)}` : "";
    html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.55;color:#1c1c1a">${bodyHtml}${sigHtml}</div>`;
  } else if (cardHtml) {
    html = plainHtml(text).replace("</body>", `${sigBlock}</body>`);
  } else {
    html = plainHtml(signature ? `${text}\n\n-- \n${signature}` : text);
  }
  return NextResponse.json({ html });
}
