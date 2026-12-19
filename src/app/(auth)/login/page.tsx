import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { AuthForm } from "@/components/AuthForm";
import { login } from "../actions";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users);
  if (n === 0) redirect("/setup");
  return (
    <>
      <h1 className="mb-1 text-xl font-bold tracking-tight">Welcome back</h1>
      <p className="mb-6 text-sm text-muted">Log in to your inbox.</p>
      <AuthForm action={login} submitLabel="Log in">
        {next && <input type="hidden" name="next" value={next} />}
        <div>
          <label className="label" htmlFor="email">E-mail</label>
          <input className="input" id="email" name="email" type="email" autoComplete="username" required />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input className="input" id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <div>
          <label className="label" htmlFor="code">6-digit code from authenticator app</label>
          <input className="input" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" />
        </div>
      </AuthForm>
    </>
  );
}
