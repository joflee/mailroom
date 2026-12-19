import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/db";
import { PageHeader } from "@/components/PageHeader";
import { SignatureManager } from "@/components/profile/SignatureManager";
import { getSignature, signatureCompanies, signatureImages } from "@/lib/signatures";

export const metadata = { title: "Signatures" };

/** Your e-mail signatures: one per company you write from, plus Personal. */
export default async function SignaturesPage({ searchParams }: PageProps<"/signatures">) {
  const me = await requireUser();
  const sp = await searchParams;
  const [u] = await db.select({ photo: schema.users.photoPath, socials: schema.users.socials }).from(schema.users).where(eq(schema.users.id, me.id));
  const comps = await signatureCompanies(me);
  const rows = await Promise.all(
    comps.map(async (c) => {
      const [full] = await db.select({ brand: schema.companies.brand }).from(schema.companies).where(eq(schema.companies.id, c.id));
      const s = await getSignature(me.id, c.id);
      const preview = s ? (await signatureImages(me.id, c.id, "preview")).apply(s.html).html : "";
      return { ...c, hasLogo: !!full?.brand?.logoPath, details: { tagline: full?.brand?.tagline ?? "", address: full?.brand?.address ?? "", font: full?.brand?.font ?? "", whatsapp: full?.brand?.whatsapp ?? "", instagram: full?.brand?.instagram ?? "", facebook: full?.brand?.facebook ?? "", linkedin: full?.brand?.linkedin ?? "", pinterest: full?.brand?.pinterest ?? "", youtube: full?.brand?.youtube ?? "" }, signer: { name: full?.brand?.signerName ?? "", title: full?.brand?.signerTitle ?? "", phone: full?.brand?.signerPhone ?? "" }, saved: s ? { ...s, preview } : null };
    }),
  );

  return (
    <div className="max-w-5xl">
      <div className="md:pr-12">
        <PageHeader title="Signatures" subtitle="One for each company you write from, and one for personal mail. Saved once, added under every mail (untick “Signature” on a mail to leave it out)." />
      </div>
      {rows.length ? (
        <SignatureManager rows={rows} hasPhoto={!!u?.photo} socials={u?.socials ?? {}} initial={typeof sp.c === "string" ? sp.c : undefined} isOwner={me.role === "owner"} myName={me.name ?? ""} />
      ) : (
        <p className="card p-5 text-sm text-muted">No company is linked to your inboxes yet.</p>
      )}
    </div>
  );
}
