/** Common hosts. Users can still edit every field ("Other / custom"). */
export type ImapPreset = { key: string; name: string; imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; help?: string };

export const IMAP_PRESETS: ImapPreset[] = [
  { key: "hostinger", name: "Hostinger", imapHost: "imap.hostinger.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.hostinger.com", smtpPort: 465, smtpSecure: true, help: "Use the mailbox password from hPanel → Emails." },
  { key: "zoho-in", name: "Zoho Mail (India, zoho.in)", imapHost: "imap.zoho.in", imapPort: 993, imapSecure: true, smtpHost: "smtp.zoho.in", smtpPort: 465, smtpSecure: true, help: "Turn on IMAP in Zoho Mail settings. With 2-step login, create an app-specific password." },
  { key: "zoho-com", name: "Zoho Mail (zoho.com)", imapHost: "imap.zoho.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.zoho.com", smtpPort: 465, smtpSecure: true, help: "Turn on IMAP in Zoho Mail settings. With 2-step login, create an app-specific password." },
  { key: "godaddy", name: "GoDaddy (Workspace email)", imapHost: "imap.secureserver.net", imapPort: 993, imapSecure: true, smtpHost: "smtpout.secureserver.net", smtpPort: 465, smtpSecure: true },
  { key: "titan", name: "Titan Mail", imapHost: "imap.titan.email", imapPort: 993, imapSecure: true, smtpHost: "smtp.titan.email", smtpPort: 465, smtpSecure: true },
  { key: "yahoo", name: "Yahoo Mail", imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpSecure: true, help: "Yahoo needs an app password (Account security → Generate app password)." },
  // iCloud Mail (icloud.com / me.com / mac.com and custom domains on iCloud+). SMTP is STARTTLS on 587.
  { key: "icloud", name: "iCloud Mail (Apple)", imapHost: "imap.mail.me.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false, help: "Use your full iCloud address as the username and an app-specific password (account.apple.com → Sign-In and Security → App-Specific Passwords), not your Apple ID password." },
  { key: "custom", name: "Other / cPanel / custom", imapHost: "", imapPort: 993, imapSecure: true, smtpHost: "", smtpPort: 465, smtpSecure: true, help: "Find these in your host's email settings (often mail.yourdomain.com)." },
];
