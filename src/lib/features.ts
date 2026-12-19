// on/off switches for background features, so unused ones put no load on the server.
// Stored in app_settings as feature_<key> = "off" (no row = on). Settings → Background features.
// The worker reads them on every run (20 s cache), so a change takes effect without a restart.
// Only AUTOMATIC work stops; things the owner starts by hand (upload a statement, "Find invoices",
// "Refresh contacts") still run.
import { like } from "drizzle-orm";
import { db, schema } from "@/db";

export const FEATURES = [
  {
    key: "billing",
    label: "Invoices & billing automation",
    hint: "Reads invoices from new mail (PDF text, OCR, AI), scans mail every 20 min, indexes attachments every 15 min, re-matches invoices to bank lines every night.",
  },
  {
    key: "contacts",
    label: "Contacts",
    hint: "Rebuilds the contact list from mail every 30 min, plus a nightly AI note per contact.",
  },
  {
    key: "ai_digest",
    label: "AI summaries & learning",
    hint: "Morning summary (8:30), pending-reply reminder (19:00) and nightly learning from your edited drafts.",
  },
  {
    key: "dev_alerts",
    label: "Dev & ops alerts",
    hint: "Fixed rules (no AI) for Google Play / App Store review mail, Crashlytics, SSL and domain expiry, uptime monitors and CI failures: urgent ones get a task, approvals and recoveries close it.",
  },
  {
    key: "task_autodone",
    label: "Task auto-finishing",
    hint: "An extra AI call per new mail to tick off tasks the mail proves done (receipts, “payment confirmed”, “shipped”).",
  },
  {
    key: "followups",
    label: "Follow-up reminders",
    hint: "Checks every 15 min for sent mail that got no reply in time and notifies you.",
  },
] as const;

export type FeatureKey = (typeof FEATURES)[number]["key"];

let cache: { at: number; off: Set<string> } | null = null;

async function offSet(fresh = false) {
  if (!fresh && cache && Date.now() - cache.at < 20_000) return cache.off;
  const rows = await db.select({ k: schema.appSettings.key, v: schema.appSettings.value }).from(schema.appSettings).where(like(schema.appSettings.key, "feature_%"));
  const off = new Set(rows.filter((r) => r.v === "off").map((r) => r.k.slice("feature_".length)));
  cache = { at: Date.now(), off };
  return off;
}

/** True unless the owner switched it off. A database hiccup counts as "on" (the default behaviour). */
export async function featureOn(key: FeatureKey) {
  try {
    return !(await offSet()).has(key);
  } catch {
    return true;
  }
}

export async function featureStates() {
  const off = await offSet(true);
  return FEATURES.map((f) => ({ ...f, on: !off.has(f.key) }));
}

export function clearFeatureCache() {
  cache = null;
}
