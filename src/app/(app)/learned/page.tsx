import { Select } from "@/components/ui/Select";
import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { BookOpenCheck, Check, ChevronLeft, MessageSquare, Moon, PenLine, X } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { addNote, reviewNote } from "./actions";

function CompanySelect({ value, companies }: { value: string | null; companies: { id: string; name: string }[] }) {
  return (
    <Select
      name="companyId"
      defaultValue={value ?? ""}
      className="input w-auto min-w-36 text-[0.8125rem]"
      aria-label="Applies to"
      options={[{ value: "", label: "All companies" }, ...companies.map((c) => ({ value: c.id, label: c.name }))]}
    />
  );
}

const SOURCE: Record<string, [string, typeof Moon]> = { nightly: ["From your edits", Moon], chat: ["From chat", MessageSquare], manual: ["Added by you", PenLine] };

export default async function LearnedPage() {
  await requireOwner();
  const [notes, companies] = await Promise.all([
    db
      .select({ m: schema.agentMemory, company: schema.companies.name })
      .from(schema.agentMemory)
      .leftJoin(schema.companies, eq(schema.companies.id, schema.agentMemory.companyId))
      .orderBy(desc(schema.agentMemory.createdAt))
      .limit(300),
    db.select({ id: schema.companies.id, name: schema.companies.name }).from(schema.companies).orderBy(schema.companies.name),
  ]);
  const proposed = notes.filter((n) => n.m.status === "proposed");
  const approved = notes.filter((n) => n.m.status === "approved");

  return (
    <div className="max-w-3xl space-y-6">
      <Link href="/agent" className="-ml-2 inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" /> Ask AI
      </Link>
      <PageHeader title="What I learned" subtitle="Notes the AI uses when writing replies and answering you. Only approved notes are used — nothing changes until you say yes." />

      <section>
        <h2 className="section-title mb-2 px-1">Waiting for you · {proposed.length}</h2>
        {proposed.length === 0 ? (
          <div className="card">
            <EmptyState icon={BookOpenCheck} title="Nothing to review">Every night I look at how you edited my drafts and suggest notes here.</EmptyState>
          </div>
        ) : (
          <ul className="space-y-3">
            {proposed.map(({ m, company }) => {
              const [src, Icon] = SOURCE[m.source ?? ""] ?? ["Suggested", MessageSquare];
              return (
                <li key={m.id} className="card p-4">
                  <form action={reviewNote} className="space-y-3">
                    <input type="hidden" name="id" value={m.id} />
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <Icon className="size-3.5" /> {src} · {m.createdAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}
                      {company && <span className="chip bg-surface-2">{company}</span>}
                    </div>
                    <textarea name="note" defaultValue={m.note} rows={2} className="input text-[0.9375rem]" aria-label="Note" />
                    {m.evidence && <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs whitespace-pre-wrap text-muted">Why: {m.evidence}</p>}
                    <div className="flex flex-wrap items-center gap-2">
                      <CompanySelect value={m.companyId} companies={companies} />
                      <span className="flex-1" />
                      <button name="decision" value="rejected" className="btn-ghost text-[0.8125rem]">
                        <X className="size-4" /> Not right
                      </button>
                      <button name="decision" value="approved" className="btn text-[0.8125rem]">
                        <Check className="size-4" /> Approve
                      </button>
                    </div>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h2 className="section-title mb-2 px-1">In use · {approved.length}</h2>
        <form action={addNote} className="card mb-3 flex flex-wrap gap-2 p-3">
          <input name="note" placeholder="Add a note, e.g. Always ask which platforms (iOS, Android, web) before quoting" className="input min-w-56 flex-1" aria-label="New note" maxLength={500} />
          <CompanySelect value={null} companies={companies} />
          <button className="btn">Add</button>
        </form>
        {approved.length > 0 && (
          <ul className="card divide-y divide-line overflow-hidden">
            {approved.map(({ m, company }) => (
              <li key={m.id} className="flex items-start gap-3 px-4 py-3">
                <Check className="mt-0.5 size-4 shrink-0 text-ok" />
                <div className="min-w-0 flex-1">
                  <p className="text-[0.875rem]">{m.note}</p>
                  <p className="text-xs text-faint">{company ?? "All companies"}</p>
                </div>
                <form action={reviewNote}>
                  <input type="hidden" name="id" value={m.id} />
                  <button name="decision" value="rejected" className="icon-btn" aria-label="Stop using this note" title="Stop using">
                    <X className="size-4" />
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
