import { ACCESS_TTL_S, createOAuthToken, rotateRefreshToken } from "@/lib/mcp/tokens";
import { clientHash, consumeCode, cors, jsonResponse, oauthError, pkceMatches, readClient } from "@/lib/mcp/oauth";
import { audit } from "@/lib/audit";

/**
 * OAuth token endpoint (public clients, PKCE).
 * - authorization_code: a code (single use, 5 min) + code_verifier + client_id → access token (1 h) + refresh token
 * - refresh_token: refresh token + client_id → a new pair; the old refresh token stops working, and reusing it later
 *   revokes the connection
 */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const get = (k: string) => {
    const v = form?.get(k);
    return typeof v === "string" ? v : "";
  };
  const clientId = get("client_id");
  if (!clientId || !(await readClient(clientId))) return oauthError("invalid_client", "client_id is missing or unknown", 401);

  if (get("grant_type") === "authorization_code") {
    // checked before the code is used up, so a wrong request doesn't burn a good code
    if (!get("code_verifier")) return oauthError("invalid_request", "code_verifier is required");
    const code = await consumeCode(get("code"));
    if (!code) return oauthError("invalid_grant", "Code is invalid, expired or already used");
    if (code.clientId !== clientId) return oauthError("invalid_grant", "client_id mismatch");
    // OAuth 2.1 makes redirect_uri optional here; when sent it must match
    if (get("redirect_uri") && get("redirect_uri") !== code.redirectUri) return oauthError("invalid_grant", "redirect_uri mismatch");
    if (!pkceMatches(get("code_verifier"), code.challenge)) return oauthError("invalid_grant", "PKCE check failed");

    const t = await createOAuthToken({ userId: code.userId, name: `${code.agent} (${code.scope}, OAuth)`, agent: code.agent, scope: code.scope, clientHash: clientHash(clientId) });
    await audit("mcp.token_created", { userId: code.userId, details: { agent: code.agent, scope: code.scope, via: "oauth" } });
    return tokens(t);
  }

  if (get("grant_type") === "refresh_token") {
    const r = await rotateRefreshToken(get("refresh_token"), clientHash(clientId));
    if (r.ok) return tokens(r);
    if (r.reason === "reused") await audit("mcp.refresh_reuse", { details: { action: "connection revoked" } });
    return oauthError("invalid_grant", r.reason === "retry" ? "Refresh token was just used; use the new one" : "Refresh token is invalid, expired or revoked");
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}

const tokens = (t: { access: string; refresh: string; scope: string }) =>
  jsonResponse({ access_token: t.access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: t.refresh, scope: t.scope });

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
