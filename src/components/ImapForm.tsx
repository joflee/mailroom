"use client";

import { Select } from "@/components/ui/Select";
import { startTransition, useActionState, useState } from "react";
import { Loader2, PlugZap, TriangleAlert } from "lucide-react";
import { saveImapAccount, type ImapFormState } from "@/app/(app)/accounts/imap/actions";
import { IMAP_PRESETS } from "@/lib/imap/presets";

type Initial = {
  id?: string;
  email?: string;
  companyId?: string | null;
  imap?: { preset: string; username: string; imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean } | null;
};
type Profile = { id: string; name: string; kind: string };

export function ImapForm({ initial, profiles }: { initial: Initial; profiles: Profile[] }) {
  const [state, action, pending] = useActionState<ImapFormState, FormData>(saveImapAccount, undefined);
  const start = initial.imap ?? { ...IMAP_PRESETS[0], preset: IMAP_PRESETS[0].key, username: "" };
  const [preset, setPreset] = useState(start.preset);
  const [s, setS] = useState(start);
  const p = IMAP_PRESETS.find((x) => x.key === preset);

  function pick(key: string) {
    setPreset(key);
    const x = IMAP_PRESETS.find((v) => v.key === key);
    if (x && key !== "custom") setS((o) => ({ ...o, imapHost: x.imapHost, imapPort: x.imapPort, imapSecure: x.imapSecure, smtpHost: x.smtpHost, smtpPort: x.smtpPort, smtpSecure: x.smtpSecure }));
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        // submit without React's automatic form reset, so typed values stay after an error
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
    >
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      <input type="hidden" name="preset" value={preset} />
      <div>
        <label className="label" htmlFor="preset-pick">Email provider</label>
        <Select id="preset-pick" value={preset} onChange={pick} options={IMAP_PRESETS.map((x) => ({ value: x.key, label: x.name }))} />
        {p?.help && <p className="mt-1.5 text-xs text-muted">{p.help}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="email">E-mail address</label>
          <input id="email" name="email" type="email" defaultValue={initial.email} required readOnly={!!initial.id} className="input" placeholder="info@yourcompany.com" autoComplete="off" />
        </div>
        <div>
          <label className="label" htmlFor="password">Password {initial.id && <span className="text-faint">(leave empty to keep)</span>}</label>
          <input id="password" name="password" type="password" required={!initial.id} className="input" autoComplete="new-password" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="companyId">Belongs to</label>
        <Select
          id="companyId"
          name="companyId"
          defaultValue={initial.companyId ?? ""}
          options={[{ value: "", label: "— not set —" }, ...profiles.map((c) => ({ value: c.id, label: c.kind === "personal" ? `${c.name} (hidden from staff)` : c.name }))]}
        />
      </div>

      <details className="group rounded-xl border border-line px-3 py-2" open={preset === "custom"}>
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-sm font-medium [&::-webkit-details-marker]:hidden"><span className="text-faint transition group-open:rotate-90">›</span>Server settings</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="username">Username <span className="text-faint">(usually the e-mail address)</span></label>
            <input id="username" name="username" defaultValue={initial.imap?.username ?? ""} className="input" placeholder="same as e-mail" />
          </div>
          {(
            [
              ["imap", "IMAP (receiving)"],
              ["smtp", "SMTP (sending)"],
            ] as const
          ).map(([k, title]) => (
            <fieldset key={k} className="space-y-2 rounded-xl bg-surface-2 p-3">
              <legend className="text-xs font-semibold text-muted">{title}</legend>
              <input name={`${k}Host`} value={s[`${k}Host`]} onChange={(e) => setS({ ...s, [`${k}Host`]: e.target.value })} className="input" placeholder={k === "imap" ? "imap.example.com" : "smtp.example.com"} aria-label={`${title} server`} />
              <div className="flex items-center gap-3">
                <input name={`${k}Port`} type="number" value={s[`${k}Port`]} onChange={(e) => setS({ ...s, [`${k}Port`]: Number(e.target.value) })} className="input w-24" aria-label={`${title} port`} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={`${k}Secure`} checked={s[`${k}Secure`]} onChange={(e) => setS({ ...s, [`${k}Secure`]: e.target.checked })} className="size-4" /> SSL/TLS
                </label>
              </div>
            </fieldset>
          ))}
        </div>
      </details>

      {state?.error && (
        <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {state.error}
        </p>
      )}
      <button className="btn" disabled={pending}>
        {pending ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
        {pending ? "Testing login…" : initial.id ? "Test & save" : "Test & connect"}
      </button>
      <p className="text-xs text-faint">We log in to both servers before saving. The password is stored encrypted and only used to read and send this mailbox.</p>
    </form>
  );
}
