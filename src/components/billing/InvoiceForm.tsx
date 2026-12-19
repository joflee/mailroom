"use client";

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, Plus, X } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { formatMoney, fromMinor, sumMinor, toMinor } from "@/lib/billing/money";
import { CURRENCIES, api } from "./shared";
import type { BillingCompany } from "./AddInvoice";

export type EditableInvoice = {
  id: string;
  companyId: string;
  direction: "received" | "sent";
  status: string;
  invoiceNumber: string | null;
  counterpartyName: string | null;
  counterpartyEmail: string | null;
  counterpartyTaxId: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string;
  subtotal: string | null;
  taxTotal: string | null;
  total: string;
  taxBreakdown: Record<string, string> | null;
  tdsAmount: string | null;
  description: string | null;
  category: string | null;
  notes: string | null;
};

const TAX_KEYS = ["cgst", "sgst", "igst", "cess", "vat", "sales_tax"];
const money = /^-?[0-9,]*\.?[0-9]{0,2}$/;

// top level (not inside the form) so typing survives re-renders
function F({ name, label, value, type = "text", ...rest }: { name: string; label: string; value: string | null; type?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value">) {
  return (
    <div>
      <label className="label" htmlFor={`inv-${name}`}>
        {label}
      </label>
      <input id={`inv-${name}`} name={name} type={type} defaultValue={value ?? ""} className="input" {...rest} />
    </div>
  );
}
const M = (name: string, label: string, value: string | null) => <F name={name} label={label} value={value} inputMode="decimal" placeholder="0.00" />;

/** Every field of an invoice, including the tax split and TDS. Saves with PATCH. */
export function InvoiceForm({ inv, companies }: { inv: EditableInvoice; companies: BillingCompany[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dir, setDir] = useState<string>(inv.direction);
  const [company, setCompany] = useState(inv.companyId);
  const [currency, setCurrency] = useState(inv.currency);
  const [tax, setTax] = useState<{ k: string; v: string }[]>(Object.entries(inv.taxBreakdown ?? {}).map(([k, v]) => ({ k, v })));
  const taxSum = sumMinor(tax.map((t) => t.v));

  async function save(form: FormData) {
    setBusy(true);
    setErr(null);
    setSaved(false);
    const s = (k: string) => String(form.get(k) ?? "").trim() || null;
    const amt = (k: string) => s(k)?.replace(/,/g, "") ?? null;
    const bad = ["subtotal", "taxTotal", "total", "tdsAmount"].find((k) => s(k) && !money.test(s(k)!));
    const rows = tax.filter((t) => t.k.trim() && t.v.trim());
    if (bad || rows.some((t) => !money.test(t.v.trim()))) {
      setErr("Amounts can only have digits, commas and up to 2 decimals.");
      setBusy(false);
      return;
    }
    if (!amt("total")) {
      setErr("The invoice needs a total.");
      setBusy(false);
      return;
    }
    try {
      await api(`/api/billing/invoices/${inv.id}`, {
        method: "PATCH",
        json: {
          companyId: company,
          direction: dir,
          currency,
          invoiceNumber: s("invoiceNumber"),
          counterpartyName: s("counterpartyName"),
          counterpartyEmail: s("counterpartyEmail"),
          counterpartyTaxId: s("counterpartyTaxId")?.toUpperCase() ?? null,
          issueDate: s("issueDate"),
          dueDate: s("dueDate"),
          subtotal: amt("subtotal"),
          taxTotal: amt("taxTotal"),
          total: amt("total"),
          tdsAmount: amt("tdsAmount"),
          // normalise amounts through minor units so "1,234.5" is stored as "1234.50"
          taxBreakdown: rows.length ? Object.fromEntries(rows.map((t) => [t.k.trim().toLowerCase().replace(/\s+/g, "_"), fromMinor(toMinor(t.v))])) : null,
          description: s("description"),
          category: s("category"),
          notes: s("notes"),
        },
      });
      setSaved(true);
      startTransition(() => router.refresh());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(new FormData(e.currentTarget));
      }}
      className="space-y-4"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="inv-dir">
            Type
          </label>
          <Select
            id="inv-dir"
            value={dir}
            onChange={setDir}
            options={[
              { value: "received", label: "Bill I received" },
              { value: "sent", label: "Invoice I sent" },
            ]}
          />
        </div>
        <div>
          <label className="label" htmlFor="inv-company">
            Company
          </label>
          <Select id="inv-company" value={company} onChange={setCompany} options={companies.map((c) => ({ value: c.id, label: c.name }))} />
        </div>
        <div>
          <label className="label" htmlFor="inv-cur">
            Currency
          </label>
          <Select id="inv-cur" value={currency} onChange={setCurrency} options={[...new Set([currency, ...CURRENCIES])].map((c) => ({ value: c, label: c }))} />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <F name="counterpartyName" label={dir === "sent" ? "Customer" : "Supplier"} value={inv.counterpartyName} maxLength={200} />
        <F name="invoiceNumber" label="Invoice number" value={inv.invoiceNumber} maxLength={80} />
        <F name="counterpartyEmail" label="Their e-mail" value={inv.counterpartyEmail} type="email" />
        <F name="counterpartyTaxId" label="Their GSTIN / VAT / EIN" value={inv.counterpartyTaxId} maxLength={30} />
        <F name="issueDate" label="Invoice date" value={inv.issueDate} type="date" />
        <F name="dueDate" label="Due date" value={inv.dueDate} type="date" />
      </div>

      <fieldset className="space-y-3 rounded-2xl bg-surface-2 p-3">
        <legend className="sr-only">Amounts</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {M("subtotal", "Before tax", inv.subtotal)}
          {M("taxTotal", "Tax", inv.taxTotal)}
          {M("total", "Total", inv.total)}
          {M("tdsAmount", "TDS deducted", inv.tdsAmount)}
        </div>
        <div>
          <p className="label mb-1">Tax split</p>
          <ul className="space-y-2">
            {tax.map((t, i) => (
              <li key={i} className="flex items-center gap-2">
                <input aria-label="Tax name" list="tax-keys" value={t.k} onChange={(e) => setTax(tax.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} className="input w-32 uppercase" placeholder="CGST" />
                <input
                  aria-label="Tax amount"
                  inputMode="decimal"
                  value={t.v}
                  onChange={(e) => setTax(tax.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))}
                  className="input min-w-0 flex-1"
                  placeholder="0.00"
                />
                <button type="button" className="icon-btn shrink-0" aria-label="Remove tax line" onClick={() => setTax(tax.filter((_, j) => j !== i))}>
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <datalist id="tax-keys">
            {TAX_KEYS.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-[0.8125rem] font-medium text-accent hover:bg-fill" onClick={() => setTax([...tax, { k: "", v: "" }])}>
              <Plus className="size-4" /> Add tax line
            </button>
            {tax.length > 1 && <span className="text-xs text-muted">Adds up to {formatMoney(taxSum, currency)}</span>}
          </div>
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <F name="category" label="Category" value={inv.category} placeholder="e.g. Cloud hosting, Software, Rent" maxLength={60} />
        <F name="description" label="What it's for" value={inv.description} maxLength={300} />
      </div>
      <div>
        <label className="label" htmlFor="inv-notes">
          Notes
        </label>
        <textarea id="inv-notes" name="notes" defaultValue={inv.notes ?? ""} className="input min-h-20" maxLength={2000} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />} Save changes
        </button>
        {saved && !busy && (
          <span className="flex items-center gap-1 text-sm text-ok" role="status">
            <CheckCircle2 className="size-4" /> Saved
          </span>
        )}
        {err && (
          <span className="text-sm text-danger" role="alert">
            {err}
          </span>
        )}
      </div>
    </form>
  );
}
