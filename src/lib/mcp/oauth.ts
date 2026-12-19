import "server-only";
import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { McpScope } from "./tokens";

/**
 * Minimal, stateless OAuth 2.1 for the MCP endpoint (what Claude / ChatGPT / Cursor connectors expect):
 * dynamic client registration + authorization code with PKCE. Client ids and codes are signed JWTs,
 * so no extra tables. The access token handed out is a normal em_ token (listed / revocable on Agents).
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
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key());
}

export async function readCode(code: string): Promise<CodeClaims | null> {
  try {
    const { payload } = await jwtVerify(code, key());
    if (payload.typ !== "mcp_code") return null;
    return payload as unknown as CodeClaims;
  } catch {
    return null;
  }
}

export const pkceMatches = (verifier: string, challenge: string) =>
  createHash("sha256").update(verifier).digest("base64url") === challenge;
