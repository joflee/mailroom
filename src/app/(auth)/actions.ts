"use server";

import { createHash, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { createSession, getUser } from "@/lib/auth/session";
import { checkTotp, hashPassword, isRateLimited, newTotpSecret, recordLogin, verifyPassword } from "@/lib/auth/password";
import { decrypt, encrypt } from "@/lib/crypto";
import { audit } from "@/lib/audit";

export type FormState = { error?: string } | undefined;

async function clientIp() {
  const h = await headers();
  // X-Real-IP is set by the reverse proxy (deploy/nginx.example.conf) and can't be chosen by the client
  return h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",").pop()?.trim() || null;
}

export async function login(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const code = String(form.get("code") ?? "");
  const ip = await clientIp();

  if (await isRateLimited(email, ip)) return { error: "Too many failed attempts. Wait 15 minutes and try again." };

  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  const pwOk = u ? await verifyPassword(u.passwordHash, password) : false;
  const totpOk = u && pwOk ? (u.totpEnabled && u.totpSecret ? await checkTotp(decrypt(u.totpSecret), code) : true) : false;

  if (!u || !pwOk || !totpOk) {
    await recordLogin(email, ip, false);
    return { error: "Email, password or 6-digit code is wrong." };
  }
  await recordLogin(email, ip, true);
  await createSession(u.id);
  await audit("auth.login", { userId: u.id, details: { ip } });
  // only same-site paths (e.g. back to /oauth/authorize after an MCP connector login)
  redirect(u.totpEnabled ? safePath(String(form.get("next") ?? "")) : "/setup/totp");
}

/** A path on this site only: resolved the way the browser will, so tabs, backslashes etc. can't point elsewhere. */
function safePath(next: string) {
  if (!next.startsWith("/") || /[\u0000-\u0020\\]/.test(next)) return "/";
  try {
    const u = new URL(next, "http://app.invalid");
    return u.origin === "http://app.invalid" ? u.pathname + u.search : "/";
  } catch {
    return "/";
  }
}

const sameSecret = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** First run only: creates the owner (must match APP_ADMIN_EMAIL and SETUP_TOKEN, so nobody else can claim a new install). */
export async function setupOwner(_: FormState, form: FormData): Promise<FormState> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users);
  if (n > 0) return { error: "Setup is already done. Log in instead." };

  const admin = (process.env.APP_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const name = String(form.get("name") ?? "").trim() || null;
  const setupToken = process.env.SETUP_TOKEN ?? "";
  if (!admin) return { error: "APP_ADMIN_EMAIL is not set in .env" };
  if (setupToken.length < 16) return { error: "Set SETUP_TOKEN in .env (openssl rand -hex 16) and restart, then enter it here." };
  // one answer for a wrong e-mail or token, so the form can't be used to find out the admin address
  if (email !== admin || !sameSecret(String(form.get("token") ?? "").trim(), setupToken)) return { error: "The e-mail or setup token does not match the server settings." };
  if (password.length < 12) return { error: "Use at least 12 characters for the password." };

  const [u] = await db
    .insert(schema.users)
    .values({ email, name, role: "owner", passwordHash: await hashPassword(password), totpSecret: encrypt(newTotpSecret()) })
    .returning();
  await audit("auth.owner_created", { userId: u.id });
  await createSession(u.id);
  redirect("/setup/totp");
}

export async function confirmTotp(_: FormState, form: FormData): Promise<FormState> {
  const user = await getUser();
  if (!user) redirect("/login");
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
  if (!u?.totpSecret) return { error: "No authenticator secret found." };
  if (!(await checkTotp(decrypt(u.totpSecret), String(form.get("code") ?? "")))) {
    return { error: "That code did not match. Check the time on your phone and try again." };
  }
  await db.update(schema.users).set({ totpEnabled: true }).where(eq(schema.users.id, u.id));
  await audit("auth.totp_enabled", { userId: u.id });
  redirect("/");
}
