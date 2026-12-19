import Anthropic from "@anthropic-ai/sdk";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { decrypt, encrypt } from "@/lib/crypto";

/**
 * AI settings: saved from the Settings page (encrypted in app_settings), falling back to .env.
 * Cached for 20 s per process so the worker and the app pick up changes quickly.
 */
export type AiConfig = {
  anthropicKey: string | null;
  classifyModel: string;
  draftModel: string;
  voyageKey: string | null;
  source: { anthropicKey: "settings" | "env" | "none"; voyageKey: "settings" | "env" | "none" };
};

const SECRET_KEYS = new Set(["anthropic_api_key", "voyage_api_key"]);
export const DEFAULT_CLASSIFY_MODEL = "claude-haiku-5-5";
export const DEFAULT_DRAFT_MODEL = "claude-opus-5-5";

let cache: { at: number; cfg: AiConfig } | null = null;

async function readAll() {
  const rows = await db.select().from(schema.appSettings);
  const out: Record<string, string> = {};
  for (const r of rows) {
    try {
      out[r.key] = SECRET_KEYS.has(r.key) ? decrypt(r.value) : r.value;
    } catch {
      // value encrypted with an old TOKEN_ENCRYPTION_KEY — ignore it
    }
  }
  return out;
}

export async function getAiConfig(fresh = false): Promise<AiConfig> {
  if (!fresh && cache && Date.now() - cache.at < 20_000) return cache.cfg;
  const s = await readAll().catch(() => ({}) as Record<string, string>);
  const pick = (k: string, env?: string) => (s[k] ? { v: s[k], src: "settings" as const } : env ? { v: env, src: "env" as const } : { v: null, src: "none" as const });
  const a = pick("anthropic_api_key", process.env.ANTHROPIC_API_KEY);
  const v = pick("voyage_api_key", process.env.VOYAGE_API_KEY);
  const cfg: AiConfig = {
    anthropicKey: a.v,
    voyageKey: v.v,
    classifyModel: s.ai_model_classify || process.env.AI_MODEL_CLASSIFY || DEFAULT_CLASSIFY_MODEL,
    draftModel: s.ai_model_draft || process.env.AI_MODEL_DRAFT || DEFAULT_DRAFT_MODEL,
    source: { anthropicKey: a.src, voyageKey: v.src },
  };
  cache = { at: Date.now(), cfg };
  return cfg;
}

export async function setSetting(key: string, value: string | null) {
  if (value === null || value === "") {
    await db.delete(schema.appSettings).where(eq(schema.appSettings.key, key));
  } else {
    const stored = SECRET_KEYS.has(key) ? encrypt(value) : value;
    await db
      .insert(schema.appSettings)
      .values({ key, value: stored })
      .onConflictDoUpdate({ target: schema.appSettings.key, set: { value: stored, updatedAt: new Date() } });
  }
  cache = null;
}

const clients = new Map<string, Anthropic>();
/** Anthropic client for the current key (one per key, reused). Null when no key is set. */
export async function anthropic(): Promise<{ client: Anthropic; cfg: AiConfig } | null> {
  const cfg = await getAiConfig();
  if (!cfg.anthropicKey) return null;
  let c = clients.get(cfg.anthropicKey);
  if (!c) {
    c = new Anthropic({ apiKey: cfg.anthropicKey });
    clients.set(cfg.anthropicKey, c);
  }
  return { client: c, cfg };
}

export async function aiEnabled() {
  return !!(await getAiConfig()).anthropicKey;
}

export const maskKey = (k: string | null) => (k ? `${k.slice(0, 7)}…${k.slice(-4)}` : "");

/** Sending preferences (owner's choice in Settings). */
export const UNDO_CHOICES = [0, 5, 10, 20, 30] as const;
export async function getMailPrefs() {
  const s = await readAll().catch(() => ({}) as Record<string, string>);
  const n = Number(s.undo_seconds);
  return {
    undoSeconds: (UNDO_CHOICES as readonly number[]).includes(n) && s.undo_seconds !== undefined ? n : 5,
    defaultFrom: s.default_from_account || null,
  };
}

/**
 * How invoices are read (owner's choice in Settings → AI, app_settings "billing_reader"):
 * "auto" (default) = the AI when an Anthropic key is set, else on this computer (pdftotext / OCR + invoice rules);
 * "local" = never the AI.
 */
export type BillingReaderSetting = "auto" | "local";
export const BILLING_READER_CHOICES = ["auto", "local"] as const;

export async function getBillingReaderSetting(): Promise<BillingReaderSetting> {
  const [row] = await db
    .select({ value: schema.appSettings.value })
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, "billing_reader"))
    .catch(() => []);
  return row?.value === "local" ? "local" : "auto";
}

/** Who reads the next invoice: "ai" only when the setting allows it AND a key is set. */
export async function getInvoiceReader(): Promise<"ai" | "local"> {
  if ((await getBillingReaderSetting()) === "local") return "local";
  return (await aiEnabled()) ? "ai" : "local";
}
