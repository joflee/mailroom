import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, isUuid, jsonError } from "@/lib/api";
import { LABEL_COLORS } from "@/components/labelColors";
import { audit } from "@/lib/audit";

export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ labels: await db.select().from(schema.labels).orderBy(schema.labels.name) });
}

export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const body = (await req.json().catch(() => ({}))) as { name?: string; color?: string };
  const name = String(body.name ?? "").trim().slice(0, 40);
  if (!name) return jsonError("Type a label name");
  const color = LABEL_COLORS.some((c) => c.key === body.color) ? body.color! : "blue";
  const [l] = await db.insert(schema.labels).values({ name, color }).returning();
  await audit("label.created", { userId: user.id, target: l.id, details: { name } });
  return NextResponse.json({ label: l });
}

export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  if (user.role !== "owner") return jsonError("Only the owner can delete labels", 403);
  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return jsonError("Not found", 404);
  await db.delete(schema.labels).where(eq(schema.labels.id, id));
  await audit("label.deleted", { userId: user.id, target: id });
  return NextResponse.json({ ok: true });
}
