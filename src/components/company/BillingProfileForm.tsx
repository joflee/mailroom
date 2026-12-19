"use client";

import { useActionState, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { saveBillingProfile, type CompanyFormState } from "@/app/(app)/companies/actions";
import type { BillingProfile } from "@/db/schema";

const ENTITY = [
  { value: "llc", label: "LLC" },
  { value: "llp", label: "LLP" },
  { value: "proprietorship", label: "Proprietorship" },
  { value: "pvt_ltd", label: "Pvt Ltd" },
  { value: "partnership", label: "Partnership" },
  { value: "other", label: "Other" },
];
const COUNTRIES = [
  { value: "IN", label: "India" },
  { value: "US", label: "United States" },
  { value: "GB", label: "United Kingdom" },
  { value: "AE", label: "UAE" },
  { value: "SG", label: "Singapore" },
  { value: "CA", label: "Canada" },
  { value: "AU", label: "Australia" },
];
const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "CAD", "AUD"].map((c) => ({ value: c, label: c }));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => ({ value: String(i + 1), label: m }));

function Field({ name, label, value, placeholder, hint, upper }: { name: string; label: string; value?: string; placeholder?: string; hint?: string; upper?: boolean }) {
  return (
    <div>
      <label className="label" htmlFor={`bp-${name}`}>
        {label}
      </label>
      <input id={`bp-${name}`} name={name} defaultValue={value ?? ""} placeholder={placeholder} className={`input ${upper ? "uppercase" : ""}`} autoCapitalize={upper ? "characters" : undefined} />
      {hint && <p className="mt-1 text-xs text-faint">{hint}</p>}
    </div>
  );
}

/** Legal / tax identity of a business, used by Billing to tell our invoices from theirs and to read bank narrations. */
export function BillingProfileForm({ companyId, profile }: { companyId: string; profile: BillingProfile }) {
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(saveBillingProfile, undefined);
  // India-only / US-only fields follow the chosen country
  const [country, setCountry] = useState(profile.country ?? "IN");
  const india = country === "IN";
  const us = country === "US";
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={companyId} />
      <Field name="legalName" label="Legal name" value={profile.legalName} placeholder="As on invoices and the bank account" />
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="bp-entityType">
            Entity type
          </label>
          <Select id="bp-entityType" name="entityType" defaultValue={profile.entityType ?? ""} options={ENTITY} placeholder="Choose…" />
        </div>
        <div>
          <label className="label" htmlFor="bp-country">
            Country
          </label>
          <Select id="bp-country" name="country" value={country} onChange={setCountry} options={COUNTRIES} />
        </div>
        <div>
          <label className="label" htmlFor="bp-currency">
            Base currency
          </label>
          <Select id="bp-currency" name="baseCurrency" defaultValue={profile.baseCurrency ?? (us ? "USD" : "INR")} options={CURRENCIES} />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(india || profile.gstin) && <Field name="gstin" label="GSTIN" value={profile.gstin} placeholder="27ABCDE1234F1Z5" upper />}
        {(india || profile.pan) && <Field name="pan" label="PAN" value={profile.pan} placeholder="ABCDE1234F" hint="Firm PAN for an LLP; your own PAN for a proprietorship." upper />}
        {(us || profile.ein) && <Field name="ein" label="EIN" value={profile.ein} placeholder="12-3456789" />}
        <Field name="state" label="State" value={profile.state} placeholder={india ? "e.g. Maharashtra or 27" : "e.g. Delaware"} />
        <div>
          <label className="label" htmlFor="bp-fy">
            Financial year starts in
          </label>
          <Select id="bp-fy" name="fyStartMonth" defaultValue={String(profile.fyStartMonth ?? (india ? 4 : 1))} options={MONTHS} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="bp-address">
          Address
        </label>
        <textarea id="bp-address" name="address" defaultValue={profile.address ?? ""} className="input min-h-20" maxLength={400} />
      </div>
      <Field
        name="aliases"
        label="Other names (comma separated)"
        value={profile.aliases?.join(", ")}
        placeholder="e.g. Acme Apps, ACME TECHNOLOGIES LLP"
        hint="Trade names or short forms that show up on invoices and bank statements."
      />
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn" disabled={pending}>
          {pending && <Loader2 className="size-4 animate-spin" />} Save billing details
        </button>
        {state?.saved && !pending && (
          <span className="flex items-center gap-1 text-sm text-ok" role="status">
            <CheckCircle2 className="size-4" /> Saved
          </span>
        )}
        {state?.error && (
          <span className="text-sm text-danger" role="alert">
            {state.error}
          </span>
        )}
      </div>
    </form>
  );
}
