"use client";

import { startTransition, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, CheckCircle2, EyeOff, Loader2, Pencil, Plus, RotateCcw, Trash2, Undo2, Upload } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { Popover } from "@/components/actions/Popover";
import { toast } from "@/components/actions/optimistic";
import { Sheet } from "./Sheet";
import { CURRENCIES, IGNORE_REASONS, api } from "./shared";
import type { BillingCompany } from "./AddInvoice";

export type BankAccountView = { id: string; companyId: string; name: string; bankName: string | null; accountLast4: string | null; currency: string; kind: string; archived: boolean };

const KINDS = [
  { value: "bank", label: "Bank account" },
  { value: "card", label: "Credit card" },
  { value: "wallet", label: "Wallet" },
  { value: "gateway", label: "Payment gateway" },
];

function refreshAfter(router: ReturnType<typeof useRouter>) {
  startTransition(() => router.refresh());
}

/** Add a bank account (no `account`) or edit one. Only the last 4 digits are kept. */
export function BankAccountSheet({ companies, companyId, account }: { companies: BillingCompany[]; companyId?: string; account?: BankAccountView }) {
  const router = useRouter();
  const [company, setCompany] = useState(account?.companyId ?? companyId ?? companies[0]?.id ?? "");
  const [currency, setCurrency] = useState(account?.currency ?? companies.find((c) => c.id === company)?.currency ?? "INR");
  const [kind, setKind] = useState(account?.kind ?? "bank");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(form: FormData, close: () => void) {
    setBusy(true);
    setErr(null);
    const s = (k: string) => String(form.get(k) ?? "").trim() || null;
    const last4 = s("accountLast4")?.replace(/\D/g, "").slice(-4) || null;
    try {
      // currency is locked once an account has lines, so only send it when it changed
      const body = { companyId: company, name: s("name"), bankName: s("bankName"), accountLast4: last4, kind, ...(currency !== account?.currency ? { currency } : {}) };
      if (account) await api(`/api/billing/bank-accounts/${account.id}`, { method: "PATCH", json: body });
      else await api("/api/billing/bank-accounts", { json: body });
      close();
      refreshAfter(router);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={account ? "Edit bank account" : "Add bank account"}
      triggerClass={account ? "icon-btn" : "btn-ghost"}
      triggerLabel={account ? `Edit ${account.name}` : undefined}
      trigger={
        account ? (
          <Pencil className="size-4" />
        ) : (
          <>
            <Plus className="size-4" /> Add account
          </>
        )
      }
    >
      {(close) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save(new FormData(e.currentTarget), close);
          }}
          className="space-y-3"
        >
          <div>
            <label className="label" htmlFor="ba-name">
              Name
            </label>
            <input id="ba-name" name="name" className="input" required maxLength={80} defaultValue={account?.name ?? ""} placeholder="e.g. HDFC Current" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="ba-bank">
                Bank
              </label>
              <input id="ba-bank" name="bankName" className="input" maxLength={80} defaultValue={account?.bankName ?? ""} placeholder="HDFC Bank" />
            </div>
            <div>
              <label className="label" htmlFor="ba-last4">
                Last 4 digits
              </label>
              <input id="ba-last4" name="accountLast4" className="input" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} defaultValue={account?.accountLast4 ?? ""} placeholder="1234" />
            </div>
            <div>
              <label className="label" htmlFor="ba-kind">
                Kind
              </label>
              <Select id="ba-kind" value={kind} onChange={setKind} options={KINDS} />
            </div>
            <div>
              <label className="label" htmlFor="ba-cur">
                Currency
              </label>
              <Select id="ba-cur" value={currency} onChange={setCurrency} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
            </div>
          </div>
          {companies.length > 1 && (
            <div>
              <label className="label" htmlFor="ba-company">
                Company
              </label>
              <Select id="ba-company" value={company} onChange={setCompany} options={companies.map((c) => ({ value: c.id, label: c.name }))} />
            </div>
          )}
          <button className="btn w-full sm:w-auto" disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />} {account ? "Save" : "Add account"}
          </button>
          {err && (
            <p className="text-sm text-danger" role="alert">
              {err}
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}

export function ArchiveAccount({ id, archived }: { id: string; archived: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      disabled={busy}
      aria-label={archived ? "Bring back" : "Archive"}
      title={archived ? "Bring back" : "Archive (hide; its lines stay)"}
      onClick={async () => {
        setBusy(true);
        await api(`/api/billing/bank-accounts/${id}`, { method: "PATCH", json: { archived: !archived } }).catch((e) => toast(e.message, { tone: "error" }));
        setBusy(false);
        refreshAfter(router);
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
    </button>
  );
}

type UploadReply = { error?: string; inserted?: number; duplicates?: number; queued?: boolean; statement?: { status?: string; error?: string | null } | null };

/** Upload a statement for one account and parse it right away (works without the background worker). */
export function StatementUpload({ bankAccountId }: { bankAccountId: string }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function upload(f: File) {
    setBusy(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("bankAccountId", bankAccountId);
      fd.append("file", f);
      fd.append("parseNow", "1");
      // not api(): a failed parse answers 500 with the reason on the statement row
      const r = await fetch("/api/billing/statements?parseNow=1", { method: "POST", body: fd });
      const j: UploadReply = await r.json().catch(() => ({}));
      if (!r.ok) setMsg({ ok: false, text: j.error || j.statement?.error || "Couldn't read this statement." });
      else if (j.queued) setMsg({ ok: true, text: "Uploaded. Reading it in the background…" });
      else setMsg({ ok: true, text: [`${j.inserted ?? 0} new lines`, j.duplicates ? `${j.duplicates} already imported` : ""].filter(Boolean).join(" · ") });
      refreshAfter(router);
    } catch {
      setMsg({ ok: false, text: "Upload failed. Check your connection and try again." });
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={ref} type="file" accept=".csv,.tsv,.xlsx,.pdf" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} {busy ? "Reading the statement…" : "Upload statement"}
      </button>
      {msg && (
        <span className={`flex items-center gap-1 text-[0.8125rem] ${msg.ok ? "text-ok" : "text-danger"}`} role={msg.ok ? "status" : "alert"}>
          {msg.ok && <CheckCircle2 className="size-4" />}
          {msg.text}
        </span>
      )}
    </div>
  );
}

export function DeleteStatement({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      disabled={busy}
      aria-label={`Delete ${name}`}
      title="Delete statement and its lines"
      onClick={async () => {
        if (!confirm(`Delete “${name}”? Its bank lines and their invoice links are removed too.`)) return;
        setBusy(true);
        await api(`/api/billing/statements/${id}`, { method: "DELETE" }).catch((e) => toast(e.message, { tone: "error" }));
        setBusy(false);
        refreshAfter(router);
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
    </button>
  );
}

/** Read a failed (or stuck) statement again in the background, e.g. after adding the AI key. */
export function RetryStatement({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      disabled={busy}
      aria-label="Try reading this statement again"
      title="Try again"
      onClick={async () => {
        setBusy(true);
        try {
          await api(`/api/billing/statements/${id}`, { json: { action: "reparse" } });
          toast("Reading it again…");
        } catch (e) {
          toast((e as Error).message, { tone: "error" });
        }
        setBusy(false);
        refreshAfter(router);
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
    </button>
  );
}

/** Refreshes the page every few seconds while a statement is still being read, so its result shows up on its own. */
export function RefreshWhileReading({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => refreshAfter(router), 5000);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}

const patchTxn = (id: string, body: Record<string, unknown>) => api(`/api/billing/transactions/${id}`, { method: "PATCH", json: body });

/** "No invoice needed" for a bank line (transfer, salary, tax…), or undo it. */
export function IgnoreTxn({ id, ignored }: { id: string; ignored: boolean }) {
  const router = useRouter();
  if (ignored)
    return (
      <button
        type="button"
        className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
        onClick={() =>
          patchTxn(id, { ignored: false, ignoreReason: null })
            .then(() => refreshAfter(router))
            .catch((e) => toast(e.message, { tone: "error" }))
        }
      >
        <Undo2 className="size-3.5" /> Un-ignore
      </button>
    );
  return (
    <Popover
      label="Ignore — no invoice needed"
      triggerClass="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
      trigger={
        <>
          <EyeOff className="size-3.5" /> Ignore
        </>
      }
    >
      {(close) => (
        <>
          <p className="px-3 pt-1 pb-1.5 text-xs text-faint">No invoice needed because…</p>
          {IGNORE_REASONS.map((r) => (
            <button
              key={r}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                close();
                patchTxn(id, { ignored: true, ignoreReason: r })
                  .then(() => {
                    toast(`Ignored: ${r}`, {
                      undo: () =>
                        patchTxn(id, { ignored: false, ignoreReason: null })
                          .then(() => refreshAfter(router))
                          .catch(() => {}),
                    });
                    refreshAfter(router);
                  })
                  .catch((e) => toast(e.message, { tone: "error" }));
              }}
            >
              {r}
            </button>
          ))}
        </>
      )}
    </Popover>
  );
}
