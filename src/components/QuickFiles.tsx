"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, Loader2, Trash2, Upload } from "lucide-react";

type QF = { id: string; label: string; size: number };
const fmt = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Company files that can be attached to any reply with one tap (catalog, rate list, company profile). */
export function QuickFiles({ companyId, files }: { companyId: string; files: QF[] }) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("companyId", companyId);
    // no name typed: use the file name ("Rate-list-2026.pdf" → "Rate list 2026")
    fd.append("label", label.trim() || file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").slice(0, 60));
    const res = await fetch("/api/quick-files", { method: "POST", body: fd });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(json.error || "Upload failed");
    setLabel("");
    if (fileRef.current) fileRef.current.value = "";
    router.refresh();
  }

  async function remove(id: string) {
    await fetch(`/api/quick-files?id=${id}`, { method: "DELETE" });
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {files.length === 0 && (
        <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-sm text-muted">
          No files yet. Upload your catalog, rate list or company profile (PDF, JPG, Excel, Word — up to 25 MB).
        </p>
      )}
      {files.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 py-1 pr-1 pl-3 text-sm">
              <FileText className="size-4 text-faint" />
              <span className="flex-1 truncate">{f.label}</span>
              <span className="text-xs text-faint">{fmt(f.size)}</span>
              <button type="button" onClick={() => remove(f.id)} className="icon-btn" aria-label={`Remove ${f.label}`}>
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <input value={label} onChange={(e) => setLabel(e.target.value)} className="input min-w-40 flex-1" placeholder="Name (optional), e.g. Company profile 2026" aria-label="File name" />
        <input ref={fileRef} type="file" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} Choose file
        </button>
      </div>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
