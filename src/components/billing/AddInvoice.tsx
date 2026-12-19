"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp, Keyboard, Loader2, Plus } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { Sheet } from "./Sheet";
import { CURRENCIES, api, todayYmd, type Direction } from "./shared";

export type BillingCompany = { id: string; name: string; currency: string };

const DIRECTIONS = [
  { value: "received", label: "Bill I received", hint: "to pay" },
  { value: "sent", label: "Invoice I sent", hint: "to collect" },
];

/** "Add invoice": upload a PDF / photo (AI reads it) or type the main fields. Opens the invoice after. */
export function AddInvoice({ companies, companyId, direction = "received" }: { companies: BillingCompany[]; companyId?: string; direction?: Direction }) {
  const router = useRouter();
  const [mode, setMode] = useState<"upload" | "manual">("upload");
  const [dir, setDir] = useState<string>(direction);
  const [company, setCompany] = useState(companyId ?? companies[0]?.id ?? "");
  const [currency, setCurrency] = useState(companies.find((c) => c.id === company)?.currency ?? "INR");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const open = (j: { id?: string; invoiceId?: string | null }) => {
    const id = j.invoiceId ?? j.id;
    if (!id) throw new Error("The invoice couldn't be read. Try typing it in.");
    router.push(`/billing/invoices/${id}`);
  };

  async function upload(f: File) {
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      fd.append("file", f);
      fd.append("companyId", company);
      fd.append("direction", dir);
      open(await api("/api/billing/invoices", { form: fd }));
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function manual(form: FormData) {
    setBusy(true);
    setErr(null);
    const s = (k: string) => String(form.get(k) ?? "").trim() || null;
    try {
      open(
        await api("/api/billing/invoices", {
          json: {
            companyId: company,
            direction: dir,
            currency,
            counterpartyName: s("counterpartyName"),
            invoiceNumber: s("invoiceNumber"),
            issueDate: s("issueDate"),
            dueDate: s("dueDate"),
            total: s("total")?.replace(/,/g, ""),
          },
        }),
      );
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  if (!companies.length) return null;
  return (
    <Sheet
      title="Add invoice"
      trigger={
        <>
          <Plus className="size-4" /> Add invoice
        </>
      }
    >
      {() => (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="ai-dir">
                Type
              </label>
              <Select id="ai-dir" value={dir} onChange={setDir} options={DIRECTIONS} />
            </div>
            <div>
              <label className="label" htmlFor="ai-company">
                Company
              </label>
              <Select
                id="ai-company"
                value={company}
                onChange={(v) => {
                  setCompany(v);
                  setCurrency(companies.find((c) => c.id === v)?.currency ?? currency);
                }}
                options={companies.map((c) => ({ value: c.id, label: c.name }))}
              />
            </div>
          </div>

          <div role="tablist" aria-label="How" className="inline-flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]">
            {(
              [
                ["upload", "Upload PDF", FileUp],
                ["manual", "Type it in", Keyboard],
              ] as const
            ).map(([k, l, Icon]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={mode === k}
                onClick={() => setMode(k)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 font-medium ${mode === k ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12)]" : "text-muted hover:text-fg"}`}
              >
                <Icon className="size-4" /> {l}
              </button>
            ))}
          </div>

          {mode === "upload" ? (
            <div>
              <input ref={fileRef} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                className="flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-line px-4 py-8 text-center hover:bg-surface-2 disabled:opacity-60"
              >
                {busy ? <Loader2 className="size-7 animate-spin text-accent" /> : <FileUp className="size-7 text-faint" />}
                <span className="font-medium">{busy ? "Reading the invoice…" : "Choose a PDF or photo"}</span>
                <span className="text-xs text-muted">{busy ? "This can take up to a minute." : "AI fills in the amounts, dates and tax. You check it after."}</span>
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                manual(new FormData(e.currentTarget));
              }}
              className="space-y-3"
            >
              <div>
                <label className="label" htmlFor="ai-cp">
                  {dir === "sent" ? "Customer" : "Supplier"}
                </label>
                <input id="ai-cp" name="counterpartyName" className="input" required maxLength={200} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="ai-no">
                    Invoice number
                  </label>
                  <input id="ai-no" name="invoiceNumber" className="input" maxLength={80} />
                </div>
                <div>
                  <label className="label" htmlFor="ai-total">
                    Total
                  </label>
                  <div className="flex gap-2">
                    <Select value={currency} onChange={setCurrency} options={CURRENCIES.map((c) => ({ value: c, label: c }))} aria-label="Currency" className="input w-24 shrink-0" />
                    <input id="ai-total" name="total" className="input min-w-0" inputMode="decimal" required pattern="[0-9,]*\.?[0-9]{0,2}" placeholder="0.00" />
                  </div>
                </div>
                <div>
                  <label className="label" htmlFor="ai-issue">
                    Invoice date
                  </label>
                  <input id="ai-issue" name="issueDate" type="date" className="input" defaultValue={todayYmd()} />
                </div>
                <div>
                  <label className="label" htmlFor="ai-due">
                    Due date
                  </label>
                  <input id="ai-due" name="dueDate" type="date" className="input" />
                </div>
              </div>
              <button className="btn w-full sm:w-auto" disabled={busy}>
                {busy && <Loader2 className="size-4 animate-spin" />} Add invoice
              </button>
            </form>
          )}
          {err && (
            <p className="text-sm text-danger" role="alert">
              {err}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}
