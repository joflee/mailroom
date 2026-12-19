"use client";

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Check, Cpu, Loader2, RefreshCw, Sparkles, Trash2, Undo2, X } from "lucide-react";
import { toast } from "@/components/actions/optimistic";
import { api } from "./shared";

/** Small async button: spinner while busy, error in a toast, refresh after. */
function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast(done);
      startTransition(() => router.refresh());
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally {
      setBusy(null);
    }
  };
  return { busy, run, router };
}

const patchInvoice = (id: string, body: Record<string, unknown>) => api(`/api/billing/invoices/${id}`, { method: "PATCH", json: body });

/** Review → open (confirm), not an invoice (void), or bring a void one back. */
export function InvoiceStatusButtons({ id, status, compact = false }: { id: string; status: string; compact?: boolean }) {
  const { busy, run } = useRun();
  const cls = compact ? "inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-[0.8125rem] font-medium" : "";
  if (status === "void")
    return (
      <button type="button" className={compact ? `${cls} bg-fill` : "btn-ghost"} disabled={!!busy} onClick={() => run("open", () => patchInvoice(id, { status: "open" }), "Restored")}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Undo2 className="size-4" />} Restore
      </button>
    );
  return (
    <>
      {status === "review" && (
        <button type="button" className={compact ? `${cls} bg-accent-fill text-accent-fg` : "btn"} disabled={!!busy} onClick={() => run("confirm", () => patchInvoice(id, { status: "open" }), "Invoice confirmed")}>
          {busy === "confirm" ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Confirm
        </button>
      )}
      <button
        type="button"
        className={compact ? `${cls} bg-fill text-muted` : "btn-ghost"}
        disabled={!!busy}
        title={status === "review" ? "Not an invoice" : "Void this invoice"}
        onClick={() => run("void", () => patchInvoice(id, { status: "void" }), status === "review" ? "Marked as not an invoice" : "Invoice voided")}
      >
        {busy === "void" ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />} {status === "review" ? "Not an invoice" : "Void"}
      </button>
    </>
  );
}

export function DeleteInvoice({ id }: { id: string }) {
  const { busy, run, router } = useRun();
  return (
    <button
      type="button"
      className="btn-ghost text-danger"
      disabled={!!busy}
      onClick={() => {
        if (!confirm("Delete this invoice? Its payment links are removed too.")) return;
        run("del", async () => {
          await api(`/api/billing/invoices/${id}`, { method: "DELETE" });
          router.push("/billing?tab=invoices");
        });
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete
    </button>
  );
}

/**
 * Confirm / reject a suggested invoice ↔ payment match (or unlink a confirmed one).
 * fx = the payment is in another currency: confirming asks how much of the invoice it settles.
 */
export function MatchButtons({ id, status, fx }: { id: string; status: string; fx?: { currency: string; suggested: string } }) {
  const { busy, run } = useRun();
  const act = (action: "confirm" | "reject") => {
    let amount: string | undefined;
    if (action === "confirm" && fx) {
      const v = window.prompt(`This payment is in another currency. How much of the invoice does it settle, in ${fx.currency}?`, fx.suggested);
      if (v == null || !v.trim()) return;
      amount = v.trim();
    }
    run(action, () => api(`/api/billing/matches/${id}`, { method: "PATCH", json: { action, amount } }), action === "confirm" ? "Payment linked" : status === "confirmed" ? "Unlinked" : "Rejected");
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      {status === "suggested" && (
        <button
          type="button"
          className="inline-flex min-h-9 items-center gap-1 rounded-full bg-accent-fill px-3 text-[0.8125rem] font-medium text-accent-fg disabled:opacity-50"
          disabled={!!busy}
          onClick={() => act("confirm")}
        >
          {busy === "confirm" ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} Yes
        </button>
      )}
      <button
        type="button"
        className="inline-flex size-9 items-center justify-center rounded-full text-muted hover:bg-fill hover:text-fg disabled:opacity-50"
        disabled={!!busy}
        onClick={() => act("reject")}
        aria-label={status === "confirmed" ? "Unlink this payment" : "Not this payment"}
        title={status === "confirmed" ? "Unlink" : "Not a match"}
      >
        {busy === "reject" ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />}
      </button>
    </span>
  );
}

/** Match invoices with bank lines now (instead of waiting for the background run). */
export function RunMatching({ companyId }: { companyId?: string }) {
  const { busy, run } = useRun();
  return (
    <button
      type="button"
      className="btn-ghost"
      disabled={!!busy}
      onClick={() =>
        run("run", async () => {
          const r = await api<{ confirmed?: number; suggested?: number }>("/api/billing/match-run?now=1", { json: { companyId } });
          const parts = [r.confirmed ? `${r.confirmed} linked` : "", r.suggested ? `${r.suggested} to check` : ""].filter(Boolean);
          toast(parts.length ? `Matching done: ${parts.join(", ")}` : "Matching done. Nothing new found.");
        })
      }
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Run matching
    </button>
  );
}

/** Who read the invoice: "Read on this computer" (local rules, no AI) or "Read by AI". Nothing for typed / other sources. */
export function SourceChip({ source, compact = false }: { source: string; compact?: boolean }) {
  if (source !== "rules" && source !== "ai") return null;
  const local = source === "rules";
  return (
    <span className={`chip ${local ? "bg-(--cat-quiet-bg) text-muted" : "bg-accent-soft text-accent"} ${compact ? "text-[0.6875rem]" : ""}`} title={local ? "Read without AI: check the number, dates and tax" : undefined}>
      {local ? <Cpu className="size-3" /> : <Sparkles className="size-3" />} {local ? "Read on this computer" : "Read by AI"}
    </span>
  );
}

/** Invoice read on this computer: let the AI read it again and fill what's still empty (never the owner's edits). */
export function ReadWithAi({ id }: { id: string }) {
  const { busy, run } = useRun();
  return (
    <button
      type="button"
      className="btn-ghost"
      disabled={!!busy}
      title="The AI reads the file again and fills the empty fields. Fields already filled stay as they are."
      onClick={() =>
        run("ai", async () => {
          const r = await api<{ filled?: string[] }>(`/api/billing/invoices/${id}/read-ai`, { method: "POST" });
          toast(r.filled?.length ? `The AI filled ${r.filled.length} empty field${r.filled.length === 1 ? "" : "s"}` : "The AI read it — nothing empty to fill");
        })
      }
    >
      {busy === "ai" ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} {busy === "ai" ? "Reading…" : "Read with AI"}
    </button>
  );
}
