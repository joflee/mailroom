"use server";

import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth/session";
import { getAiConfig, setSetting } from "@/lib/settings";
import { audit } from "@/lib/audit";
import { enqueueUnclassified } from "@/lib/queue";
import { FEATURES, clearFeatureCache } from "@/lib/features";

export type SettingsState = { ok?: string; error?: string } | undefined;

const MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,60}$/;

/** Checks a key with a free Models API call (no tokens used). */
async function checkKey(apiKey: string, model: string) {
  try {
    await new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    return null;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return "Anthropic rejected this key. Check it and paste it again.";
    if (err instanceof Anthropic.PermissionDeniedError) return "This key has no access to that model.";
    if (err instanceof Anthropic.NotFoundError) return `Model “${model}” was not found for this key.`;
    if (err instanceof Anthropic.APIConnectionError) return "Could not reach Anthropic. Check the internet connection.";
    return `Anthropic said: ${(err as Error).message.slice(0, 160)}`;
  }
}

export async function saveAiSettings(_: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireOwner();
  const key = String(form.get("anthropicKey") ?? "").trim();
  const classifyModel = String(form.get("classifyModel") ?? "").trim();
  const draftModel = String(form.get("draftModel") ?? "").trim();
  const voyageKey = String(form.get("voyageKey") ?? "").trim();
  if (!MODEL_RE.test(classifyModel) || !MODEL_RE.test(draftModel)) return { error: "Pick valid model names" };
  if (key && !key.startsWith("sk-ant-")) return { error: "Anthropic keys start with “sk-ant-”." };

  const current = await getAiConfig(true);
  const effectiveKey = key || current.anthropicKey;
  if (effectiveKey) {
    const problem = (await checkKey(effectiveKey, draftModel)) ?? (await checkKey(effectiveKey, classifyModel));
    if (problem) return { error: problem };
  }
  if (key) await setSetting("anthropic_api_key", key);
  if (voyageKey) await setSetting("voyage_api_key", voyageKey);
  await setSetting("ai_model_classify", classifyModel);
  await setSetting("ai_model_draft", draftModel);
  await audit("settings.ai_updated", { userId: user.id, details: { keyChanged: !!key, voyageChanged: !!voyageKey, classifyModel, draftModel } });
  revalidatePath("/", "layout");
  if (!effectiveKey) return { ok: "Saved. Add an API key to turn the AI on." };
  const queued = await enqueueUnclassified(500).catch(() => 0);
  return { ok: `Saved. The key works — AI sorting, drafts and smart search are on.${queued ? ` Sorting ${queued} older mails in the background now.` : ""}` };
}

export async function removeKey(form: FormData) {
  const user = await requireOwner();
  const which = String(form.get("which"));
  if (which !== "anthropic_api_key" && which !== "voyage_api_key") return;
  await setSetting(which, null);
  await audit("settings.key_removed", { userId: user.id, details: { which } });
  revalidatePath("/", "layout");
}

export async function sortUnsortedNow(): Promise<void> {
  const user = await requireOwner();
  const n = await enqueueUnclassified(500);
  await audit("settings.sort_backlog", { userId: user.id, details: { queued: n } });
  revalidatePath("/settings");
}

export async function setTracking(form: FormData) {
  const user = await requireOwner();
  const on = form.get("on") === "1";
  await setSetting("track_opens", on ? "on" : "off");
  await audit("settings.tracking", { userId: user.id, details: { on } });
  revalidatePath("/settings");
}

/** Undo Send delay and the inbox new mail is sent from by default. */
export async function saveMailPrefs(form: FormData) {
  const user = await requireOwner();
  const undo = Number(form.get("undoSeconds"));
  const from = String(form.get("defaultFrom") ?? "");
  await setSetting("undo_seconds", [0, 5, 10, 20, 30].includes(undo) ? String(undo) : "5");
  await setSetting("default_from_account", /^[0-9a-f-]{36}$/i.test(from) ? from : null);
  await audit("settings.mail_prefs", { userId: user.id, details: { undo, from: from || null } });
  revalidatePath("/settings");
}

/** Settings → AI → "Reading invoices": automatic (AI when a key is set) or on this computer only (never the AI). */
export async function saveBillingReader(_: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireOwner();
  const v = String(form.get("billingReader") ?? "");
  if (v !== "auto" && v !== "local") return { error: "Pick how invoices are read" };
  await setSetting("billing_reader", v === "auto" ? null : "local");
  await audit("settings.billing_reader", { userId: user.id, details: { reader: v } });
  revalidatePath("/settings");
  revalidatePath("/billing", "layout");
  return { ok: v === "local" ? "Saved. Invoices are read on this computer only — nothing is sent to the AI." : "Saved. Invoices are read by the AI when a key is set, else on this computer." };
}

/** Settings → Background features: switch one automatic feature on or off. */
export async function setFeature(form: FormData) {
  const user = await requireOwner();
  const key = String(form.get("key") ?? "");
  if (!FEATURES.some((f) => f.key === key)) return;
  const on = form.get("on") === "1";
  await setSetting(`feature_${key}`, on ? null : "off");
  clearFeatureCache();
  await audit("settings.feature", { userId: user.id, details: { key, on } });
  revalidatePath("/settings");
}
