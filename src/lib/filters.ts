import { CATEGORIES, VIEWS, type Category, type InboxFilters, type View } from "@/lib/inbox";

export const STATUSES = ["new", "assigned", "replied"] as const;
type SP = Record<string, string | string[] | undefined>;

export function parseFilters(sp: SP): InboxFilters & { view: View } {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
  const accountId = uuid(one("account"));
  const folder = one("folder");
  const older = one("older") ? new Date(one("older")!) : undefined;
  return {
    view: (VIEWS as readonly string[]).includes(one("view") ?? "") ? (one("view") as View) : "important",
    category: (CATEGORIES as readonly string[]).includes(one("category") ?? "") ? (one("category") as Category) : undefined,
    status: (STATUSES as readonly string[]).includes(one("status") ?? "") ? (one("status") as (typeof STATUSES)[number]) : undefined,
    accountId,
    // a provider folder id (Zoho: digits) — only meaningful inside one inbox
    folder: accountId && folder && /^[\w.:-]{1,64}$/.test(folder) ? folder : undefined,
    companyId: uuid(one("company")),
    q: one("q")?.trim().slice(0, 100) || undefined,
    labelId: uuid(one("label")),
    // list paging cursor (?older=<ISO time>)
    olderThan: older && !Number.isNaN(older.getTime()) ? older : undefined,
  };
}

/** Query string for the current list, so opening a mail keeps the list (and filters) beside it. */
export function filterQuery(f: InboxFilters & { view: View }, patch: Record<string, string | undefined> = {}) {
  const p = new URLSearchParams();
  const merged: Record<string, string | undefined> = {
    view: f.view === "important" ? undefined : f.view,
    category: f.category,
    status: f.status,
    account: f.accountId,
    company: f.companyId,
    q: f.q,
    label: f.labelId,
    folder: f.folder,
    older: f.olderThan?.toISOString(),
    ...patch,
  };
  for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}
