import { cors, jsonResponse, oauthError, registerClient } from "@/lib/mcp/oauth";

/** RFC 7591 dynamic client registration (public clients, stateless). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { client_name?: string; redirect_uris?: unknown } | null;
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  const ok = uris.length > 0 && uris.every((u) => {
    try {
      const url = new URL(u);
      return url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1";
    } catch {
      return false;
    }
  });
  if (!ok) return oauthError("invalid_redirect_uri", "redirect_uris must be https (or localhost) URLs");
  const name = String(body?.client_name ?? "AI agent").slice(0, 40);
  const clientId = await registerClient({ name, redirectUris: uris });
  return jsonResponse(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
