import "server-only";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getUser, type SessionUser } from "@/lib/auth/session";
import { visibleAccounts } from "@/lib/access";
import { appUrl } from "@/lib/google/oauth";

export const jsonError = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

/** Logged-in user for an API route, plus a same-origin check on writes (CSRF). */
export async function apiUser(req: Request): Promise<SessionUser | NextResponse> {
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== new URL(appUrl()).host && new URL(origin).host !== new URL(req.url).host) {
      return jsonError("Bad origin", 403);
    }
  }
  const user = await getUser();
  if (!user || !user.totpEnabled) return jsonError("Not logged in", 401);
  return user;
}

export async function messageVisible(user: SessionUser, messageId: string) {
  const [r] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.messages.accountId))
    .where(and(eq(schema.messages.id, messageId), visibleAccounts(user)));
  return !!r;
}

export const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
