"use client";

import { Select } from "@/components/ui/Select";
import { useActionState, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, TriangleAlert } from "lucide-react";
import { saveAiSettings, saveBillingReader, type SettingsState } from "@/app/(app)/settings/actions";

const CLASSIFY_MODELS = [
  ["claude-haiku-5-5", "Haiku 5.5 · fast, cheap ✓"],
  ["claude-sonnet-5-5", "Sonnet 5.5 · smarter"],
];
const DRAFT_MODELS = [
  ["claude-opus-5-5", "Opus 5.5 · best replies ✓"],
  ["claude-sonnet-5-5", "Sonnet 5.5 · cheaper"],
  ["claude-fable-5-2", "Fable 5.2 · top, costly"],
];

function ModelSelect({ name, value, options, label }: { name: string; value: string; options: string[][]; label: string }) {
  const known = options.some(([v]) => v === value);
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <Select id={name} name={name} defaultValue={value} options={[...(known ? [] : [{ value, label: value }]), ...options.map(([v, l]) => ({ value: v, label: l }))]} />
    </div>
  );
}

export function AiSettingsForm({
  masked,
  source,
  classifyModel,
  draftModel,
  voyageMasked,
}: {
  masked: string;
  source: "settings" | "env" | "none";
  classifyModel: string;
  draftModel: string;
  voyageMasked: string;
}) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveAiSettings, undefined);
  const [show, setShow] = useState(false);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label className="label" htmlFor="anthropicKey">Anthropic API key</label>
        <div className="relative">
          <input
            id="anthropicKey"
            name="anthropicKey"
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder={masked ? `Saved: ${masked} — paste a new key to replace it` : "sk-ant-…"}
            className="input pr-11 font-mono text-[0.8125rem]"
          />
          <button type="button" onClick={() => setShow((v) => !v)} className="absolute top-1/2 right-1 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:text-fg" aria-label={show ? "Hide key" : "Show key"}>
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
        <p className="mt-1.5 text-xs text-faint">
          {source === "settings" && "Using the key saved here. "}
          {source === "env" && "Using the key from the server's .env file. A key saved here takes over. "}
          {source === "none" && "No key yet — AI sorting, drafts and smart search are off. "}
          Get one at console.anthropic.com → API keys. It is stored encrypted and never shown again in full.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <ModelSelect name="classifyModel" value={classifyModel} options={CLASSIFY_MODELS} label="Model for sorting & smart search" />
        <ModelSelect name="draftModel" value={draftModel} options={DRAFT_MODELS} label="Model for writing replies" />
      </div>

      <details className="group rounded-xl border border-line px-3 py-2">
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden"><span className="text-faint transition group-open:rotate-90">›</span>Optional: Voyage AI key (better “similar past replies”)</summary>
        <div className="mt-3">
          <label className="label" htmlFor="voyageKey">Voyage API key</label>
          <input id="voyageKey" name="voyageKey" type="password" autoComplete="off" placeholder={voyageMasked ? `Saved: ${voyageMasked}` : "pa-…"} className="input font-mono text-[0.8125rem]" />
          <p className="mt-1.5 text-xs text-faint">Without it, past replies are matched by words instead of meaning. Works fine either way.</p>
        </div>
      </details>

      {state?.ok && (
        <p className="flex items-start gap-2 rounded-xl bg-ok-soft px-3 py-2 text-sm text-ok" role="status">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> {state.ok}
        </p>
      )}
      {state?.error && (
        <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {state.error}
        </p>
      )}
      <button className="btn" disabled={pending}>
        {pending && <Loader2 className="size-4 animate-spin" />} {pending ? "Checking key…" : "Save & check"}
      </button>
    </form>
  );
}

/** Settings → AI: who reads invoices in Billing. "auto" = the AI when a key is set, else on this computer. */
export function InvoiceReaderForm({ value, hasKey }: { value: "auto" | "local"; hasKey: boolean }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveBillingReader, undefined);
  const [choice, setChoice] = useState<string>(value);
  return (
    <form action={action} className="space-y-3">
      <div>
        <label className="label" htmlFor="billingReader">Reading invoices</label>
        <Select
          id="billingReader"
          name="billingReader"
          value={choice}
          onChange={setChoice}
          options={[
            { value: "auto", label: "Automatic" },
            { value: "local", label: "On this computer only (no AI)" },
          ]}
        />
        <p className="mt-1.5 text-xs text-faint">
          {choice === "local"
            ? "PDFs and scans are read on this computer (text + OCR). Nothing is sent to the AI; check the number, dates and tax of each invoice."
            : hasKey
              ? "The AI reads invoices. If it can't, they're read on this computer instead."
              : "No AI key, so invoices are read on this computer (text + OCR). Add a key above to let the AI read them."}
        </p>
      </div>
      {state?.ok && (
        <p className="flex items-start gap-2 rounded-xl bg-ok-soft px-3 py-2 text-sm text-ok" role="status">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> {state.ok}
        </p>
      )}
      {state?.error && (
        <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {state.error}
        </p>
      )}
      <button className="btn-ghost border border-line" disabled={pending || choice === value}>
        {pending && <Loader2 className="size-4 animate-spin" />} Save
      </button>
    </form>
  );
}
