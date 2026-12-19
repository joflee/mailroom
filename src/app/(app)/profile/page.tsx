import { desc, eq } from "drizzle-orm";
import { ChevronRight, ShieldCheck, Signature } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/db";
import { PageHeader } from "@/components/PageHeader";
import { PasswordForm, PhotoPicker, ProfileFields } from "@/components/profile/ProfileBits";
import { formatFull } from "@/components/labels";
import Link from "next/link";
import { getSignature, signatureCompanies } from "@/lib/signatures";

export const metadata = { title: "Profile" };

/** Your own profile: photo, name, contact details, password and recent sign-ins. */
export default async function ProfilePage() {
  const me = await requireUser();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, me.id));
  const signins = await db
    .select({ at: schema.loginAttempts.createdAt, ip: schema.loginAttempts.ip, ok: schema.loginAttempts.success })
    .from(schema.loginAttempts)
    .where(eq(schema.loginAttempts.email, u.email))
    .orderBy(desc(schema.loginAttempts.createdAt))
    .limit(6);
  // signatures live on their own page; here only how many are set up
  const comps = await signatureCompanies(me);
  const have = (await Promise.all(comps.map((c) => getSignature(me.id, c.id)))).filter(Boolean).length;

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-10 md:px-8 md:pt-5">
      <div className="md:pr-12">
        <PageHeader title="Profile" subtitle="How you appear in the app, and how you sign in." />
      </div>

      <section className="card space-y-4 p-4 md:p-5">
        <PhotoPicker name={u.name} email={u.email} photo={me.photo} />
        <ProfileFields name={u.name ?? ""} phone={u.phone ?? ""} jobTitle={u.jobTitle ?? ""} />
        <div className="grid gap-3 border-t border-line pt-4 text-sm sm:grid-cols-2">
          <div>
            <p className="label">Sign-in e-mail</p>
            <p className="truncate">{u.email}</p>
          </div>
          <div>
            <p className="label">Role</p>
            <p>{u.role === "owner" ? "Owner (full access)" : "Staff"}</p>
          </div>
          <div>
            <p className="label">Member since</p>
            <p>{formatFull(u.createdAt)}</p>
          </div>
        </div>
      </section>

      <Link href="/signatures" className="card flex items-center gap-3 p-4 transition hover:bg-surface-2 md:p-5" id="signatures">
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Signature className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold">E-mail signatures</span>
          <span className="block text-sm text-muted">
            {have} of {comps.length} in use{have < comps.length ? ". AI can design the rest from your profile." : "."}
          </span>
        </span>
        <ChevronRight className="size-5 text-faint" />
      </Link>

      <section className="card p-4 md:p-5">
        <h2 className="text-base font-semibold">Password</h2>
        <p className="mt-0.5 mb-3 text-sm text-muted">{u.passwordChangedAt ? `Last changed ${formatFull(u.passwordChangedAt)}.` : "Never changed since the account was made."}</p>
        <PasswordForm />
      </section>

      <section className="card p-4 md:p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ShieldCheck className={`size-4 ${u.totpEnabled ? "text-ok" : "text-danger"}`} /> Two-step login
        </h2>
        <p className="mt-0.5 text-sm text-muted">
          {u.totpEnabled ? "On. Every sign-in asks for the 6-digit code from your authenticator app." : "Off. Turn it on from the sign-in page."}
        </p>
        {signins.length > 0 && (
          <>
            <h3 className="mt-4 mb-1 text-sm font-semibold">Recent sign-ins</h3>
            <ul className="divide-y divide-line text-sm">
              {signins.map((s, i) => (
                <li key={i} className="flex items-center gap-3 py-2">
                  <span className={`size-2 shrink-0 rounded-full ${s.ok ? "bg-ok" : "bg-danger"}`} />
                  <span className="flex-1">{formatFull(s.at)}</span>
                  <span className="text-xs text-faint tabular-nums">{s.ip ?? ""}</span>
                  <span className={`text-xs ${s.ok ? "text-muted" : "font-medium text-danger"}`}>{s.ok ? "Signed in" : "Wrong password"}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-faint">A sign-in you don&apos;t recognise? Change your password above.</p>
          </>
        )}
      </section>
    </div>
  );
}
