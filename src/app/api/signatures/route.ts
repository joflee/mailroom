import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import type { Viewer } from "@/lib/access";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit } from "@/lib/audit";
import { EMAIL_FONTS } from "@/lib/brand";
import { deleteSignature, generateSignature, saveSignature, signatureCompanies, signatureImages } from "@/lib/signatures";

async function allowed(viewer: Viewer, companyId: unknown) {
  return isUuid(companyId) && (await signatureCompanies(viewer)).some((c) => c.id === companyId);
}

const preview = async (userId: string, companyId: string, html: string) => (await signatureImages(userId, companyId, "preview")).apply(html).html;

/**
 * POST { companyId, action: "generate", wish? }  AI design (not saved), returns html, text, preview
 * POST { companyId, action: "preview", html }    preview of edited HTML
 * PUT  { companyId, html, text }                 save
 * DELETE ?companyId=                             remove
 */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { companyId?: string; action?: string; wish?: string; html?: string; name?: string; title?: string; phone?: string };
  if (!(await allowed(user, b.companyId))) return jsonError("Not found", 404);
  if (b.action === "signer") {
    // the company's authorised person: signs AI replies and the signature card (owner decides)
    if (user.role !== "owner") return jsonError("Only the owner can change who signs for a company.", 403);
    const clean = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, "").trim().slice(0, n) : "");
    const phone = clean(b.phone, 40);
    if (phone && !/^[+()\d\s-]{6,40}$/.test(phone)) return jsonError("Use digits, spaces and + only, e.g. +91 98765 43210.");
    const [c] = await db.select({ brand: schema.companies.brand }).from(schema.companies).where(eq(schema.companies.id, b.companyId!));
    const brand = { ...(c?.brand ?? {}), signerName: clean(b.name, 80) || undefined, signerTitle: clean(b.title, 80) || undefined, signerPhone: phone || undefined };
    await db.update(schema.companies).set({ brand }).where(eq(schema.companies.id, b.companyId!));
    await audit("company.signer_updated", { userId: user.id, target: b.companyId! });
    return NextResponse.json({ ok: true });
  }
  if (b.action === "details") {
    // the company facts the signature card shows (address, tagline, font, company links): owner only, merged into the branding
    if (user.role !== "owner") return jsonError("Only the owner can change company details.", 403);
    const d = ((b as { details?: Record<string, unknown> }).details ?? {}) as Record<string, unknown>;
    const clean = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, "").trim().slice(0, n) : undefined);
    const [c] = await db.select({ brand: schema.companies.brand }).from(schema.companies).where(eq(schema.companies.id, b.companyId!));
    const brand = { ...(c?.brand ?? {}) } as Record<string, unknown>;
    for (const [k, n] of [["tagline", 120], ["address", 300], ["whatsapp", 40], ["instagram", 200], ["facebook", 200], ["linkedin", 200], ["pinterest", 200], ["youtube", 200]] as const) {
      if (d[k] !== undefined) brand[k] = clean(d[k], n) || undefined;
    }
    if (d.font !== undefined) brand.font = EMAIL_FONTS.some(([f]) => f === d.font) ? d.font : undefined;
    await db.update(schema.companies).set({ brand }).where(eq(schema.companies.id, b.companyId!));
    await audit("company.brand_updated", { userId: user.id, target: b.companyId! });
    return NextResponse.json({ ok: true });
  }
  if (b.action === "generate") {
    try {
      const sig = await generateSignature(user.id, b.companyId!, String(b.wish ?? ""));
      return NextResponse.json({ ...sig, preview: await preview(user.id, b.companyId!, sig.html) });
    } catch (e) {
      return jsonError((e as Error).message || "Couldn't make the signature", 502);
    }
  }
  if (b.action === "preview") {
    const { cleanOutgoingHtml } = await import("@/lib/outgoingHtml");
    return NextResponse.json({ preview: await preview(user.id, b.companyId!, cleanOutgoingHtml(String(b.html ?? "").slice(0, 30_000))) });
  }
  return jsonError("Unknown action");
}

export async function PUT(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { companyId?: string; html?: string; text?: string };
  if (!(await allowed(user, b.companyId))) return jsonError("Not found", 404);
  const html = String(b.html ?? "");
  const text = String(b.text ?? "");
  if (!html.trim() || !text.trim()) return jsonError("Both the designed and the plain-text signature are needed.");
  const saved = await saveSignature(user.id, b.companyId!, { html, text });
  await audit("signature.saved", { userId: user.id, target: b.companyId });
  return NextResponse.json({ ok: true, ...saved, preview: await preview(user.id, b.companyId!, saved.html) });
}

export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const companyId = new URL(req.url).searchParams.get("companyId");
  if (!(await allowed(user, companyId))) return jsonError("Not found", 404);
  await deleteSignature(user.id, companyId!);
  return NextResponse.json({ ok: true });
}
