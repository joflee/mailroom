import Link from "next/link";
import { eq } from "drizzle-orm";
import {
  Download,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  Sparkles,
  Users,
} from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth/session";
import { listContacts, type ContactSort } from "@/lib/contacts";
import { Avatar } from "@/components/Avatar";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { AutoSubmitSelect } from "@/components/AutoSubmitSelect";
import { avatarColors, formatWhen } from "@/components/labels";
import { refreshContactsNow } from "./actions";

const KINDS = [
  { key: "", label: "Everyone" },
  { key: "customer", label: "Customers" },
  { key: "vendor", label: "Suppliers" },
  { key: "personal", label: "Personal" },
] as const;
const KIND_CHIP: Record<string, string> = {
  customer: "bg-(--cat-lead-bg) text-(--cat-lead)",
  vendor: "bg-(--cat-billing-bg) text-(--cat-billing)",
  personal: "bg-(--cat-personal-bg) text-(--cat-personal)",
  other: "bg-(--cat-quiet-bg) text-(--cat-quiet)",
};
const KIND_LABEL: Record<string, string> = {
  customer: "Customer",
  vendor: "Supplier",
  personal: "Personal",
  other: "Other",
};

/** Contact list built from mail, company by company: name, address, phone, place, what we did, notes. */
export default async function ContactsPage({
  searchParams,
}: PageProps<"/contacts">) {
  const user = await requireUser();
  const sp = await searchParams;
  const one = (k: string) =>
    typeof sp[k] === "string" ? (sp[k] as string) : "";
  const companyId = /^[0-9a-f-]{36}$/i.test(one("company"))
    ? one("company")
    : undefined;
  const kind = one("kind");
  const q = one("q");
  const sort = (
    ["recent", "name", "mails", "oldest"].includes(one("sort"))
      ? one("sort")
      : "recent"
  ) as ContactSort;

  const companies = (
    await db
      .select({
        id: schema.companies.id,
        name: schema.companies.name,
        kind: schema.companies.kind,
      })
      .from(schema.companies)
      .orderBy(schema.companies.name)
  ).filter((c) => user.role === "owner" || c.kind !== "personal");
  const rows = await listContacts(user, { companyId, kind, q, sort });
  const coName = new Map(companies.map((c) => [c.id, c.name]));
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const all = {
      company: companyId,
      kind,
      q,
      sort: sort === "recent" ? undefined : sort,
      ...patch,
    };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const [{ n: total }] = (await db
    .$count(schema.contacts, eq(schema.contacts.hidden, false))
    .then((n) => [{ n }])) as { n: number }[];

  return (
    <div className="mx-auto max-w-5xl px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <div className="md:pr-12">
        <PageHeader
          title="Contacts"
          subtitle={`${rows.length} shown · built from your mail, company by company`}
          action={
            <div className="flex gap-2">
              <a
                href={`/api/contacts/export${qs({})}`}
                className="btn-ghost border border-line text-[0.8125rem]"
              >
                <Download className="size-4" />{" "}
                <span className="hidden sm:inline">Export</span>
              </a>
              {user.role === "owner" && (
                <form action={refreshContactsNow}>
                  <button
                    className="btn-ghost border border-line text-[0.8125rem]"
                    title="Rebuild from mail now (it also runs every 30 minutes)"
                  >
                    <RefreshCw className="size-4" />{" "}
                    <span className="hidden sm:inline">Update</span>
                  </button>
                </form>
              )}
            </div>
          }
        />
      </div>

      {/* company tabs */}
      <nav
        aria-label="Company"
        className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden"
      >
        {[{ id: "", name: "All companies" }, ...companies].map((c) => {
          const active = (companyId ?? "") === c.id;
          return (
            <Link
              key={c.id || "all"}
              href={`/contacts${qs({ company: c.id || undefined })}`}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[0.8125rem] whitespace-nowrap ${active ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line text-muted hover:text-fg"}`}
            >
              {c.id && (
                <span
                  className="size-2 rounded-full"
                  style={{ background: avatarColors(c.name).fg }}
                />
              )}
              {c.name}
            </Link>
          );
        })}
      </nav>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form className="relative min-w-48 flex-1" action="/contacts">
          {companyId && (
            <input type="hidden" name="company" value={companyId} />
          )}
          {kind && <input type="hidden" name="kind" value={kind} />}
          {sort !== "recent" && (
            <input type="hidden" name="sort" value={sort} />
          )}
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <input
            name="q"
            defaultValue={q}
            placeholder="Name, email, phone, city, note…"
            aria-label="Search contacts"
            className="input pl-9"
            type="search"
          />
        </form>
        <div
          role="tablist"
          aria-label="Type"
          className="flex rounded-[10px] bg-fill p-0.5 text-[0.8125rem]"
        >
          {KINDS.map((k) => (
            <Link
              key={k.key}
              role="tab"
              aria-selected={kind === k.key}
              href={`/contacts${qs({ kind: k.key || undefined })}`}
              className={`inline-flex h-9 items-center rounded-lg px-3 font-medium whitespace-nowrap ${kind === k.key ? "bg-surface text-fg shadow-[0_1px_3px_rgb(0_0_0/0.12),0_0_0_0.5px_rgb(0_0_0/0.04)]" : "text-muted hover:text-fg"}`}
            >
              {k.label}
            </Link>
          ))}
        </div>
        <form action="/contacts">
          {companyId && (
            <input type="hidden" name="company" value={companyId} />
          )}
          {kind && <input type="hidden" name="kind" value={kind} />}
          {q && <input type="hidden" name="q" value={q} />}
          <AutoSubmitSelect
            name="sort"
            defaultValue={sort}
            aria-label="Sort"
            options={[
              { value: "recent", label: "Latest mail first" },
              { value: "name", label: "Name A–Z" },
              { value: "mails", label: "Most mail" },
              { value: "oldest", label: "Oldest customers" },
            ]}
          />
        </form>
      </div>

      {rows.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Users}
            title={total ? "No one matches" : "No contacts yet"}
          >
            {total
              ? "Try another company, type or search."
              : "Contacts are collected from your mail every 30 minutes."}
          </EmptyState>
        </div>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {rows.map((c) => (
            <li key={c.id}>
              <Link
                href={`/contact?email=${encodeURIComponent(c.email)}`}
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 px-3 py-3 transition hover:bg-surface-2 md:grid-cols-[auto_minmax(0,14rem)_minmax(0,1fr)_7rem] md:items-center"
              >
                <Avatar name={c.name} email={c.email} size={36} />
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[0.875rem] font-semibold">
                      {c.name || c.email}
                    </span>
                    <span className={`chip shrink-0 ${KIND_CHIP[c.kind]}`}>
                      {KIND_LABEL[c.kind]}
                    </span>
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {c.name ? c.email : ""}
                  </span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-faint">
                    {c.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="size-3" /> {c.phone}
                      </span>
                    )}
                    {c.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="size-3" /> {c.location}
                      </span>
                    )}
                  </span>
                </span>
                <span className="col-start-2 min-w-0 text-[0.8125rem] md:col-start-auto">
                  {c.notes ? (
                    <span className="line-clamp-2 text-fg">{c.notes}</span>
                  ) : c.aiNote ? (
                    <span className="line-clamp-2 text-muted">
                      <Sparkles className="mr-1 inline size-3 text-accent" />
                      {c.aiNote}
                    </span>
                  ) : (
                    <span className="line-clamp-1 text-faint">
                      {c.lastSubject}
                    </span>
                  )}
                  <span className="mt-1 flex flex-wrap gap-1">
                    {c.companyIds
                      .map((i) => coName.get(i))
                      .filter(Boolean)
                      .map((n) => (
                        <span
                          key={n}
                          className="chip bg-(--cat-quiet-bg) text-muted"
                        >
                          <span
                            className="size-1.5 rounded-full"
                            style={{ background: avatarColors(n!).fg }}
                          />
                          {n}
                        </span>
                      ))}
                  </span>
                </span>
                <span className="col-start-2 text-xs text-faint tabular-nums md:col-start-auto md:text-right">
                  {c.lastAt ? formatWhen(c.lastAt) : ""}
                  <span className="block">
                    {c.mailCount + c.sentCount}{" "}
                    {c.mailCount + c.sentCount === 1 ? "mail" : "mails"}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
