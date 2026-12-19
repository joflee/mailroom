import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { lt } from "drizzle-orm";
import { db, schema } from "@/db";
import { SignJWT, jwtVerify } from "jose";
import type { McpScope } from "./tokens";

/**
 * Minimal, stateless OAuth 2.1 for the MCP endpoint (what Claude / ChatGPT / Cursor connectors expect):
 * dynamic client registration + authorization code with PKCE (S256 only). Client ids and codes are signed JWTs;
 * a code can be exchanged once (oauth_used_codes). The access token is an em_ token that expires after an hour,
 * with a refresh token that rotates on every use (lib/mcp/tokens.ts). Listed / revocable on the Agents page.
 */

export const baseUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

function key() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (at least 32 chars)");
  return new TextEncoder().encode(s);
}

export const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
};

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors } });

export const oauthError = (error: string, description: string, status = 400) =>
  jsonResponse({ error, error_description: description }, status);

export type OAuthClient = { name: string; redirectUris: string[] };

export async function registerClient(client: OAuthClient) {
  return new SignJWT({ typ: "mcp_client", name: client.name, ru: client.redirectUris })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .sign(key());
}

export async function readClient(clientId: string | null): Promise<OAuthClient | null> {
  if (!clientId) return null;
  try {
    const { payload } = await jwtVerify(clientId, key());
    if (payload.typ !== "mcp_client" || !Array.isArray(payload.ru)) return null;
    return { name: String(payload.name ?? "AI agent"), redirectUris: payload.ru as string[] };
  } catch {
    return null;
  }
}

type CodeClaims = { userId: string; scope: McpScope; agent: string; clientId: string; redirectUri: string; challenge: string };

export async function issueCode(c: CodeClaims) {
  return new SignJWT({ typ: "mcp_code", ...c })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key());
}

/** Verifies the code and marks it used: a second exchange of the same code fails. */
export async function consumeCode(code: string): Promise<CodeClaims | null> {
  let payload;
  try {
    ({ payload } = await jwtVerify(code, key()));
  } catch {
    return null;
  }
  if (payload.typ !== "mcp_code" || !payload.jti || !payload.exp) return null;
  await db.delete(schema.oauthUsedCodes).where(lt(schema.oauthUsedCodes.expiresAt, new Date()));
  const used = await db
    .insert(schema.oauthUsedCodes)
    .values({ jti: payload.jti, expiresAt: new Date(payload.exp * 1000) })
    .onConflictDoNothing()
    .returning();
  if (!used.length) return null;
  return payload as unknown as CodeClaims;
}

export const clientHash = (clientId: string) => createHash("sha256").update(clientId).digest("hex");

export const pkceMatches = (verifier: string, challenge: string) =>
  createHash("sha256").update(verifier).digest("base64url") === challenge;

/** Hosts of well-known AI apps, shown as such on the consent page (any other host gets a warning). */
const KNOWN_HOSTS = ["claude.ai", "claude.com", "chatgpt.com", "openai.com", "cursor.com", "cursor.sh", "localhost", "127.0.0.1", "[::1]"];
export const redirectHost = (uri: string) => new URL(uri).hostname;
export const knownHost = (host: string) => KNOWN_HOSTS.some((k) => host === k || host.endsWith(`.${k}`));

/**
 * MCP_OAUTH_REDIRECT_HOSTS (comma-separated, optional): when set, only apps that return to these hosts (or a
 * subdomain) can connect, e.g. "claude.ai,claude.com,localhost". Empty = any https host, after your consent.
 */
export function redirectAllowed(uri: string) {
  const list = (process.env.MCP_OAUTH_REDIRECT_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return true;
  const host = redirectHost(uri).toLowerCase();
  return list.some((k) => host === k || host.endsWith(`.${k}`));
}
