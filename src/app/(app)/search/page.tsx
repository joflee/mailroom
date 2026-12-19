import { Sparkles, Search } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { filterOptions, listInbox, listLabels } from "@/lib/inbox";
import { Select } from "@/components/ui/Select";
import { isUuid } from "@/lib/api";
import { understandQuery } from "@/lib/ai/smartSearch";
import { aiEnabled } from "@/lib/settings";
import { MailList } from "@/components/mail/MailList";
import { EmptyState } from "@/components/EmptyState";

const EXAMPLES = ["new app leads this week", "Sarah's project mail with attachment", "unpaid invoices from last month", "App Store review mails from yesterday"];
const PLAIN_EXAMPLES = ["invoice", "quotation", "App Store", "AWS"];

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const user = await requireUser();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 200) : "";
  // where to search: "a:<inbox id>", "c:<company id>", "l:<label id>" or everywhere
  const inRaw = typeof sp.in === "string" ? sp.in : "";
  const [kind, scopeId] = inRaw.split(":");
  const scope = isUuid(scopeId) && ["a", "c", "l"].includes(kind) ? { kind, id: scopeId } : null;
  const scopeFilters = scope ? (scope.kind === "a" ? { accountId: scope.id } : scope.kind === "c" ? { companyId: scope.id } : { labelId: scope.id }) : {};
  const [understood, opts, labels, aiOn] = await Promise.all([q ? understandQuery(q) : null, filterOptions(user), listLabels(), aiEnabled()]);
  // the picked inbox wins over anything the AI guessed from the words
  const rows = understood ? await listInbox(user, { view: "all", ...understood.filters, ...(scope ? { accountId: undefined, companyId: undefined, labelId: undefined } : {}), ...scopeFilters, limit: 200 }) : [];
  const scopeName = !scope
    ? null
    : scope.kind === "a"
      ? (() => {
          const a = opts.accounts.find((x) => x.id === scope.id);
          return a ? a.nickname || a.email : "this inbox";
        })()
      : scope.kind === "c"
        ? (opts.companies.find((x) => x.id === scope.id)?.name ?? "this company")
        : (labels.find((x) => x.id === scope.id)?.name ?? "this label");
  const where = [
    { value: "", label: "All inboxes" },
    { group: "Inboxes", options: opts.accounts.map((a) => ({ value: `a:${a.id}`, label: a.nickname || a.email })) },
    ...(opts.companies.length ? [{ group: "Companies", options: opts.companies.map((c) => ({ value: `c:${c.id}`, label: c.name })) }] : []),
    ...(labels.length ? [{ group: "Labels", options: labels.map((l) => ({ value: `l:${l.id}`, label: l.name })) }] : []),
  ];
  const examples = aiOn ? EXAMPLES : PLAIN_EXAMPLES;

  return (
    <div className="mx-auto max-w-3xl">
      <form method="get" className="sticky top-0 z-20 bg-surface/95 px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-3 backdrop-blur md:px-5 md:pt-3.5 md:pr-16">
        <h1 className="mb-1 text-[1.375rem] leading-tight font-bold tracking-tight md:text-[1.25rem]">Smart search</h1>
        <p className="mb-3 text-[0.8125rem] text-muted">{aiOn ? "Ask in plain words." : "Simple word search (AI is off — add the key in Settings for plain-language search)."}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative block flex-1">
            <Sparkles className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-accent" />
            <input
              name="q"
              defaultValue={q}
              aria-label={scopeName ? `Search in ${scopeName}` : "Search mail"}
              placeholder={scopeName ? `Search in ${scopeName}…` : "e.g. new app leads this week with attachment"}
              className="input h-12 rounded-2xl pl-10 text-[0.9375rem]"
              autoFocus
              enterKeyHint="search"
              type="search"
            />
          </label>
          <Select name="in" defaultValue={scope ? `${scope.kind}:${scope.id}` : ""} options={where} aria-label="Search in" autoSubmit className="input h-12 rounded-2xl text-[0.875rem] sm:w-52" />
        </div>
        {understood && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-faint">{understood.usedAi ? "Understood as" : "Searching"}</span>
            {understood.chips.map((c) => (
              <span key={c} className="chip bg-accent-soft text-accent">{c}</span>
            ))}
            {scopeName && <span className="chip bg-surface-2 text-muted">in {scopeName}</span>}
            <span className="text-faint">· {rows.length} found</span>
          </div>
        )}
      </form>
      <div className="px-1 pb-8 md:px-3">
        {understood ? (
          <MailList rows={rows} view="all" flat labels={labels} aiOn={aiOn} hrefFor={(id) => `/m/${id}?view=all`} emptyText={`Nothing found for “${q}”.`} />
        ) : (
          <div>
            <EmptyState icon={Search} title="Find any mail">Search by sender, company, topic or time.</EmptyState>
            <div className="flex flex-wrap justify-center gap-2 px-4">
              {examples.map((e) => (
                <a key={e} href={`/search?q=${encodeURIComponent(e)}`} className="rounded-full border border-line px-3 py-1.5 text-[0.8125rem] text-muted transition hover:bg-surface-2 hover:text-fg">
                  {e}
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
