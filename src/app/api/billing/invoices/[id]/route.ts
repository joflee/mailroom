import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { deleteInvoice, getInvoice, InvoiceError, InvoiceInputSchema, updateInvoice, zodMessage } from "@/lib/billing/invoices";

const PatchSchema = InvoiceInputSchema.partial();

async function owner(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Owner only", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  return { user, id };
}

/** The invoice, its company and every payment linked to it (confirmed, suggested, rejected). */
export async function GET(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]">) {
  const a = await owner(req, ctx);
  if (a instanceof NextResponse) return a;
  const inv = await getInvoice(a.id);
  if (!inv) return jsonError("Not found", 404);
  return NextResponse.json(inv);
}

/** PATCH { ...fields, status?: "open" (confirm / restore) | "void" } */
export async function PATCH(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]">) {
  const a = await owner(req, ctx);
  if (a instanceof NextResponse) return a;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const { status, ...rest } = body;
  if (status !== undefined && status !== "open" && status !== "void") return jsonError("Status can only be set to open or void");
  const parsed = PatchSchema.safeParse(rest);
  if (!parsed.success) return jsonError(zodMessage(parsed.error));
  if (!Object.keys(parsed.data).length && status === undefined) return jsonError("Nothing to change");
  if (parsed.data.companyId) {
    const [c] = await db.select({ id: schema.companies.id }).from(schema.companies).where(and(eq(schema.companies.id, parsed.data.companyId), eq(schema.companies.kind, "business")));
    if (!c) return jsonError("Pick a company");
  }
  try {
    await updateInvoice(a.id, { ...parsed.data, ...(status ? { status } : {}) });
  } catch (err) {
    if (err instanceof InvoiceError) return jsonError(err.message, err.message === "Invoice not found" ? 404 : 400);
    throw err;
  }
  if (status === "void") await audit("billing.invoice_voided", { userId: a.user.id, target: a.id });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/billing/invoices/[id]">) {
  const a = await owner(req, ctx);
  if (a instanceof NextResponse) return a;
  const inv = await getInvoice(a.id);
  if (!inv) return jsonError("Not found", 404);
  await deleteInvoice(a.id);
  await audit("billing.invoice_deleted", {
    userId: a.user.id,
    target: a.id,
    details: { number: inv.invoice.invoiceNumber, counterparty: inv.invoice.counterpartyName, total: inv.invoice.total, currency: inv.invoice.currency },
  });
  return NextResponse.json({ ok: true });
}
