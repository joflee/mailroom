import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, jsonError } from "@/lib/api";
import { readStored, saveFile } from "@/lib/files";
import { audit } from "@/lib/audit";

const OK = ["image/jpeg", "image/png", "image/webp"];

/** Your profile photo (the browser crops it to a 256px square JPEG before upload). */
export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const [u] = await db.select({ p: schema.users.photoPath }).from(schema.users).where(eq(schema.users.id, user.id));
  if (!u?.p) return jsonError("No photo", 404);
  const data = await readStored(u.p);
  const type = u.p.endsWith(".png") ? "image/png" : u.p.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return new NextResponse(new Uint8Array(data), { headers: { "content-type": type, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
}

export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const file = (await req.formData().catch(() => null))?.get("file");
  if (!(file instanceof File) || file.size === 0) return jsonError("Choose a photo");
  if (!OK.includes(file.type)) return jsonError("Use a JPG, PNG or WebP photo.");
  if (file.size > 2 * 1024 * 1024) return jsonError("That photo is too big (2 MB max).", 413);
  const buf = Buffer.from(await file.arrayBuffer());
  // check the bytes really are an image of that kind (not just the name)
  const jpg = buf[0] === 0xff && buf[1] === 0xd8;
  const png = buf.subarray(0, 4).toString("hex") === "89504e47";
  const webp = buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP";
  if (!jpg && !png && !webp) return jsonError("That file isn't a photo.");
  const rel = await saveFile("uploads", `avatar-${user.id}.${png ? "png" : webp ? "webp" : "jpg"}`, buf);
  await db.update(schema.users).set({ photoPath: rel, photoUpdatedAt: new Date() }).where(eq(schema.users.id, user.id));
  await audit("profile.photo_updated", { userId: user.id, target: user.id });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  await db.update(schema.users).set({ photoPath: null, photoUpdatedAt: new Date() }).where(eq(schema.users.id, user.id));
  return NextResponse.json({ ok: true });
}
