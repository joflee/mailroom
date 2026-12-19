import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { MAX_ATTACH_BYTES, saveFile } from "@/lib/files";
import { audit } from "@/lib/audit";

/** Upload a company quick file (catalog, rate list, company profile…). Owner only. */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const form = await req.formData();
  const file = form.get("file");
  const companyId = String(form.get("companyId") ?? "");
  const label = String(form.get("label") ?? "").trim();
  if (!isUuid(companyId)) return jsonError("Pick a company");
  if (!(file instanceof File) || file.size === 0) return jsonError("Choose a file");
  if (file.size > MAX_ATTACH_BYTES) return jsonError("Files over 25 MB can't be sent by Gmail", 413);
  const rel = await saveFile("quick", file.name, Buffer.from(await file.arrayBuffer()));
  const [q] = await db
    .insert(schema.quickFiles)
    .values({ companyId, label: label || file.name, path: rel, filename: file.name, mime: file.type || null, size: file.size })
    .returning();
  await audit("quick_file.added", { userId: user.id, target: companyId, details: { label: q.label, size: q.size } });
  return NextResponse.json({ ok: true, id: q.id });
}

export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return jsonError("Not found", 404);
  await db.delete(schema.quickFiles).where(eq(schema.quickFiles.id, id));
  await audit("quick_file.removed", { userId: user.id, target: id });
  return NextResponse.json({ ok: true });
}
