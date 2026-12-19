import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildMcpServer } from "@/lib/mcp/server";
import { verifyMcpToken } from "@/lib/mcp/tokens";
import { baseUrl } from "@/lib/mcp/oauth";

export const maxDuration = 120;

/** MCP endpoint (Streamable HTTP, stateless). Auth: Authorization: Bearer em_… token from the Agents page, or one issued via OAuth (src/lib/mcp/oauth.ts). */
async function handle(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const ctx = await verifyMcpToken(auth.startsWith("Bearer ") ? auth.slice(7).trim() : null);
  if (!ctx) {
    return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Missing or invalid token. Create one on the Agents page." }, id: null }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": `Bearer realm="mailroom", resource_metadata="${baseUrl()}/.well-known/oauth-protected-resource/api/mcp"` },
    });
  }
  const server = buildMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  // stateless: a fresh server per request, released with the request
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
