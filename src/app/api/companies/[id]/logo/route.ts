import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { readStored, saveFile } from "@/lib/files";
import { audit } from "@/lib/audit";
import { signatureCompanies } from "@/lib/signatures";

const OK_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

async function company(id: string) {
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, id));
  return c;
}

/** Logo for previews inside the app (e-mails embed it as an inline image instead). */
export async function GET(req: Request, ctx: RouteContext<"/api/companies/[id]/logo">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  const allowed = isUuid(id) && (user.role === "owner" || (await signatureCompanies(user)).some((x) => x.id === id));
  const c = allowed ? await company(id) : null;
  const icon = new URL(req.url).searchParams.get("kind") === "icon";
  const path = icon ? c?.brand.iconPath : c?.brand.logoPath;
  if (!c || !path) return jsonError("No logo", 404);
  const data = await readStored(path);
  return new NextResponse(new Uint8Array(data), { headers: { "content-type": (icon ? c.brand.iconMime : c.brand.logoMime) ?? "image/png", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
}

export async function POST(req: Request, ctx: RouteContext<"/api/companies/[id]/logo">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  const c = isUuid(id) ? await company(id) : null;
  if (!c) return jsonError("Not found", 404);
  const file = (await req.formData()).get("file");
  if (!(file instanceof File) || file.size === 0) return jsonError("Choose an image");
  if (!OK_TYPES.includes(file.type)) return jsonError("Use a PNG, JPG, GIF or WebP logo (SVG doesn't show in Gmail).");
  if (file.size > 1024 * 1024) return jsonError("Keep the logo under 1 MB (a 600px wide PNG is plenty).", 413);
  const icon = new URL(req.url).searchParams.get("kind") === "icon";
  const rel = await saveFile("quick", `${icon ? "icon" : "logo"}-${file.name}`, Buffer.from(await file.arrayBuffer()));
  const next = icon ? { ...c.brand, iconPath: rel, iconMime: file.type } : { ...c.brand, logoPath: rel, logoMime: file.type };
  await db.update(schema.companies).set({ brand: next }).where(eq(schema.companies.id, id));
  await audit("company.logo_updated", { userId: user.id, target: id });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/companies/[id]/logo">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  const c = isUuid(id) ? await company(id) : null;
  if (!c) return jsonError("Not found", 404);
  const icon = new URL(req.url).searchParams.get("kind") === "icon";
  const rest = { ...c.brand };
  if (icon) {
    delete rest.iconPath;
    delete rest.iconMime;
  } else {
    delete rest.logoPath;
    delete rest.logoMime;
  }
  await db.update(schema.companies).set({ brand: rest }).where(eq(schema.companies.id, id));
  return NextResponse.json({ ok: true });
}
