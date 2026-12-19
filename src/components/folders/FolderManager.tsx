"use client";

import { startTransition, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Check, Folder, FolderPlus, Inbox, Loader2, Lock, Pencil, RefreshCw, Send, ShieldAlert, Trash2, X, FileText } from "lucide-react";
import { toast } from "../actions/optimistic";

type Row = { id: string; name: string; type: string; editable: boolean; count: number };

const ICON: Record<string, typeof Folder> = { inbox: Inbox, archive: Archive, trash: Trash2, spam: ShieldAlert, sent: Send, drafts: FileText };

async function call(body: Record<string, unknown>) {
  const r = await fetch("/api/folders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Failed");
  return j;
}

/** Folders of one IMAP inbox: open, add, rename, delete. System folders (Inbox, Sent, Trash…) are locked. */
export function FolderManager({ accountId, inbox, folders, needsPassword }: { accountId: string; inbox: string; folders: Row[]; needsPassword: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  async function run(key: string, body: Record<string, unknown>, done: string) {
    setBusy(key);
    try {
      await call({ accountId, ...body });
      toast(done);
      setEditing(null);
      setConfirmDel(null);
      startTransition(() => router.refresh());
      return true;
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const href = (f: Row) => (f.id === "INBOX" ? `/?account=${accountId}` : `/?view=all&account=${accountId}&folder=${encodeURIComponent(f.id)}`);
  const own = folders.filter((f) => f.editable);
  const system = folders.filter((f) => !f.editable);

  const row = (f: Row) => {
    const Icon = ICON[f.type] ?? Folder;
    return (
      <li key={f.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
        <Icon className="size-4 shrink-0 text-muted" />
        {editing === f.id ? (
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(`rename:${f.id}`, { action: "rename", path: f.id, name }, `Renamed to “${name.trim()}”`);
            }}
          >
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Folder name" className="input h-9 min-w-0 flex-1" />
            <button type="submit" className="icon-btn" aria-label="Save" disabled={!!busy}>
              {busy === `rename:${f.id}` ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            </button>
            <button type="button" className="icon-btn" aria-label="Cancel" onClick={() => setEditing(null)}>
              <X className="size-4" />
            </button>
          </form>
        ) : (
          <>
            <Link href={href(f)} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">
              {f.name}
            </Link>
            <span className="shrink-0 text-xs text-faint tabular-nums">{f.count} {f.count === 1 ? "mail" : "mails"}</span>
            {f.editable ? (
              confirmDel === f.id ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  <button type="button" className="btn-ghost border border-line text-danger" disabled={!!busy} onClick={() => void run(`del:${f.id}`, { action: "delete", path: f.id }, `Deleted “${f.name}”`)}>
                    {busy === `del:${f.id}` ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete
                  </button>
                  <button type="button" className="btn-ghost text-[0.8125rem]" onClick={() => setConfirmDel(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <span className="flex shrink-0 items-center">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Rename ${f.name}`}
                    title="Rename"
                    onClick={() => {
                      setEditing(f.id);
                      setName(f.name.split(/[./]/).pop() ?? f.name);
                      setConfirmDel(null);
                    }}
                  >
                    <Pencil className="size-4" />
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Delete ${f.name}`} title="Delete" onClick={() => { setConfirmDel(f.id); setEditing(null); }}>
                    <Trash2 className="size-4" />
                  </button>
                </span>
              )
            ) : (
              <Lock className="size-3.5 shrink-0 text-faint" aria-label="System folder" />
            )}
          </>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {needsPassword && <p className="rounded-2xl bg-warn-bg px-4 py-3 text-sm text-warn-fg">{inbox} needs its password again (Inboxes) before folders can change.</p>}
      <form
        className="card flex flex-col gap-2 p-4 sm:flex-row sm:items-center"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run("create", { action: "create", name: newName }, `Added “${newName.trim()}”`)) setNewName("");
        }}
      >
        <label className="flex min-w-0 flex-1 items-center gap-2">
          <FolderPlus className="size-4 shrink-0 text-muted" />
          <input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={60} placeholder={`New folder in ${inbox}`} aria-label="New folder name" className="input h-10 min-w-0 flex-1" />
        </label>
        <button type="submit" className="btn h-10" disabled={!newName.trim() || !!busy}>
          {busy === "create" ? <Loader2 className="size-4 animate-spin" /> : <FolderPlus className="size-4" />} Add folder
        </button>
      </form>

      <section>
        <h2 className="mb-1.5 px-1 text-[0.8125rem] font-semibold text-muted">Your folders</h2>
        {own.length ? <ul className="card divide-y divide-line">{own.map(row)}</ul> : <p className="card px-4 py-3 text-sm text-muted">No folders of your own yet.</p>}
        <p className="mt-1.5 px-1 text-xs text-faint">A folder can be deleted once it is empty: move its mail to another folder first (open a mail › Move to).</p>
      </section>

      <section>
        <div className="mb-1.5 flex items-center justify-between px-1">
          <h2 className="text-[0.8125rem] font-semibold text-muted">System folders</h2>
          <button type="button" className="btn-ghost text-[0.8125rem]" disabled={!!busy} onClick={() => void run("reload", { action: "reload" }, "Folder list refreshed")}>
            {busy === "reload" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh from server
          </button>
        </div>
        <ul className="card divide-y divide-line">{system.map(row)}</ul>
      </section>
    </div>
  );
}
