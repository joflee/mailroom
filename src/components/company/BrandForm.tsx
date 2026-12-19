"use client";

import { Select } from "@/components/ui/Select";
import { useActionState, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Eye, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { saveBrand, type CompanyFormState } from "@/app/(app)/companies/actions";
import { EMAIL_FONTS } from "@/lib/brand";
import type { Brand } from "@/db/schema";

function Field({ name, label, value, placeholder, type = "text" }: { name: string; label: string; value?: string; placeholder?: string; type?: string }) {
  return (
    <div>
      <label className="label" htmlFor={`b-${name}`}>{label}</label>
      <input id={`b-${name}`} name={name} type={type} defaultValue={value ?? ""} placeholder={placeholder} className="input" />
    </div>
  );
}

export function BrandForm({ companyId, brand, hasLogo, hasIcon = false }: { companyId: string; brand: Brand; hasLogo: boolean; hasIcon?: boolean }) {
  const router = useRouter();
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(saveBrand, undefined);
  const [primary, setPrimary] = useState(brand.primaryColor ?? "#1f2937");
  const [accent, setAccent] = useState(brand.accentColor ?? "#b08d57");
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoErr, setLogoErr] = useState<string | null>(null);
  const [logoVer, setLogoVer] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const iconRef = useRef<HTMLInputElement>(null);

  async function uploadLogo(f: File, kind: "logo" | "icon" = "logo") {
    setLogoBusy(true);
    setLogoErr(null);
    const fd = new FormData();
    fd.append("file", f);
    const r = await fetch(`/api/companies/${companyId}/logo${kind === "icon" ? "?kind=icon" : ""}`, { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setLogoBusy(false);
    if (fileRef.current) fileRef.current.value = "";
    if (iconRef.current) iconRef.current.value = "";
    if (!r.ok) return setLogoErr(j.error || "Upload failed");
    setLogoVer((v) => v + 1);
    router.refresh();
  }

  async function removeLogo() {
    await fetch(`/api/companies/${companyId}/logo`, { method: "DELETE" });
    router.refresh();
  }

  async function showPreview() {
    const r = await fetch("/api/brand-preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyId }) });
    const j = await r.json();
    setPreview(j.html ?? null);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-20 w-44 items-center justify-center overflow-hidden rounded-xl border border-dashed border-line bg-white p-2">
          {hasLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/companies/${companyId}/logo?v=${logoVer}`} alt="Company logo" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-xs text-gray-400">No logo yet</span>
          )}
        </div>
        <div className="space-y-2">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={() => fileRef.current?.click()} disabled={logoBusy}>
              {logoBusy ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />} {hasLogo ? "Change logo" : "Upload logo"}
            </button>
            {hasLogo && (
              <button type="button" className="icon-btn" onClick={removeLogo} aria-label="Remove logo">
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
          <p className="text-xs text-faint">PNG/JPG, wide logo, under 1 MB. It is embedded in branded e-mails.</p>
          {logoErr && <p className="text-sm text-danger" role="alert">{logoErr}</p>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex size-20 items-center justify-center overflow-hidden rounded-xl border border-dashed border-line bg-white p-1.5">
          {hasIcon ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/companies/${companyId}/logo?kind=icon&v=${logoVer}`} alt="Square icon" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-center text-[0.6875rem] text-gray-400">No icon</span>
          )}
        </div>
        <div className="space-y-2">
          <input ref={iconRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0], "icon")} />
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={() => iconRef.current?.click()} disabled={logoBusy}>
              <ImagePlus className="size-4" /> {hasIcon ? "Change square icon" : "Upload square icon"}
            </button>
            {hasIcon && (
              <button
                type="button"
                className="icon-btn"
                onClick={async () => {
                  await fetch(`/api/companies/${companyId}/logo?kind=icon`, { method: "DELETE" });
                  router.refresh();
                }}
                aria-label="Remove square icon"
              >
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
          <p className="text-xs text-faint">Square mark (just the symbol), shown in lists and the company page.</p>
        </div>
      </div>

      <form action={action} className="space-y-4">
        <input type="hidden" name="id" value={companyId} />
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="b-primary">Main colour</label>
            <div className="flex items-center gap-2">
              <input id="b-primary" type="color" value={primary} onChange={(e) => setPrimary(e.target.value)} className="h-10 w-12 cursor-pointer rounded-lg border border-line bg-surface" />
              <input name="primaryColor" value={primary} onChange={(e) => setPrimary(e.target.value)} className="input font-mono text-xs" aria-label="Main colour hex" />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="b-accent">Accent colour (links)</label>
            <div className="flex items-center gap-2">
              <input id="b-accent" type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-10 w-12 cursor-pointer rounded-lg border border-line bg-surface" />
              <input name="accentColor" value={accent} onChange={(e) => setAccent(e.target.value)} className="input font-mono text-xs" aria-label="Accent colour hex" />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="b-font">Font</label>
            <Select id="b-font" name="font" defaultValue={brand.font ?? EMAIL_FONTS[0][0]} options={EMAIL_FONTS.map(([v, l]) => ({ value: v, label: l }))} />
          </div>
        </div>
        <Field name="tagline" label="Tagline" value={brand.tagline} placeholder="e.g. Mobile and web apps, built to launch" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="website" label="Website" value={brand.website} placeholder="yourcompany.com" />
          <Field name="phone" label="Phone" value={brand.phone} placeholder="+91 …" />
          <Field name="whatsapp" label="WhatsApp number" value={brand.whatsapp} placeholder="+91 98…" />
          <Field name="instagram" label="Instagram link" value={brand.instagram} placeholder="instagram.com/…" />
          <Field name="facebook" label="Facebook link" value={brand.facebook} />
          <Field name="linkedin" label="LinkedIn link" value={brand.linkedin} placeholder="linkedin.com/company/…" />
        </div>
        <Field name="address" label="Address" value={brand.address} />
        <label className="flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
          <input type="checkbox" name="trackOpens" defaultChecked={brand.trackOpens !== false} className="mt-0.5 size-4" />
          <span>
            Read status for this company&apos;s mail
            <span className="block text-xs text-muted">Shows when a customer opens your mail. UK/EU addresses are never tracked (privacy law). Turn off if many customers are in the UK or EU.</span>
          </span>
        </label>
        <Field name="footerNote" label="Footer note" value={brand.footerNote} placeholder="e.g. Flutter, React Native, Next.js and Laravel development. NDA on request." />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn" disabled={pending}>
            {pending && <Loader2 className="size-4 animate-spin" />} Save branding
          </button>
          <button type="button" className="btn-ghost" onClick={showPreview}>
            <Eye className="size-4" /> Preview e-mail
          </button>
          {state?.saved && !pending && (
            <span className="flex items-center gap-1 text-sm text-ok" role="status">
              <CheckCircle2 className="size-4" /> Saved
            </span>
          )}
          {state?.error && <span className="text-sm text-danger" role="alert">{state.error}</span>}
        </div>
      </form>
      {preview && (
        <div className="overflow-hidden rounded-xl border border-line">
          <iframe title="Branded e-mail preview" srcDoc={preview} sandbox="" className="block h-[520px] w-full bg-white" />
        </div>
      )}
    </div>
  );
}
