"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Clock3, Loader2 } from "lucide-react";

/** "Remind again in 3 days" / "Stop reminding" — the row disappears at once. */
export function FollowUpActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "later" | "dismiss">(null);
  const [gone, setGone] = useState(false);
  async function act(action: "later" | "dismiss") {
    setBusy(action);
    const res = await fetch(`/api/followups/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, days: 3 }) }).catch(() => null);
    setBusy(null);
    if (res?.ok) {
      setGone(true);
      router.refresh();
    }
  }
  if (gone) return <span className="text-xs text-faint">Updated</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      <button className="btn-ghost min-h-9 text-[0.8125rem]" disabled={busy !== null} onClick={() => act("later")}>
        {busy === "later" ? <Loader2 className="size-4 animate-spin" /> : <Clock3 className="size-4" />} In 3 days
      </button>
      <button className="btn-ghost min-h-9 text-[0.8125rem]" disabled={busy !== null} onClick={() => act("dismiss")}>
        {busy === "dismiss" ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Stop reminding
      </button>
    </div>
  );
}
