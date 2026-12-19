import Link from "next/link";
import { sql } from "drizzle-orm";
import { BookOpen, Building2, ChevronRight, Inbox } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { CompanyIcon } from "@/components/company/CompanyIcon";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { AddCompanyForm } from "@/components/company/CompanyForms";

type Card = { id: string; name: string; tone: string; inboxes: number; docs: number; icon: string | null };

function CompanyCard({ c, personal }: { c: Card; personal?: boolean }) {
  return (
    <li>
      <Link href={`/companies/${c.id}`} className="card flex items-center gap-3 p-4 transition hover:-translate-y-px">
        <CompanyIcon id={c.id} name={c.name} hasIcon={!!c.icon} version={c.icon ?? ""} personal={personal} size={44} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{c.name}</div>
          <div className="truncate text-xs text-muted">{c.tone || "Tone not set yet"}</div>
          <div className="mt-1.5 flex gap-3 text-xs text-faint">
            <span className="flex items-center gap-1"><Inbox className="size-3.5" /> {c.inboxes} {c.inboxes === 1 ? "inbox" : "inboxes"}</span>
            <span className="flex items-center gap-1"><BookOpen className="size-3.5" /> {c.docs} {c.docs === 1 ? "document" : "documents"}</span>
          </div>
        </div>
        <ChevronRight className="size-4 text-faint" />
      </Link>
    </li>
  );
}

export default async function CompaniesPage() {
  await requireOwner();
  const comps = await db
    .select({
      id: schema.companies.id,
      name: schema.companies.name,
      kind: schema.companies.kind,
      tone: schema.companies.toneProfile,
      inboxes: sql<number>`(select count(*)::int from accounts a where a.company_id = "companies"."id")`,
      docs: sql<number>`(select count(*)::int from knowledge_files k where k.company_id = "companies"."id")`,
      icon: sql<string | null>`${schema.companies.brand}->>'iconPath'`,
    })
    .from(schema.companies)
    .orderBy(schema.companies.name);
  const personal = comps.filter((c) => c.kind === "personal");
  const business = comps.filter((c) => c.kind === "business");

  return (
    <div className="max-w-3xl">
      <PageHeader title="Companies" subtitle="Your personal profile and each company have their own tone, rules and documents. The AI uses them when writing replies." />
      {personal.length > 0 && (
        <section className="mb-6">
          <h2 className="section-title mb-2 px-1">Personal</h2>
          <ul className="space-y-3">
            {personal.map((c) => (
              <CompanyCard key={c.id} c={c} personal />
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="section-title mb-2 px-1">Companies</h2>
        <div className="mb-3">
          <AddCompanyForm />
        </div>
        {business.length === 0 ? (
          <div className="card">
            <EmptyState icon={Building2} title="No companies yet">Add your first company above.</EmptyState>
          </div>
        ) : (
          <ul className="space-y-3">
            {business.map((c) => (
              <CompanyCard key={c.id} c={c} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
