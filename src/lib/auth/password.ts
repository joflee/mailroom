import "server-only";
import { hash, verify } from "@node-rs/argon2";
import { generateSecret, generateURI, verify as verifyTotp } from "otplib";
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/db";

export const hashPassword = (pw: string) => hash(pw);
export const verifyPassword = (hashStr: string, pw: string) => verify(hashStr, pw);

export function newTotpSecret() {
  return generateSecret();
}

export function totpUri(email: string, secret: string) {
  return generateURI({ issuer: "Mailroom", label: email, secret });
}

export async function checkTotp(secret: string, token: string) {
  const res = await verifyTotp({ secret, token: token.replace(/\s/g, ""), epochTolerance: 30 });
  return res.valid;
}

const WINDOW_MIN = 15;
const MAX_FAILS = 5;

/**
 * True when this IP has too many recent failed logins, for this email or overall. Not counted per email alone:
 * then anyone who knows the owner's address could keep the owner locked out from anywhere.
 * Guessing stays slow and useless without the 6-digit code anyway (argon2 + TOTP).
 */
export async function isRateLimited(email: string, ip: string | null) {
  const since = new Date(Date.now() - WINDOW_MIN * 60_000);
  const fails = (where: ReturnType<typeof and>) =>
    db.select({ n: sql<number>`count(*)::int` }).from(schema.loginAttempts).where(and(where, eq(schema.loginAttempts.success, false), gte(schema.loginAttempts.createdAt, since)));
  if (!ip) {
    // no client IP known (no proxy header): fall back to the email counter
    const [byEmail] = await fails(eq(schema.loginAttempts.email, email));
    return (byEmail?.n ?? 0) >= MAX_FAILS;
  }
  const [byPair] = await fails(and(eq(schema.loginAttempts.email, email), eq(schema.loginAttempts.ip, ip)));
  if ((byPair?.n ?? 0) >= MAX_FAILS) return true;
  const [byIp] = await fails(eq(schema.loginAttempts.ip, ip));
  return (byIp?.n ?? 0) >= MAX_FAILS * 3;
}

export async function recordLogin(email: string, ip: string | null, success: boolean) {
  await db.insert(schema.loginAttempts).values({ email, ip, success });
}
