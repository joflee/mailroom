import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import QRCode from "qrcode";
import { db, schema } from "@/db";
import { getUser } from "@/lib/auth/session";
import { totpUri } from "@/lib/auth/password";
import { decrypt } from "@/lib/crypto";
import { AuthForm } from "@/components/AuthForm";
import { confirmTotp } from "../../actions";

export const dynamic = "force-dynamic";

export default async function TotpSetupPage() {
  const user = await getUser();
  if (!user) redirect("/login");
  if (user.totpEnabled) redirect("/");
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
  const secret = decrypt(u.totpSecret!);
  const qr = await QRCode.toDataURL(totpUri(u.email, secret), { margin: 1, width: 220 });

  return (
    <>
      <h1 className="mb-1 text-xl font-bold tracking-tight">Turn on 2-step login</h1>
      <p className="mb-4 text-sm text-muted">
        Scan this with Google Authenticator (or any authenticator app), then type the 6-digit code.
      </p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={qr} alt="Authenticator QR code" width={220} height={220} className="mx-auto mb-3 rounded bg-white p-2" />
      <p className="mb-5 break-all text-center font-mono text-xs text-muted">{secret}</p>
      <AuthForm action={confirmTotp} submitLabel="Confirm code">
        <div>
          <label className="label" htmlFor="code">6-digit code</label>
          <input className="input" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" required />
        </div>
      </AuthForm>
    </>
  );
}
