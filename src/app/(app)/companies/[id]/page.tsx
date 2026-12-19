import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { BookOpen, ChevronLeft, FileText, Landmark, Palette, SlidersHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { CompanyIcon } from "@/components/company/CompanyIcon";
import { CompanyDetailsForm } from "@/components/company/CompanyForms";
import { KnowledgeFiles } from "@/components/company/KnowledgeFiles";
import { QuickFiles } from "@/components/QuickFiles";
import { BrandForm } from "@/components/company/BrandForm";
import { deleteCompany } from "../actions";
import { DeleteCompany } from "@/components/company/DeleteCompany";
import { BillingProfileForm } from "@/components/company/BillingProfileForm";

const TABS = ["details", "branding", "billing", "knowledge", "files"] as const;
type Tab = (typeof TABS)[number];

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card p-4 md:p-5" role="tabpanel" aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      {hint && <p className="mt-0.5 mb-4 text-sm text-muted">{hint}</p>}
      {!hint && <div className="mb-4" />}
      {children}
    </section>
  );
}

export default async function CompanyPage({ params, searchParams }: PageProps<"/companies/[id]">) {
  await requireOwner();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, id));
  if (!c) notFound();
  const personal = c.kind === "personal";
  const requested = typeof sp.tab === "string" && (TABS as readonly string[]).includes(sp.tab) ? (sp.tab as Tab) : "details";
  const tab: Tab = personal && (requested === "branding" || requested === "billing") ? "details" : requested;

  const [docs, quick, inboxes] = await Promise.all([
    db.select().from(schema.knowledgeFiles).where(eq(schema.knowledgeFiles.companyId, id)).orderBy(schema.knowledgeFiles.createdAt),
    db.select({ id: schema.quickFiles.id, label: schema.quickFiles.label, size: schema.quickFiles.size }).from(schema.quickFiles).where(eq(schema.quickFiles.companyId, id)).orderBy(schema.quickFiles.label),
    db.select({ id: schema.accounts.id, email: schema.accounts.email }).from(schema.accounts).where(eq(schema.accounts.companyId, id)),
  ]);

  return (
    <div className="max-w-3xl space-y-4">
      <Link href="/companies" className="-ml-2 inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" /> Companies
      </Link>
      <header className="flex items-center gap-3">
        <CompanyIcon id={c.id} name={c.name} hasIcon={!!c.brand.iconPath} version={c.brand.iconPath ?? ""} personal={personal} size={52} />
        <div className="min-w-0">
          <h1 className="truncate text-[1.625rem] leading-tight font-bold tracking-tight">{c.name}</h1>
          <p className="text-sm text-muted">
            {inboxes.length ? inboxes.map((a) => a.email).join(", ") : `No inbox linked yet — pick “${c.name}” for an inbox on the Accounts page`}
          </p>
        </div>
      </header>

      <nav role="tablist" aria-label="Company sections" className="sticky top-[env(safe-area-inset-top,0px)] z-10 -mx-4 flex gap-1 overflow-x-auto border-b border-line bg-surface/95 px-4 backdrop-blur md:-mx-8 md:px-8 [&::-webkit-scrollbar]:hidden">
        {(
          [
            ["details", "Details", SlidersHorizontal, null],
            ...(!personal
              ? ([
                  ["branding", "Branding", Palette, null],
                  ["billing", "Billing", Landmark, null],
                ] as const)
              : []),
            ["knowledge", "Knowledge", BookOpen, docs.length],
            ["files", "Quick files", FileText, quick.length],
          ] as [Tab, string, LucideIcon, number | null][]
        ).map(([key, label, Icon, n]) => (
          <Link
            key={key}
            href={`/companies/${c.id}?tab=${key}`}
            role="tab"
            aria-selected={tab === key}
            scroll={false}
            className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-3 text-sm font-medium transition ${
              tab === key ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <Icon className="size-4" />
            {label}
            {n ? <span className="rounded-full bg-surface-2 px-1.5 text-xs text-muted">{n}</span> : null}
          </Link>
        ))}
      </nav>

      {tab === "details" && <Section
        title="Details"
        hint={personal ? "How the AI should write for you personally. Personal inboxes are hidden from staff." : "How replies for this company should sound, and what they must never say."}
      >
        <CompanyDetailsForm c={c} personal={personal} />
      </Section>}

      {tab === "branding" && (
        <Section title="Branding" hint="Logo, colours and contact details for branded (HTML) replies. The AI also uses the contact details when they fit.">
          <BrandForm companyId={c.id} brand={c.brand} hasLogo={!!c.brand.logoPath} hasIcon={!!c.brand.iconPath} />
        </Section>
      )}

      {tab === "billing" && (
        <Section title="Billing" hint="Legal and tax details. Billing uses them to tell invoices you sent from bills you received, and to read bank statements.">
          <BillingProfileForm companyId={c.id} profile={c.billing ?? {}} />
        </Section>
      )}

      {tab === "knowledge" && <Section
        title="Knowledge"
        hint={personal ? "Notes the AI reads before personal replies: your addresses, family details you're happy to share, subscriptions list, preferences." : "Documents the AI reads before every reply: price lists, FAQs, product details, terms. Not sent to customers."}
      >
        <KnowledgeFiles
          companyId={c.id}
          files={docs.map((d) => ({ id: d.id, label: d.label, filename: d.filename, chars: d.content.length, preview: d.content.slice(0, 1500) }))}
        />
      </Section>}

      {tab === "files" && <Section title="Quick files" hint="Files you send to customers often (catalog, rate list, company profile). Attach to any reply with one tap.">
        <QuickFiles companyId={c.id} files={quick} />
      </Section>}

      {tab === "details" && !personal && (
        <section className="rounded-2xl border border-danger/30 p-4 md:p-5" aria-label="Delete company">
          <h2 className="text-base font-semibold text-danger">Delete company</h2>
          <p className="mt-0.5 mb-4 text-sm text-muted">Removes this company with its documents and quick files. Its inboxes stay connected, just without a company. Mail is not deleted.</p>
          <DeleteCompany id={c.id} name={c.name} action={deleteCompany} />
          {sp.error === "confirm" && (
            <p className="mt-2 flex items-center gap-1.5 text-sm text-danger" role="alert">
              <TriangleAlert className="size-4" /> The name didn&apos;t match, so nothing was deleted.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
