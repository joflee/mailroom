import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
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

/** Bearer token → user + scope. Updates last-used (at most once a minute). */
export async function verifyMcpToken(raw: string | null) {
  if (!raw?.startsWith("em_")) return null;
  const [row] = await db
    .select({ t: schema.mcpTokens, u: schema.users })
    .from(schema.mcpTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.mcpTokens.userId))
    .where(and(eq(schema.mcpTokens.tokenHash, hash(raw)), isNull(schema.mcpTokens.revokedAt)));
  if (!row) return null;
  if (!row.t.lastUsedAt || Date.now() - row.t.lastUsedAt.getTime() > 60_000) {
    await db.update(schema.mcpTokens).set({ lastUsedAt: new Date() }).where(eq(schema.mcpTokens.id, row.t.id));
  }
  // a token can never do more than its owner may do today (send and manage are owner-only)
  const scope = (ownerOnlyScope(row.t.scope) && row.u.role !== "owner" ? "draft" : row.t.scope) as McpScope;
  return { user: { id: row.u.id, role: row.u.role, email: row.u.email }, scope, tokenId: row.t.id, agent: row.t.agent };
}
