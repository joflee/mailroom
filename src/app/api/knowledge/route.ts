import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { saveFile } from "@/lib/files";
import { ExtractError, MAX_KNOWLEDGE_FILE_BYTES, extractText } from "@/lib/extract";
import { audit } from "@/lib/audit";

export const maxDuration = 60;

/** Upload a knowledge document for a company. The text is extracted once and given to the AI with every draft. */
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
  if (file.size > MAX_KNOWLEDGE_FILE_BYTES) return jsonError("Keep knowledge files under 10 MB", 413);

  const data = Buffer.from(await file.arrayBuffer());
  let content: string;
  try {
    content = await extractText(file.name, file.type, data);
  } catch (err) {
    return jsonError(err instanceof ExtractError ? err.message : "Could not read this file", 422);
  }
  const rel = await saveFile("quick", file.name, data);
  const [k] = await db
    .insert(schema.knowledgeFiles)
    .values({ companyId, label: label || file.name.replace(/\.[^.]+$/, ""), filename: file.name, mime: file.type || null, size: file.size, path: rel, content })
    .returning({ id: schema.knowledgeFiles.id, label: schema.knowledgeFiles.label });
  await audit("knowledge.added", { userId: user.id, target: companyId, details: { label: k.label, chars: content.length } });
  return NextResponse.json({ ok: true, id: k.id, chars: content.length });
}

export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return jsonError("Not found", 404);
  await db.delete(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.id, id));
  await audit("knowledge.removed", { userId: user.id, target: id });
  return NextResponse.json({ ok: true });
}
