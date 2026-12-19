import { cors, jsonResponse, oauthError, redirectAllowed, registerClient } from "@/lib/mcp/oauth";

/** RFC 7591 dynamic client registration (public clients, stateless). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { client_name?: string; redirect_uris?: unknown } | null;
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String).slice(0, 10) : [];
  const ok = uris.length > 0 && uris.every((u) => {
    try {
      const url = new URL(u);
      // https anywhere, or plain http on this machine (desktop apps); nothing else (no javascript:, data:, custom schemes)
      const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
      return !url.username && !url.password && !url.hash && (url.protocol === "https:" || (url.protocol === "http:" && loopback));
    } catch {
      return false;
    }
  });
  if (!ok) return oauthError("invalid_redirect_uri", "redirect_uris must be https URLs (or http on localhost)");
  if (!uris.every(redirectAllowed)) return oauthError("invalid_redirect_uri", "This server only accepts connections from the apps its owner allowed");
  const name = String(body?.client_name ?? "AI agent").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 40) || "AI agent";
  const clientId = await registerClient({ name, redirectUris: uris });
  return jsonResponse(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

export const OPTIONS = () => new Response(null, { status: 204, headers: cors });
