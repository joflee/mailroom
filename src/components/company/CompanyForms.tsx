"use client";

import { useActionState } from "react";
import { CheckCircle2, Loader2, Plus } from "lucide-react";
import { createCompany, updateCompany, type CompanyFormState } from "@/app/(app)/companies/actions";

export function AddCompanyForm() {
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(createCompany, undefined);
  return (
    <form action={action} className="card flex flex-wrap items-start gap-2 p-3">
      <label htmlFor="new-company" className="sr-only">New company name</label>
      <input id="new-company" name="name" className="input min-w-48 flex-1" placeholder="New company name, e.g. Nova Store" maxLength={80} required />
      <button className="btn" disabled={pending}>
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add company
      </button>
      {state?.error && <p className="w-full text-sm text-danger" role="alert">{state.error}</p>}
    </form>
  );
}

type Company = { id: string; name: string; toneProfile: string; policies: string; hardRules: string; signatureHtml: string };

export function CompanyDetailsForm({ c, personal = false }: { c: Company; personal?: boolean }) {
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(updateCompany, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={c.id} />
      <div>
        <label className="label" htmlFor="c-name">Name</label>
        <input className="input" id="c-name" name="name" defaultValue={c.name} required maxLength={80} />
      </div>
      <div>
        <label className="label" htmlFor="c-tone">Tone — how replies should sound</label>
        <textarea
          className="input min-h-24"
          id="c-tone"
          name="toneProfile"
          defaultValue={c.toneProfile}
          placeholder={personal ? "e.g. Casual with friends, polite with banks and services, sign as the owner" : "e.g. Friendly and professional, short replies, sign as the owner, clients are mostly in the USA, UK and India"}
        />
      </div>
      <div>
        <label className="label" htmlFor="c-pol">{personal ? "Personal notes — things the AI should know" : "Policies — pricing, payment terms, timelines, support…"}</label>
        <textarea
          className="input min-h-28"
          id="c-pol"
          name="policies"
          defaultValue={c.policies}
          placeholder={personal ? "e.g. Business bills (AWS, domains, Google Workspace, Apple developer) come here — they belong to the company. Never share my phone number." : "e.g. Fixed-price projects: 40% advance, 30% at beta, 30% at launch. Hourly rate USD 25. 30 days free bug fixing after launch. Source code handed over after full payment."}
        />
      </div>
      <div>
        <label className="label" htmlFor="c-rules">Hard rules — never break these</label>
        <textarea className="input min-h-20" id="c-rules" name="hardRules" defaultValue={c.hardRules} placeholder={"One rule per line, e.g.\nNever share passwords, API keys or server access by e-mail.\nNever promise a launch date before the scope is signed."} />
      </div>
      <div>
        <label className="label" htmlFor="c-sig">Signature (added under every reply)</label>
        <textarea className="input min-h-20 text-sm" id="c-sig" name="signatureHtml" defaultValue={c.signatureHtml} placeholder={"Your Name\nYour Company | +91 …"} />
      </div>
      <div className="flex items-center gap-3">
        <button className="btn" disabled={pending}>
          {pending && <Loader2 className="size-4 animate-spin" />} Save changes
        </button>
        {state?.saved && !pending && (
          <span className="flex items-center gap-1 text-sm text-ok" role="status">
            <CheckCircle2 className="size-4" /> Saved
          </span>
        )}
        {state?.error && <span className="text-sm text-danger" role="alert">{state.error}</span>}
      </div>
    </form>
  );
}
