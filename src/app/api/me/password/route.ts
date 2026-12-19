import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { apiUser, jsonError } from "@/lib/api";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { audit } from "@/lib/audit";
import { createSession } from "@/lib/auth/session";

/** POST { current, next }: change your password (needs the current one). */
export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof NextResponse) return user;
  const b = (await req.json().catch(() => ({}))) as { current?: unknown; next?: unknown };
  const current = typeof b.current === "string" ? b.current : "";
  const next = typeof b.next === "string" ? b.next : "";
  if (next.length < 12) return jsonError("Use at least 12 characters for the new password.");
  if (next.length > 200) return jsonError("That password is too long.");
  if (next === current) return jsonError("The new password must be different.");
  const [u] = await db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, user.id));
  if (!u || !(await verifyPassword(u.hash, current).catch(() => false))) {
    await audit("profile.password_failed", { userId: user.id, target: user.id });
    return jsonError("The current password is wrong.", 403);
  }
  await db.update(schema.users).set({ passwordHash: await hashPassword(next), passwordChangedAt: new Date() }).where(eq(schema.users.id, user.id));
  await audit("profile.password_changed", { userId: user.id, target: user.id });
  // other devices (and any stolen session cookie) are logged out; this one gets a fresh session
  await createSession(user.id);
  return NextResponse.json({ ok: true });
}
