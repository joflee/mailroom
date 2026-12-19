import Link from "next/link";
import { eq } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import { db, schema } from "@/db";
import { requireOwner } from "@/lib/auth/session";
import { PageHeader } from "@/components/PageHeader";
import { ImapForm } from "@/components/ImapForm";

export default async function ImapPage({ searchParams }: PageProps<"/accounts/imap">) {
  await requireOwner();
  const sp = await searchParams;
  const id = typeof sp.id === "string" && /^[0-9a-f-]{36}$/i.test(sp.id) ? sp.id : null;
  const [account] = id ? await db.select().from(schema.accounts).where(eq(schema.accounts.id, id)) : [];
  const profiles = await db.select({ id: schema.companies.id, name: schema.companies.name, kind: schema.companies.kind }).from(schema.companies).orderBy(schema.companies.name);

  return (
    <div className="max-w-2xl">
      <Link href="/accounts" className="-ml-2 inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm text-muted hover:text-fg">
        <ChevronLeft className="size-4" /> Accounts
      </Link>
      <PageHeader
        title={account ? `Edit ${account.email}` : "Connect other email"}
        subtitle="Hostinger, Zoho, GoDaddy, Titan, cPanel or any mailbox with IMAP and SMTP."
      />
      <div className="card p-4 md:p-5">
        <ImapForm
          profiles={profiles}
          initial={account ? { id: account.id, email: account.email, companyId: account.companyId, imap: account.imap } : {}}
        />
      </div>
    </div>
  );
}
