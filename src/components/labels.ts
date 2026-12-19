export const CATEGORY_LABEL: Record<string, string> = {
  lead: "Lead",
  order: "Project", // an existing client project (key stays "order" in the database)
  inquiry: "Inquiry",
  support: "Support",
  vendor_billing: "Billing",
  personal: "Personal",
  promotion: "Promotion",
  spam: "Spam",
  other: "Other",
};

export const CATEGORY_PLURAL: Record<string, [string, string]> = {
  lead: ["lead", "leads"],
  order: ["project update", "project updates"],
  inquiry: ["inquiry", "inquiries"],
  support: ["support", "support"],
};

/** Chip colours come from theme tokens (globals.css --cat-*), so light and dark both work. */
export const CATEGORY_CLASS: Record<string, string> = {
  lead: "bg-(--cat-lead-bg) text-(--cat-lead)",
  order: "bg-(--cat-order-bg) text-(--cat-order)",
  inquiry: "bg-(--cat-inquiry-bg) text-(--cat-inquiry)",
  support: "bg-(--cat-support-bg) text-(--cat-support)",
  vendor_billing: "bg-(--cat-billing-bg) text-(--cat-billing)",
  personal: "bg-(--cat-personal-bg) text-(--cat-personal)",
  promotion: "bg-(--cat-quiet-bg) text-(--cat-quiet)",
  spam: "bg-(--cat-quiet-bg) text-(--cat-quiet)",
  other: "bg-(--cat-quiet-bg) text-(--cat-quiet)",
};

export const PRIORITY_LABEL: Record<string, string> = { urgent: "Urgent", today: "Reply today", later: "Later" };
export const URGENT_CLASS = "bg-danger-soft text-danger";

/** Categories that count as real work for "Reply today". */
export const WORK_CATS = ["lead", "order", "inquiry", "support"];
const DAY = 86_400_000;

/**
 * the Priority card. Urgent, or work due today, that is still waiting: not replied, not marked Done, and not
 * stale (Reply today: read and over 3 days old; Urgent: over 7 days old). A new mail in the thread brings it back.
 */
export function inPriority(r: { priority: string | null; category: string | null; status: string | null; isRead: boolean; receivedAt: Date }, now = Date.now()) {
  if (r.status === "replied" || r.status === "closed") return false;
  const age = now - new Date(r.receivedAt).getTime();
  if (r.priority === "urgent") return age <= 7 * DAY;
  if (r.priority === "today" && WORK_CATS.includes(r.category ?? "")) return !(r.isRead && age > 3 * DAY);
  return false;
}

const TZ = "Asia/Kolkata";
const dayKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
/** True when d falls in an earlier (or later) calendar year than now, in India time. */
const otherYear = (d: Date) => dayKey(d).slice(0, 4) !== dayKey(new Date()).slice(0, 4);

/** "11:20 pm" today, "Yesterday", weekday this week, "12 Nov" this year, else "12 Nov 2024". Always in India time. */
export function formatWhen(d: Date) {
  const now = new Date();
  if (dayKey(d) === dayKey(now)) return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: TZ });
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString("en-IN", { weekday: "short", timeZone: TZ });
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(otherYear(d) && { year: "numeric" }), timeZone: TZ });
}

/** "26 Nov, 11:55 pm" this year, "26 Nov 2024, 11:55 pm" otherwise, in India time. */
export function formatFull(d: Date) {
  return d.toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", ...(otherYear(d) && { year: "numeric" }), hour: "numeric", minute: "2-digit" });
}

/** The background sorter only AI-sorts incoming mail this recent (older mail stays unsorted on purpose, to save AI cost). */
export const SORT_WINDOW_DAYS = 90;
/** True when unsorted mail of this date will still be sorted, i.e. "Sorting…" is honest. */
export const willBeSorted = (receivedAt: Date) => Date.now() - new Date(receivedAt).getTime() < SORT_WINDOW_DAYS * 86_400_000;

/** True when a date is still ahead (snoozes, schedules). */
export const isFuture = (d: Date | null | undefined) => !!d && d.getTime() > Date.now();

/** A Date n days back from now. */
export const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

export const TODAY_CLASS = "bg-warn-bg text-warn-fg";

export function dayBucket(d: Date): "Today" | "Yesterday" | "This week" | "Earlier" {
  const now = new Date();
  if (dayKey(d) === dayKey(now)) return "Today";
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  if (now.getTime() - d.getTime() < 7 * 86_400_000) return "This week";
  return "Earlier";
}

// ---------- avatars ----------
const AVATAR_COLORS = [
  ["#ffe0e6", "#b4234a"],
  ["#ffe9d6", "#b25a07"],
  ["#fff3c4", "#8a6a00"],
  ["#dcf5e3", "#18794a"],
  ["#d9f1f7", "#0f6a83"],
  ["#e0e7ff", "#3b43b8"],
  ["#efe3ff", "#7034c4"],
  ["#fde2f3", "#a8247a"],
] as const;

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function avatarColors(key: string) {
  const [bg, fg] = AVATAR_COLORS[hash(key.toLowerCase()) % AVATAR_COLORS.length];
  return { bg, fg };
}

export function initials(name: string | null | undefined, email?: string | null) {
  const src = (name || email || "?").replace(/["']/g, "").trim();
  const parts = src.split(/[\s._@-]+/).filter(Boolean);
  if (parts.length >= 2 && name) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

/** `"Sarah K" <s@x.com>, b@y.com` → `Sarah K, b@y.com` (names when we have them). */
export function shortAddress(list: string | null | undefined) {
  return (list ?? "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((p) => {
      const m = p.trim().match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
      return m ? m[1].trim() || m[2] : p.trim();
    })
    .filter(Boolean)
    .join(", ");
}
