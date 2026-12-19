"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { EyeOff, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { Select } from "../ui/Select";
import { toast } from "../actions/optimistic";

type C = { id: string; name: string | null; phone: string | null; location: string | null; kind: string; notes: string; aiNote: string | null; hidden: boolean };

const save = (id: string, body: Record<string, unknown>) =>
  fetch(`/api/contacts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't save");
  });

/** Customer card: the owner's notes and corrections. Saves as you leave each field. */
export function ContactEditor({ c, canEdit }: { c: C; canEdit: boolean }) {
  const router = useRouter();
  const [ai, setAi] = useState(c.aiNote);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");

  const field = (k: "name" | "phone" | "location" | "notes", v: string) => {
    if ((c[k] ?? "") === v.trim()) return;
    save(c.id, { [k]: v })
      .then(() => {
        setSaved("Saved");
        setTimeout(() => setSaved(""), 1500);
        router.refresh();
      })
      .catch((e) => toast(e.message, { tone: "error" }));
  };

  return (
    <section className="mt-5 rounded-2xl border border-line bg-surface p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-sm font-semibold">Contact details</h2>
        <span className="text-xs text-ok">{saved}</span>
      </div>

      {ai && (
        <p className="mb-3 flex gap-2 rounded-xl bg-accent-soft/60 px-3 py-2 text-[0.8125rem]">
          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span className="flex-1">{ai}</span>
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="ct-name">Name</label>
          <input id="ct-name" defaultValue={c.name ?? ""} disabled={!canEdit} onBlur={(e) => field("name", e.target.value)} className="input" maxLength={160} />
        </div>
        <div>
          <label className="label" htmlFor="ct-phone">Phone / WhatsApp</label>
          <input id="ct-phone" defaultValue={c.phone ?? ""} disabled={!canEdit} onBlur={(e) => field("phone", e.target.value)} className="input" placeholder="+1 …" inputMode="tel" maxLength={40} />
        </div>
        <div>
          <label className="label" htmlFor="ct-loc">City / country</label>
          <input id="ct-loc" defaultValue={c.location ?? ""} disabled={!canEdit} onBlur={(e) => field("location", e.target.value)} className="input" placeholder="e.g. Dallas, USA" maxLength={160} />
        </div>
        <div>
          <label className="label" htmlFor="ct-kind">Type</label>
          <Select
            id="ct-kind"
            defaultValue={c.kind}
            disabled={!canEdit}
            onChange={(v) =>
              save(c.id, { kind: v })
                .then(() => router.refresh())
                .catch((e) => toast(e.message, { tone: "error" }))
            }
            options={[
              { value: "customer", label: "Customer" },
              { value: "vendor", label: "Supplier" },
              { value: "personal", label: "Personal" },
              { value: "other", label: "Other" },
            ]}
          />
        </div>
      </div>
      <div className="mt-3">
        <label className="label" htmlFor="ct-notes">Your notes</label>
        <textarea
          id="ct-notes"
          defaultValue={c.notes}
          disabled={!canEdit}
          onBlur={(e) => field("notes", e.target.value)}
          rows={3}
          className="input resize-y"
          placeholder="e.g. Prefers WhatsApp, US Eastern time, pays by Wise, owns the delivery app v2, wants weekly demos…"
        />
      </div>

      {canEdit && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className="btn-ghost min-h-9 border border-line text-[0.8125rem]"
            onClick={async () => {
              setBusy(true);
              try {
                const r = await fetch(`/api/contacts/${c.id}`, { method: "POST" });
                const j = await r.json();
                if (!r.ok) throw new Error(j.error || "Failed");
                setAi(j.aiNote);
                router.refresh();
              } catch (e) {
                toast((e as Error).message, { tone: "error" });
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Update AI note
          </button>
          <button
            type="button"
            className="btn-ghost min-h-9 border border-line text-[0.8125rem]"
            onClick={() =>
              save(c.id, { hidden: !c.hidden })
                .then(() => {
                  toast(c.hidden ? "Back in the contact list" : "Removed from the contact list (mail stays)");
                  router.refresh();
                })
                .catch((e) => toast(e.message, { tone: "error" }))
            }
          >
            <EyeOff className="size-4" /> {c.hidden ? "Show in contact list" : "Not a contact"}
          </button>
        </div>
      )}
    </section>
  );
}
