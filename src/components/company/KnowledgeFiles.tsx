"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Loader2, Trash2, Upload } from "lucide-react";

type KF = { id: string; label: string; filename: string; chars: number; preview: string };

const PROMPT_LIMIT = 120_000;

/** Documents the AI reads before writing a reply for this company. */
export function KnowledgeFiles({ companyId, files }: { companyId: string; files: KF[] }) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const total = files.reduce((n, f) => n + f.chars, 0);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("companyId", companyId);
    fd.append("label", label);
    const res = await fetch("/api/knowledge", { method: "POST", body: fd });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
    if (!res.ok) return setError(json.error || "Upload failed");
    setLabel("");
    router.refresh();
  }

  async function remove(id: string) {
    if (confirmId !== id) return setConfirmId(id);
    await fetch(`/api/knowledge?id=${id}`, { method: "DELETE" });
    setConfirmId(null);
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {files.length > 0 ? (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {files.map((f) => (
            <li key={f.id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 py-1 pr-1 pl-3 text-sm [&::-webkit-details-marker]:hidden">
                  <BookOpen className="size-4 shrink-0 text-accent" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{f.label}</span>
                    <span className="block truncate text-xs text-faint">
                      {f.filename} · {f.chars.toLocaleString("en-IN")} characters
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      remove(f.id);
                    }}
                    className={confirmId === f.id ? "btn min-h-9 bg-danger-fill px-3 text-[0.8125rem] text-white" : "icon-btn"}
                    aria-label={`Remove ${f.label}`}
                  >
                    {confirmId === f.id ? "Remove?" : <Trash2 className="size-4" />}
                  </button>
                </summary>
                <p className="mx-3 mb-3 max-h-48 overflow-y-auto rounded-lg bg-surface-2 p-3 text-xs whitespace-pre-wrap text-muted">{f.preview}</p>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-sm text-muted">
          No documents yet. Upload your price list, FAQ, product details or terms — the AI reads them before every reply.
        </p>
      )}
      {total > PROMPT_LIMIT && (
        <p className="rounded-xl bg-warn-bg px-3 py-2 text-xs text-warn-fg">
          These documents are {total.toLocaleString("en-IN")} characters. Only the first {PROMPT_LIMIT.toLocaleString("en-IN")} are given to the AI — remove old ones to keep replies accurate.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <label htmlFor={`kf-${companyId}`} className="sr-only">Document name</label>
        <input id={`kf-${companyId}`} value={label} onChange={(e) => setLabel(e.target.value)} className="input min-w-40 flex-1" placeholder="Name, e.g. Service rate card 2026" />
        <input ref={fileRef} type="file" hidden accept=".pdf,.docx,.txt,.md,.csv,.tsv,.json,.html,.htm" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} {busy ? "Reading…" : "Upload document"}
        </button>
      </div>
      <p className="text-xs text-faint">PDF, Word (.docx), text, Markdown or CSV · up to 10 MB each.</p>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
