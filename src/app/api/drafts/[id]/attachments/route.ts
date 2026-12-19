import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { draftBelongsToViewer } from "@/lib/google/send";
import { visibleAccounts } from "@/lib/access";
import { MAX_ATTACH_BYTES, saveFile } from "@/lib/files";

async function list(draftId: string) {
  return db
    .select({ id: schema.draftAttachments.id, filename: schema.draftAttachments.filename, size: schema.draftAttachments.size, source: schema.draftAttachments.source })
    .from(schema.draftAttachments)
    .where(eq(schema.draftAttachments.draftId, draftId))
    .orderBy(schema.draftAttachments.createdAt);
}

async function totalSize(draftId: string) {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${schema.draftAttachments.size}),0)::int` })
    .from(schema.draftAttachments)
    .where(eq(schema.draftAttachments.draftId, draftId));
  return r?.n ?? 0;
}

/** Add a file: multipart "file" (from device), or JSON { quickFileId } / { attachmentId } (forward from the thread). */
export async function POST(req: Request, ctx: RouteContext<"/api/drafts/[id]/attachments">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await draftBelongsToViewer(id, user))) return jsonError("Draft not found", 404);
  const used = await totalSize(id);
  const tooBig = (size: number) => used + size > MAX_ATTACH_BYTES;
  const tooBigMsg = "Over 25 MB in total. Gmail can't send that — remove something (Drive links come later).";

  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return jsonError("No file");
    if (tooBig(file.size)) return jsonError(tooBigMsg, 413);
    const rel = await saveFile("uploads", file.name, Buffer.from(await file.arrayBuffer()));
    await db.insert(schema.draftAttachments).values({ draftId: id, source: "upload", filename: file.name, mime: file.type || null, size: file.size, path: rel });
    return NextResponse.json({ attachments: await list(id) });
  }

  const body = (await req.json().catch(() => ({}))) as { quickFileId?: string; attachmentId?: string };
  if (isUuid(body.quickFileId)) {
    const [q] = await db.select().from(schema.quickFiles).where(eq(schema.quickFiles.id, body.quickFileId));
    if (!q) return jsonError("Quick file not found", 404);
    if (user.role !== "owner") {
      // staff: only files of the draft's own company, never the personal profile's
      const [ok] = await db
        .select({ id: schema.companies.id })
        .from(schema.drafts)
        .leftJoin(schema.messages, eq(schema.messages.id, schema.drafts.messageId))
        .innerJoin(schema.accounts, sql`${schema.accounts.id} = coalesce(${schema.drafts.accountId}, ${schema.messages.accountId})`)
        .innerJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
        .where(and(eq(schema.drafts.id, id), eq(schema.companies.id, q.companyId ?? ""), eq(schema.companies.kind, "business")));
      if (!ok) return jsonError("Quick file not found", 404);
    }
    if (tooBig(q.size)) return jsonError(tooBigMsg, 413);
    await db.insert(schema.draftAttachments).values({ draftId: id, source: "quick_file", filename: q.filename || q.label, mime: q.mime, size: q.size, path: q.path });
    return NextResponse.json({ attachments: await list(id) });
  }
  if (isUuid(body.attachmentId)) {
    // only attachments of mail this person may see (staff never reach personal inboxes)
    const [row] = await db
      .select({ a: schema.attachments })
      .from(schema.attachments)
      .innerJoin(schema.messages, eq(schema.messages.id, schema.attachments.messageId))
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
      .where(and(eq(schema.attachments.id, body.attachmentId), visibleAccounts(user)));
    const a = row?.a;
    if (!a) return jsonError("Attachment not found", 404);
    if (tooBig(a.size ?? 0)) return jsonError(tooBigMsg, 413);
    await db.insert(schema.draftAttachments).values({ draftId: id, source: "forward", filename: a.filename, mime: a.mime, size: a.size ?? 0, attachmentId: a.id });
    return NextResponse.json({ attachments: await list(id) });
  }
  return jsonError("Nothing to attach");
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/drafts/[id]/attachments">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const { id } = await ctx.params;
  const aid = new URL(req.url).searchParams.get("aid");
  if (!isUuid(id) || !isUuid(aid) || !(await draftBelongsToViewer(id, user))) return jsonError("Not found", 404);
  await db.delete(schema.draftAttachments).where(and(eq(schema.draftAttachments.id, aid), eq(schema.draftAttachments.draftId, id)));
  return NextResponse.json({ attachments: await list(id) });
}
