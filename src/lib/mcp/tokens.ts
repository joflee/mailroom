import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";

/** read < draft < send < manage. send and manage are owner-only; manage = also run the whole app (settings, billing, clean-up…). */
export type McpScope = "read" | "draft" | "send" | "manage";
export const MCP_SCOPES: McpScope[] = ["read", "draft", "send", "manage"];
export const ownerOnlyScope = (s: string) => s === "send" || s === "manage";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

export async function createMcpToken(opts: { userId: string; name: string; agent: string; scope: McpScope }) {
  const raw = `em_${randomBytes(30).toString("base64url")}`;
  await db.insert(schema.mcpTokens).values({ ...opts, tokenHash: hash(raw), prefix: raw.slice(0, 10) });
  return raw;
}

export const ACCESS_TTL_S = 60 * 60; // OAuth access token: 1 hour
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000; // refresh token: 30 days, renewed on every refresh
const REUSE_GRACE_MS = 60_000; // a just-rotated refresh token sent again this soon is a retry, not theft

/** OAuth: a new access + refresh token pair on its own row (one row per connection, shown on the Agents page). */
export async function createOAuthToken(opts: { userId: string; name: string; agent: string; scope: McpScope; clientHash: string }) {
  const access = `em_${randomBytes(30).toString("base64url")}`;
  const refresh = `emr_${randomBytes(30).toString("base64url")}`;
  await db.insert(schema.mcpTokens).values({
    ...opts,
    tokenHash: hash(access),
    prefix: access.slice(0, 10),
    expiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000),
    refreshHash: hash(refresh),
    refreshExpiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });
  return { access, refresh, scope: opts.scope };
}

export type RefreshResult = { ok: true; access: string; refresh: string; scope: McpScope } | { ok: false; reason: "invalid" | "retry" | "reused" };

/**
 * Refresh-token rotation on the same row. The old refresh token stops working at once. If an old one comes back
 * later than a short retry window, someone else holds a copy: the whole connection is revoked.
 */
export async function rotateRefreshToken(rawRefresh: string, clientHash: string): Promise<RefreshResult> {
  if (!rawRefresh.startsWith("emr_")) return { ok: false, reason: "invalid" };
  const h = hash(rawRefresh);
  const access = `em_${randomBytes(30).toString("base64url")}`;
  const refresh = `emr_${randomBytes(30).toString("base64url")}`;
  const now = new Date();
  const [row] = await db
    .update(schema.mcpTokens)
    .set({
      tokenHash: hash(access),
      prefix: access.slice(0, 10),
      expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000),
      prevRefreshHash: h,
      refreshHash: hash(refresh),
      refreshRotatedAt: now,
      refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
    })
    .where(
      and(
        eq(schema.mcpTokens.refreshHash, h),
        eq(schema.mcpTokens.clientHash, clientHash),
        isNull(schema.mcpTokens.revokedAt),
        gt(schema.mcpTokens.refreshExpiresAt, now),
      ),
    )
    .returning({ scope: schema.mcpTokens.scope });
  if (row) return { ok: true, access, refresh, scope: row.scope as McpScope };

  // not current: was it the previous one?
  const [old] = await db
    .select({ id: schema.mcpTokens.id, rotatedAt: schema.mcpTokens.refreshRotatedAt, revokedAt: schema.mcpTokens.revokedAt })
    .from(schema.mcpTokens)
    .where(eq(schema.mcpTokens.prevRefreshHash, h));
  if (!old || old.revokedAt) return { ok: false, reason: "invalid" };
  if (old.rotatedAt && now.getTime() - old.rotatedAt.getTime() < REUSE_GRACE_MS) return { ok: false, reason: "retry" };
  await db.update(schema.mcpTokens).set({ revokedAt: now }).where(eq(schema.mcpTokens.id, old.id));
  return { ok: false, reason: "reused" };
}

/** MCP_OAUTH_ONLY=true: only tokens issued through OAuth (short-lived, refreshable) are accepted. */
const oauthOnly = () => /^(1|true|yes)$/i.test(process.env.MCP_OAUTH_ONLY ?? "");

/** Bearer token → user + scope. Updates last-used (at most once a minute). */
export async function verifyMcpToken(raw: string | null) {
  if (!raw?.startsWith("em_")) return null;
  const [row] = await db
    .select({ t: schema.mcpTokens, u: schema.users })
    .from(schema.mcpTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.mcpTokens.userId))
    .where(
      and(
        eq(schema.mcpTokens.tokenHash, hash(raw)),
        isNull(schema.mcpTokens.revokedAt),
        // expired OAuth access tokens are refused (the client refreshes); null = a manual or older token
        or(isNull(schema.mcpTokens.expiresAt), gt(schema.mcpTokens.expiresAt, sql`now()`)),
        oauthOnly() ? isNotNull(schema.mcpTokens.refreshHash) : undefined,
      ),
    );
  if (!row) return null;
  if (!row.t.lastUsedAt || Date.now() - row.t.lastUsedAt.getTime() > 60_000) {
    await db.update(schema.mcpTokens).set({ lastUsedAt: new Date() }).where(eq(schema.mcpTokens.id, row.t.id));
  }
  // a token can never do more than its owner may do today (send and manage are owner-only)
  const scope = (ownerOnlyScope(row.t.scope) && row.u.role !== "owner" ? "draft" : row.t.scope) as McpScope;
  return { user: { id: row.u.id, role: row.u.role, email: row.u.email }, scope, tokenId: row.t.id, agent: row.t.agent };
}
