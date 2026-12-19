import { baseUrl, cors, jsonResponse } from "@/lib/mcp/oauth";

/** RFC 9728: tells MCP clients which authorization server protects /api/mcp. */
export function GET() {
  return jsonResponse({
    resource: `${baseUrl()}/api/mcp`,
    authorization_servers: [baseUrl()],
    bearer_methods_supported: ["header"],
    scopes_supported: ["read", "draft", "send", "manage"],
  });
}

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
