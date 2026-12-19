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

/** True when this email or IP has too many recent failed logins. */
export async function isRateLimited(email: string, ip: string | null) {
  const since = new Date(Date.now() - WINDOW_MIN * 60_000);
  const [byEmail] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.loginAttempts)
    .where(
      and(eq(schema.loginAttempts.email, email), eq(schema.loginAttempts.success, false), gte(schema.loginAttempts.createdAt, since)),
    );
  if ((byEmail?.n ?? 0) >= MAX_FAILS) return true;
  if (ip) {
    const [byIp] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.loginAttempts)
      .where(and(eq(schema.loginAttempts.ip, ip), eq(schema.loginAttempts.success, false), gte(schema.loginAttempts.createdAt, since)));
    if ((byIp?.n ?? 0) >= MAX_FAILS * 3) return true;
  }
  return false;
}

export async function recordLogin(email: string, ip: string | null, success: boolean) {
  await db.insert(schema.loginAttempts).values({ email, ip, success });
}
