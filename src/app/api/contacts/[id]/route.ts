import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { enrichContacts } from "@/lib/contacts";

const clip = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : undefined);

/** PATCH: owner edits a contact (name, phone, place, type, notes, hide). POST: refresh its AI note now. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/contacts/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Only the owner can edit contacts", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const set: Partial<typeof schema.contacts.$inferInsert> = {};
  if (b.notes !== undefined) set.notes = clip(b.notes, 5000) ?? "";
  if (b.hidden !== undefined) set.hidden = !!b.hidden;
  for (const k of ["name", "phone", "location"] as const) {
    if (b[k] !== undefined) {
      set[k] = clip(b[k], 160) || null;
      set.edited = true;
    }
  }
  if (b.kind !== undefined) {
    if (!["customer", "vendor", "personal", "other"].includes(String(b.kind))) return jsonError("Unknown type");
    set.kind = b.kind as "customer";
    set.edited = true;
  }
  if (!Object.keys(set).length) return jsonError("Nothing to change");
  const [row] = await db.update(schema.contacts).set(set).where(eq(schema.contacts.id, id)).returning({ id: schema.contacts.id });
  if (!row) return jsonError("Not found", 404);
  await audit("contact.updated", { userId: user.id, target: id, details: Object.keys(set) });
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request, ctx: RouteContext<"/api/contacts/[id]">) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Only the owner can do this", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return jsonError("Not found", 404);
  const n = await enrichContacts({ ids: [id] });
  const [c] = await db.select({ aiNote: schema.contacts.aiNote, name: schema.contacts.name, phone: schema.contacts.phone, location: schema.contacts.location }).from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!c) return jsonError("Not found", 404);
  return NextResponse.json({ ok: n > 0, ...c });
}
