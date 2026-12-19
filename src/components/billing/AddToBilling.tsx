"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ReceiptText } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { api } from "./shared";

type Company = { id: string; name: string };
type MailFile = { id: string; filename: string };

/** Mail view: read this mail's invoice (PDF / photo / body) into Billing, then open it. Owner only. */
export function AddToBilling({ messageId, isOutgoing, companyId, companies, files }: { messageId: string; isOutgoing: boolean; companyId: string | null; companies: Company[]; files: MailFile[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dir, setDir] = useState<string>(isOutgoing ? "sent" : "received");
  // personal inbox (no business company): the reader picks from names / GSTIN
  const [company, setCompany] = useState(companyId && companies.some((c) => c.id === companyId) ? companyId : "");
  // "" = let the server pick (PDFs and invoice-like names first, logos skipped, plus the mail text)
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setErr(null);
    try {
      const j = await api<{ invoiceId?: string | null; skipped?: string; error?: string }>("/api/billing/from-mail", {
        json: { messageId, attachmentId: file || undefined, direction: dir, companyId: company || undefined },
      });
      if (!j.invoiceId) throw new Error("No invoice found in this mail.");
      router.push(`/billing/invoices/${j.invoiceId}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  if (!companies.length) return null;
  if (!open)
    return (
      <button type="button" className="btn-ghost border border-line" onClick={() => setOpen(true)}>
        <ReceiptText className="size-4" /> Add to billing
      </button>
    );
  return (
    <section aria-label="Add to billing" className="w-full rounded-2xl border border-line bg-surface-2/60 p-3">
      <h2 className="mb-2 flex items-center gap-1.5 text-[0.8125rem] font-semibold">
        <ReceiptText className="size-4 text-accent" /> Add to billing
      </h2>
      <div className="grid gap-2 sm:grid-cols-3">
        <Select
          aria-label="Type"
          value={dir}
          onChange={setDir}
          disabled={busy}
          options={[
            { value: "received", label: "Bill I received" },
            { value: "sent", label: "Invoice I sent" },
          ]}
        />
        <Select aria-label="Company" value={company} onChange={setCompany} disabled={busy} options={[{ value: "", label: "Pick the company for me" }, ...companies.map((c) => ({ value: c.id, label: c.name }))]} />
        {files.length > 0 && (
          <Select
            aria-label="Which file"
            value={file}
            onChange={setFile}
            disabled={busy}
            options={[{ value: "", label: "Pick the file for me" }, ...files.map((f) => ({ value: f.id, label: f.filename }))]}
          />
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={go} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ReceiptText className="size-4" />} {busy ? "Reading the invoice…" : "Add"}
        </button>
        {!busy && (
          <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
        {busy && <span className="text-xs text-muted">This can take up to a minute.</span>}
      </div>
      {err && (
        <p className="mt-2 text-sm text-danger" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}
