import { NextResponse } from "next/server";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { rereadInvoiceWithAi } from "@/lib/billing/extract";
import { InvoiceError } from "@/lib/billing/invoices";

// the AI reads the invoice while the owner waits
export const maxDuration = 60;

/**
 * POST — "Read with AI" on an invoice read on this computer (source "rules"): the AI reads its mail / file again and
 * fills the fields that are still empty. Fields already filled (possibly by the owner) are never overwritten.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]/read-ai">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  try {
    const r = await rereadInvoiceWithAi(id);
    await audit("billing.invoice_ai_read", { userId: user.id, target: id, details: { filled: r.filled } });
    return NextResponse.json({ ok: true, filled: r.filled });
  } catch (err) {
    if (err instanceof InvoiceError) return jsonError(err.message, 422);
    console.error("[billing] read with AI", (err as Error).message);
    return jsonError("The AI couldn't read this invoice right now. Try again in a minute.", 502);
  }
}
