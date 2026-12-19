import { createMcpToken } from "@/lib/mcp/tokens";
import { cors, jsonResponse, oauthError, pkceMatches, readCode } from "@/lib/mcp/oauth";
import { audit } from "@/lib/audit";

/** Authorization code + PKCE → em_ access token (no expiry; revoke on the Agents page). */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const get = (k: string) => (form?.get(k) as string | null) ?? "";
  if (get("grant_type") !== "authorization_code") return oauthError("unsupported_grant_type", "Only authorization_code is supported");

  const code = await readCode(get("code"));
  if (!code) return oauthError("invalid_grant", "Code is invalid or expired");
  if (get("redirect_uri") && get("redirect_uri") !== code.redirectUri) return oauthError("invalid_grant", "redirect_uri mismatch");
  if (get("client_id") && get("client_id") !== code.clientId) return oauthError("invalid_grant", "client_id mismatch");
  if (!get("code_verifier") || !pkceMatches(get("code_verifier"), code.challenge)) return oauthError("invalid_grant", "PKCE check failed");

  const token = await createMcpToken({ userId: code.userId, name: `${code.agent} (${code.scope}, OAuth)`, agent: code.agent, scope: code.scope });
  await audit("mcp.token_created", { userId: code.userId, details: { agent: code.agent, scope: code.scope, via: "oauth" } });
  return jsonResponse({ access_token: token, token_type: "Bearer", scope: code.scope });
}

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
