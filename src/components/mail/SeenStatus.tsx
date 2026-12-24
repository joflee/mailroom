import { CircleHelp, Eye, EyeOff, Reply } from "lucide-react";
import type { Receipt } from "@/lib/receipts";
import { formatFull } from "../labels";

export function ago(d: Date) {
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

const LOOK = {
  seen: { icon: Eye, chip: "bg-ok-soft text-ok", text: "text-ok" },
  maybe: { icon: CircleHelp, chip: "bg-surface-2 text-muted", text: "text-faint" },
  replied: { icon: Reply, chip: "bg-ok-soft text-ok", text: "text-ok" },
  unseen: { icon: EyeOff, chip: "bg-surface-2 text-muted", text: "text-faint" },
} as const;

function label(r: Receipt) {
  if (r.state === "seen") return `Seen${r.count > 1 ? ` ${r.count}×` : ""}${r.at ? ` · ${ago(r.at)}` : ""}`;
  if (r.state === "maybe") return "Maybe seen";
  return r.state === "replied" ? "Replied" : "Not seen yet";
}

function hint(r: Receipt) {
  if (r.state === "seen") return r.firstAt ? `First opened ${formatFull(r.firstAt)}` : "Opened";
  if (r.state === "maybe") return `Loaded by Apple Mail${r.at ? ` ${formatFull(r.at)}` : ""}. Apple loads mail by itself, so this is no proof that it was read.`;
  return r.state === "replied" ? "They wrote back after this mail" : "Not opened yet, or their mail app blocks images";
}

/** Read status of a mail we sent. compact: icon only (lists), with the words for screen readers and on hover. */
export function SeenStatus({ r, compact = false, prefix = "" }: { r: Receipt; compact?: boolean; prefix?: string }) {
  const { icon: Icon, chip, text } = LOOK[r.state];
  if (compact)
    return (
      <span className={`inline-flex shrink-0 items-center ${text}`} title={`${prefix}${label(r)}. ${hint(r)}`}>
        <Icon className="size-3.5" aria-hidden />
        <span className="sr-only">{`${prefix}${label(r)}. `}</span>
      </span>
    );
  return (
    <span className={`chip ${chip}`} title={hint(r)}>
      <Icon className="size-3" aria-hidden /> {prefix}
      {label(r)}
    </span>
  );
}
