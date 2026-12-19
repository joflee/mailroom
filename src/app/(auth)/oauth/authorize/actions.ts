"use server";

import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth/session";
import { issueCode, readClient, redirectAllowed } from "@/lib/mcp/oauth";
import { MCP_SCOPES, ownerOnlyScope, type McpScope } from "@/lib/mcp/tokens";

export async function decide(form: FormData) {
  const user = await getUser();
  if (!user?.totpEnabled) redirect("/login");
  const g = (k: string) => String(form.get(k) ?? "");
  const client = await readClient(g("client_id"));
  const redirectUri = g("redirect_uri");
  if (!client || !client.redirectUris.includes(redirectUri) || !redirectAllowed(redirectUri)) throw new Error("Unknown client or redirect URI");
  if (!g("code_challenge")) throw new Error("PKCE (S256) is required");

  const back = new URL(redirectUri);
  if (g("state")) back.searchParams.set("state", g("state"));
  if (g("decision") !== "allow") {
    back.searchParams.set("error", "access_denied");
    redirect(back.toString());
  }
  let scope = g("scope") as McpScope;
  if (!MCP_SCOPES.includes(scope)) scope = "draft";
  if (ownerOnlyScope(scope) && user.role !== "owner") scope = "draft";

  const code = await issueCode({ userId: user.id, scope, agent: client.name, clientId: g("client_id"), redirectUri, challenge: g("code_challenge") });
  back.searchParams.set("code", code);
  redirect(back.toString());
}
