import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import type { Account } from "@/db/schema";
import { decrypt } from "@/lib/crypto";

export type ImapSettings = NonNullable<Account["imap"]>;

export class ImapAuthError extends Error {}

export function imapClient(s: ImapSettings, password: string) {
  return new ImapFlow({
    host: s.imapHost,
    port: s.imapPort,
    secure: s.imapSecure,
    auth: { user: s.username, pass: password },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
  });
}

export function smtpTransport(s: ImapSettings, password: string) {
  return nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpSecure,
    auth: { user: s.username, pass: password },
    connectionTimeout: 20_000,
  });
}

export function accountImap(account: Account) {
  if (account.provider !== "imap" || !account.imap || !account.passwordEnc) throw new Error(`${account.email} is not an IMAP account`);
  return { settings: account.imap, password: decrypt(account.passwordEnc) };
}

const isAuthFail = (err: unknown) => {
  const e = err as { authenticationFailed?: boolean; responseCode?: number | string; code?: string; message?: string };
  return !!e?.authenticationFailed || e?.code === "EAUTH" || /auth|login|credentials|password/i.test(e?.message ?? "");
};

/** Logs in to IMAP and SMTP without changing anything. Returns a plain-language error or null. */
export async function testConnection(s: ImapSettings, password: string): Promise<string | null> {
  const client = imapClient(s, password);
  try {
    await client.connect();
    await client.logout();
  } catch (err) {
    if (isAuthFail(err)) return "IMAP login failed — check the e-mail/username and password (some providers need an app password).";
    return `Could not reach the IMAP server ${s.imapHost}:${s.imapPort} (${(err as Error).message.slice(0, 120)}).`;
  }
  try {
    await smtpTransport(s, password).verify();
  } catch (err) {
    if (isAuthFail(err)) return "Reading works, but SMTP (sending) login failed — check the SMTP settings or password.";
    return `Reading works, but the SMTP server ${s.smtpHost}:${s.smtpPort} did not answer (${(err as Error).message.slice(0, 120)}).`;
  }
  return null;
}

export { isAuthFail };
