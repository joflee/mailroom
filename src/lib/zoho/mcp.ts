/**
 * Direct client for Zoho's hosted MCP server (https://<name>.zohomcp.<dc>/mcp/<key>/message).
 * Plain JSON-RPC over HTTP — no AI involved: the app calls tools like ZohoMail_list_mails itself.
 *
 * Auth follows the MCP spec: the server publishes OAuth metadata, the app registers itself (DCR),
 * signs in with PKCE once, then keeps a refresh token. Zoho rotates the <key> in the URL whenever the
 * server's tool list is edited, so the current endpoint is re-read from the metadata when the old one fails.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Account, ZohoConfig } from "@/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";

const PROTOCOL = "2025-06-18";
const TIMEOUT_MS = 60_000;

/** MCP servers made at mcp.zoho.<dc> live on <name>.zohomcp.<dc> (in, com, eu, jp, ca, sa, uk, com.au, com.cn). */
const MCP_HOST = /^[a-z0-9-]+\.zohomcp\.(com|in|eu|jp|ca|sa|uk|com\.au|com\.cn)$/i;
/** OAuth endpoints must stay on Zoho's own domains. */
const AUTH_HOST = /(^|\.)(zoho|zohomcp)\.(com|in|eu|jp|ca|sa|uk|com\.au|com\.cn)$/i;

/** The sign-in is gone (revoked, expired, server deleted): the owner has to reconnect. */
export class ZohoAuthError extends Error {}
/** A tool ran but Zoho returned an error. */
export class ZohoToolError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

/** Accepts the URL from mcp.zoho.<dc> → Connect (or just the server address). Null when it is not a Zoho MCP server. */
export function parseServerUrl(input: string): { server: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !MCP_HOST.test(u.hostname) || u.username || u.password || u.port) return null;
  return { server: u.origin, url: u.toString() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error", headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

function onZoho(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && AUTH_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

export type ZohoDiscovery = {
  resource: string;
  scopes: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
};

/** Reads the server's OAuth metadata (RFC 9728 + RFC 8414): current MCP endpoint, scopes and OAuth endpoints. */
export async function discover(server: string): Promise<ZohoDiscovery> {
  const prm = await getJson<{ resource?: string; authorization_servers?: string[]; scopes_supported?: string[] }>(`${server}/.well-known/oauth-protected-resource`);
  const resource = prm.resource;
  if (typeof resource !== "string" || !resource.startsWith(`${server}/`)) throw new Error("The server did not say where its MCP endpoint is");
  const issuer = prm.authorization_servers?.[0];
  if (!onZoho(issuer)) throw new Error("The server's sign-in is not on a Zoho domain");
  const as = await getJson<{ authorization_endpoint?: string; token_endpoint?: string; registration_endpoint?: string }>(`${issuer.replace(/\/$/, "")}/.well-known/oauth-authorization-server`);
  if (!onZoho(as.authorization_endpoint) || !onZoho(as.token_endpoint) || !onZoho(as.registration_endpoint)) {
    throw new Error("The server's sign-in endpoints are not on a Zoho domain");
  }
  return {
    resource,
    scopes: (prm.scopes_supported ?? []).filter((s) => typeof s === "string"),
    authorizationEndpoint: as.authorization_endpoint,
    tokenEndpoint: as.token_endpoint,
    registrationEndpoint: as.registration_endpoint,
  };
}

export type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number };

/** POST to the token endpoint (authorization_code or refresh_token grant; public client, no secret). */
export async function tokenRequest(tokenEndpoint: string, params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
  });
  const body = (await res.json().catch(() => ({}))) as Partial<TokenSet> & { error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    const reason = body.error_description || body.error || `HTTP ${res.status}`;
    // 4xx from the token endpoint = the grant is no longer valid; 5xx/network = try again later
    if (res.status >= 400 && res.status < 500) throw new ZohoAuthError(`Zoho sign-in expired or was revoked (${reason})`);
    throw new Error(`Zoho token endpoint: ${reason}`);
  }
  return body as TokenSet;
}

async function saveConfig(accountId: string, patch: Partial<ZohoConfig>) {
  await db
    .update(schema.accounts)
    .set({ zoho: sql`coalesce(${schema.accounts.zoho}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
    .where(eq(schema.accounts.id, accountId));
}

/** One refresh per account at a time in this process (sync, actions and sends can overlap). */
const refreshing = new Map<string, Promise<string>>();

async function refreshAccess(accountId: string, cfg: ZohoConfig, persist: boolean): Promise<string> {
  const running = refreshing.get(accountId);
  if (running) return running;
  const p = (async () => {
    const tok = await tokenRequest(cfg.tokenEndpoint, {
      grant_type: "refresh_token",
      refresh_token: decrypt(cfg.refreshTokenEnc),
      client_id: cfg.clientId,
      resource: cfg.resource,
    });
    const patch: Partial<ZohoConfig> = {
      accessTokenEnc: encrypt(tok.access_token),
      accessExpiresAt: Date.now() + Math.max(60, tok.expires_in ?? 3600) * 1000,
      ...(tok.refresh_token ? { refreshTokenEnc: encrypt(tok.refresh_token) } : {}),
    };
    Object.assign(cfg, patch);
    if (persist) await saveConfig(accountId, patch);
    return tok.access_token;
  })();
  refreshing.set(accountId, p);
  try {
    return await p;
  } finally {
    refreshing.delete(accountId);
  }
}

type RpcResponse = { result?: unknown; error?: { code: number; message: string } };
type ToolResult = {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: { status?: string; data?: unknown };
};

/** Zoho's tools wrap the Mail REST API: { status, data: { status: { code, description }, data } }. */
function unwrap(name: string, r: ToolResult): unknown {
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  if (r.isError) throw new ZohoToolError(`${name}: ${text.slice(0, 300) || "tool error"}`);
  let sc = r.structuredContent;
  if (!sc && text) {
    try {
      sc = JSON.parse(text);
    } catch {
      throw new ZohoToolError(`${name}: unexpected reply ${text.slice(0, 200)}`);
    }
  }
  const api = sc?.data as { status?: { code?: number; description?: string }; data?: unknown; errorCode?: string } | undefined;
  const code = api?.status?.code;
  if (sc?.status === "failure" || (typeof code === "number" && code >= 400)) {
    const msg = `${name}: ${api?.status?.description ?? "failed"}${api?.data && typeof api.data === "object" ? ` ${JSON.stringify(api.data).slice(0, 200)}` : ""}`;
    if (code === 401 || /INVALID_OAUTHTOKEN|invalid_token/i.test(JSON.stringify(api ?? {}))) throw new ZohoAuthError(msg);
    throw new ZohoToolError(msg, code);
  }
  return api && "data" in api ? api.data : api;
}

/** A connection to one account's Zoho MCP server. Cheap to create; make one per job. */
export class ZohoMcp {
  private cfg: ZohoConfig;
  private seq = 0;
  private session: string | null = null;
  private ready = false;

  /** persist: false while connecting (no account row yet) — token updates then stay in memory */
  constructor(
    private account: Pick<Account, "id" | "email" | "zoho">,
    private opts: { persist?: boolean } = {},
  ) {
    if (!account.zoho) throw new Error(`${account.email} is not a Zoho MCP account`);
    this.cfg = { ...account.zoho };
  }

  /** Current settings, including a refreshed token or moved endpoint learned during this connection. */
  get config(): ZohoConfig {
    return { ...this.cfg };
  }

  get zohoAccountId() {
    return this.cfg.zohoAccountId;
  }

  private async token(force = false) {
    if (!force && this.cfg.accessTokenEnc && (this.cfg.accessExpiresAt ?? 0) > Date.now() + 60_000) {
      try {
        return decrypt(this.cfg.accessTokenEnc);
      } catch {
        // saved with an older TOKEN_ENCRYPTION_KEY: fetch a new one
      }
    }
    return refreshAccess(this.account.id, this.cfg, this.opts.persist !== false);
  }

  /** The server's endpoint key changed (tools edited at mcp.zoho.*): pick up the new one. Returns true when it moved. */
  private async followMovedEndpoint() {
    const d = await discover(this.cfg.server);
    if (d.resource === this.cfg.resource) return false;
    this.cfg.resource = d.resource;
    this.session = null;
    this.ready = false;
    if (this.opts.persist !== false) await saveConfig(this.account.id, { resource: d.resource });
    return true;
  }

  /** retry: false for calls that must never run twice (sending) — no retry on 429 / 5xx then. */
  private async post(body: object, notify = false, retry = true): Promise<RpcResponse | null> {
    let refreshed = false;
    let moved = false;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(this.cfg.resource, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": PROTOCOL,
          authorization: `Bearer ${await this.token()}`,
          ...(this.session ? { "mcp-session-id": this.session } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error",
      });
      this.session = res.headers.get("mcp-session-id") ?? this.session;
      if (res.ok) {
        if (notify || res.status === 202) return null;
        return readRpc(res, (body as { id?: number }).id);
      }
      const text = (await res.text().catch(() => "")).slice(0, 300);
      if (res.status === 401 && !refreshed) {
        refreshed = true; // access token expired early or was revoked: get one fresh one and retry
        await this.token(true);
        continue;
      }
      if ((res.status === 400 && /api key/i.test(text)) || res.status === 404) {
        if (!moved && (await this.followMovedEndpoint())) {
          moved = true;
          continue;
        }
        throw new ZohoAuthError("The Zoho MCP server address is no longer valid. Reconnect it on the Accounts page.");
      }
      if (res.status === 401) throw new ZohoAuthError("Zoho rejected the sign-in. Reconnect it on the Accounts page.");
      // 401 / moved endpoint are refused before the tool runs, so those retries are always safe
      if (retry && (res.status === 429 || res.status >= 500) && attempt < 3) {
        await sleep(2000 * 2 ** attempt + Math.random() * 500);
        continue;
      }
      throw new Error(`Zoho MCP: HTTP ${res.status} ${text}`);
    }
  }

  private async rpc(method: string, params: object, retry = true) {
    const id = ++this.seq;
    const r = await this.post({ jsonrpc: "2.0", id, method, params }, false, retry);
    if (r?.error) throw new ZohoToolError(`${method}: ${r.error.message}`, r.error.code);
    return r?.result;
  }

  private async init() {
    if (this.ready) return;
    await this.rpc("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "mailroom", version: "1.0.0" } });
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, true);
    this.ready = true;
  }

  /** Calls one tool and returns the Zoho API payload (the inner `data`). */
  async call<T = unknown>(name: string, args: Record<string, unknown>, opts: { retry?: boolean } = {}): Promise<T> {
    await this.init();
    const r = (await this.rpc("tools/call", { name, arguments: args }, opts.retry !== false)) as ToolResult | undefined;
    if (!r) throw new ZohoToolError(`${name}: empty reply`);
    return unwrap(name, r) as T;
  }
}

/** JSON or SSE (data: lines) — Streamable HTTP allows either. */
async function readRpc(res: Response, id: number | undefined): Promise<RpcResponse> {
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const m = JSON.parse(line.slice(5)) as RpcResponse & { id?: number };
        if (m.id === id) return m;
      } catch {
        // keep-alive or partial line
      }
    }
    throw new Error("Zoho MCP: no reply in the event stream");
  }
  return JSON.parse(text) as RpcResponse;
}
