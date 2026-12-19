import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { readStored } from "@/lib/files";
import { SendError, attachmentBytes } from "@/lib/google/send";

/** The invoice's PDF / image: the mail attachment it came from, or the uploaded copy. ?inline=1 to view in the browser. */
export async function GET(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]/file">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const [inv] = await db
    .select({ attachmentId: schema.invoices.attachmentId, filePath: schema.invoices.filePath, fileName: schema.invoices.fileName, fileMime: schema.invoices.fileMime })
    .from(schema.invoices)
    .where(eq(schema.invoices.id, id));
  if (!inv) return jsonError("Not found", 404);

  let data: Buffer, name: string, mime: string;
  try {
    if (inv.attachmentId) {
      const r = await attachmentBytes(inv.attachmentId);
      [data, name, mime] = [r.data, r.row.a.filename, r.row.a.mime || "application/octet-stream"];
    } else if (inv.filePath) {
      [data, name, mime] = [await readStored(inv.filePath), inv.fileName || "invoice", inv.fileMime || "application/octet-stream"];
    } else return jsonError("This invoice has no file", 404);
  } catch (err) {
    if (err instanceof SendError) return jsonError(err.message, 404);
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return jsonError("The file is missing", 404);
    return jsonError("Could not fetch the file", 502);
  }

  // The stored mime comes from the sender's mail ("application/pdf,text/html" etc.): only an exact, known type may be
  // shown inline, and it is sent as that fixed value, never echoed.
  const base = mime.split(";")[0].trim().toLowerCase();
  const inlineType = INLINE_TYPES.has(base) ? base : null;
  const inline = new URL(req.url).searchParams.get("inline") === "1" && inlineType !== null;
  // Chromium's PDF viewer won't run in a CSP-sandboxed document, so an inline PDF goes without `sandbox`
  // (still no scripts / fetches / forms of its own, and only our pages may frame it)
  const pdfInline = inline && inlineType === "application/pdf";
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "content-type": inline ? inlineType! : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "content-security-policy": `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'${pdfInline ? "" : "; sandbox"}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
    },
  });
}

const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);
