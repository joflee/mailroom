/**
 * "Connect Zoho Mail" — OAuth for a Zoho MCP server, as the MCP spec describes it:
 * discover → register this app (dynamic client registration) → sign in with PKCE → keep the refresh token.
 * No client id or secret has to be created anywhere; Zoho issues one on registration.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { ZohoConfig } from "@/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/google/oauth";
import { discover, tokenRequest, ZohoMcp } from "./mcp";
import { getPrimaryAccount } from "./mail";

export const ZOHO_STATE_COOKIE = "em_zoho_oauth";
const STATE_TTL_MS = 10 * 60_000;

export const zohoRedirectUri = () => `${appUrl()}/api/zoho/callback`;

type Pending = {
  state: string;
  verifier: string;
  server: string;
  resource: string;
  clientId: string;
  tokenEndpoint: string;
  /** set when reconnecting an existing inbox */
  accountId?: string;
  companyId?: string;
  at: number;
};

export class ZohoConnectError extends Error {}

/** Returns where to send the browser and the (encrypted) state cookie to set. */
export async function startZohoConnect(opts: { server: string; accountId?: string; companyId?: string }) {
  let d;
  try {
    d = await discover(opts.server);
  } catch (err) {
    throw new ZohoConnectError(`Could not read the Zoho MCP server (${(err as Error).message}). Check the URL.`);
  }
  const reg = await fetch(d.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Mailroom",
      redirect_uris: [zohoRedirectUri()],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: d.scopes.join(" "),
    }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const client = (await reg.json().catch(() => ({}))) as { client_id?: string; error_description?: string; error?: string };
  if (!reg.ok || !client.client_id) throw new ZohoConnectError(`Zoho did not register the app (${client.error_description ?? client.error ?? `HTTP ${reg.status}`}).`);

  const pending: Pending = {
    state: randomBytes(24).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
    server: opts.server,
    resource: d.resource,
    clientId: client.client_id,
    tokenEndpoint: d.tokenEndpoint,
    accountId: opts.accountId,
    companyId: opts.companyId,
    at: Date.now(),
  };
  const url = new URL(d.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: zohoRedirectUri(),
    scope: d.scopes.join(" "),
    state: pending.state,
    code_challenge: createHash("sha256").update(pending.verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: d.resource,
  }).toString();
  return { authorizeUrl: url.toString(), cookie: encrypt(JSON.stringify(pending)) };
}

/** Finishes the sign-in: checks state, swaps the code for tokens, reads the mailbox address and saves the inbox. */
export async function finishZohoConnect(cookie: string | undefined, params: URLSearchParams) {
  if (params.get("error")) throw new ZohoConnectError(`Zoho said: ${params.get("error_description") ?? params.get("error")}`);
  let p: Pending;
  try {
    p = JSON.parse(decrypt(cookie ?? "")) as Pending;
  } catch {
    throw new ZohoConnectError("The sign-in took too long or was started in another browser. Please try again.");
  }
  const state = params.get("state") ?? "";
  if (!state || state.length !== p.state.length || !timingSafeEqual(Buffer.from(state), Buffer.from(p.state)) || Date.now() - p.at > STATE_TTL_MS) {
    throw new ZohoConnectError("Login state mismatch or expired, please try again.");
  }
  const code = params.get("code");
  if (!code) throw new ZohoConnectError("No code from Zoho.");

  const tok = await tokenRequest(p.tokenEndpoint, {
    grant_type: "authorization_code",
    code,
    redirect_uri: zohoRedirectUri(),
    client_id: p.clientId,
    code_verifier: p.verifier,
    resource: p.resource,
  }).catch((err) => {
    throw new ZohoConnectError(`Zoho did not accept the sign-in (${(err as Error).message}).`);
  });
  if (!tok.refresh_token) throw new ZohoConnectError("Zoho did not give a refresh token, so the inbox could not stay connected. Try again.");

  const zoho: ZohoConfig = {
    server: p.server,
    resource: p.resource,
    clientId: p.clientId,
    tokenEndpoint: p.tokenEndpoint,
    zohoAccountId: "me",
    refreshTokenEnc: encrypt(tok.refresh_token),
    accessTokenEnc: encrypt(tok.access_token),
    accessExpiresAt: Date.now() + Math.max(60, tok.expires_in ?? 3600) * 1000,
  };

  // which mailbox is this? (also proves the tools work before anything is saved)
  const probe = new ZohoMcp({ id: "pending", email: "pending", zoho }, { persist: false });
  const me = await getPrimaryAccount(probe).catch((err) => {
    throw new ZohoConnectError(`Signed in, but Zoho Mail could not be read (${(err as Error).message}). Make sure the Zoho Mail tools are switched on for this MCP server.`);
  });
  if (!me.email || !me.accountId) throw new ZohoConnectError("Signed in, but Zoho did not say which mailbox this is. Make sure the 'Get account' tool is switched on.");
  Object.assign(zoho, probe.config, { zohoAccountId: me.accountId });

  const [existing] = await db.select().from(schema.accounts).where(eq(schema.accounts.email, me.email));
  if (existing && existing.provider === "gmail") throw new ZohoConnectError(`${me.email} is already connected as a Google account.`);
  if (p.accountId && existing && existing.id !== p.accountId) throw new ZohoConnectError(`You signed in as ${me.email}, which is a different inbox. Sign in with the right Zoho account.`);

  let companyId: string | null | undefined;
  let isPersonal: boolean | undefined;
  if (p.companyId) {
    const [c] = await db.select({ id: schema.companies.id, kind: schema.companies.kind }).from(schema.companies).where(eq(schema.companies.id, p.companyId));
    if (c) {
      companyId = c.id;
      isPersonal = c.kind === "personal";
    }
  }

  const [account] = await db
    .insert(schema.accounts)
    .values({ email: me.email, displayName: me.displayName, provider: "zoho_mcp", zoho, companyId: companyId ?? null, isPersonal: isPersonal ?? false })
    .onConflictDoUpdate({
      target: schema.accounts.email,
      // an IMAP inbox for the same address becomes a Zoho MCP one; its mail stays
      set: { provider: "zoho_mcp", zoho, status: "ok", lastError: null, displayName: me.displayName, ...(companyId ? { companyId, isPersonal } : {}) },
    })
    .returning();
  return { account, isNew: !existing, reconnect: !!existing };
}
