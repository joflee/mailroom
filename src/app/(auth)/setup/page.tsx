import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { AuthForm } from "@/components/AuthForm";
import { setupOwner } from "../actions";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users);
  if (n > 0) redirect("/login");
  return (
    <>
      <h1 className="mb-1 text-xl font-bold tracking-tight">First-time setup</h1>
      <p className="mb-6 text-sm text-muted">Create the owner login. Use the admin e-mail and the setup token from the server&apos;s <code>.env</code>.</p>
      <AuthForm action={setupOwner} submitLabel="Create owner">
        <div>
          <label className="label" htmlFor="name">Name</label>
          <input className="input" id="name" name="name" autoComplete="name" />
        </div>
        <div>
          <label className="label" htmlFor="email">E-mail</label>
          <input className="input" id="email" name="email" type="email" autoComplete="username" required />
        </div>
        <div>
          <label className="label" htmlFor="token">Setup token (SETUP_TOKEN in .env)</label>
          <input className="input" id="token" name="token" type="password" autoComplete="off" required />
        </div>
        <div>
          <label className="label" htmlFor="password">Password (12+ characters)</label>
          <input className="input" id="password" name="password" type="password" autoComplete="new-password" minLength={12} required />
        </div>
      </AuthForm>
    </>
  );
}
