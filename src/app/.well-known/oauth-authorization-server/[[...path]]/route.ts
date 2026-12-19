import { baseUrl, cors, jsonResponse } from "@/lib/mcp/oauth";

/** RFC 8414 authorization server metadata. */
export function GET() {
  const b = baseUrl();
  return jsonResponse({
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/api/oauth/token`,
    registration_endpoint: `${b}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read", "draft", "send", "manage"],
  });
}

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
