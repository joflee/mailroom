import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SignJWT, jwtVerify } from "jose";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";

const COOKIE = "em_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 14; // 14 days

export type SessionUser = { id: string; email: string; role: "owner" | "staff"; name: string | null; totpEnabled: boolean; photo: string | null };

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (at least 32 chars)");
  return new TextEncoder().encode(s);
}

export async function createSession(userId: string) {
  const token = await new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE_SECONDS}s`)
    .sign(secret());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function destroySession() {
  (await cookies()).delete(COOKIE);
}

async function readUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub) return null;
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, payload.sub));
    if (!u) return null;
    // a password change ends every session started before it (whole seconds: the JWT iat has no milliseconds)
    if (u.passwordChangedAt && (payload.iat ?? 0) < Math.floor(u.passwordChangedAt.getTime() / 1000)) return null;
    // photo URL carries a version so a new photo shows at once (the file itself is cached)
    return { id: u.id, email: u.email, role: u.role, name: u.name, totpEnabled: u.totpEnabled, photo: u.photoPath ? `/api/me/photo?v=${u.photoUpdatedAt?.getTime() ?? 0}` : null };
  } catch {
    return null;
  }
}

/** One session lookup per request, however many layouts / pages ask. */
export const getUser = cache(readUser);

/** Use at the top of every page / action / route that needs a logged-in user. */
export async function requireUser(): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (!u.totpEnabled) redirect("/setup/totp");
  return u;
}

export async function requireOwner(): Promise<SessionUser> {
  const u = await requireUser();
  if (u.role !== "owner") redirect("/");
  return u;
}
