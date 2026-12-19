/**
 * The Zoho Mail tools this app uses (names and arguments as Zoho's MCP server publishes them).
 * Every tool takes { path_variables, query_params?, body? } and returns the Mail REST API's `data`.
 */
import type { MailFolder } from "@/db/schema";
import type { ZohoMcp } from "./mcp";

export type ZohoListedMail = {
  messageId: string;
  /** epoch ms, as a string */
  receivedTime: string;
  /** "1" = read, "0" = unread */
  status?: string;
  folderId?: string;
  threadId?: string;
  subject?: string;
  fromAddress?: string;
  sender?: string;
  toAddress?: string;
  ccAddress?: string;
  summary?: string;
  hasAttachment?: string;
  size?: string;
};

export const LIST_FIELDS = "messageId,threadId,folderId,receivedTime,status,subject,fromAddress,sender,toAddress,ccAddress,summary,hasAttachment,size";

const acct = (z: ZohoMcp) => ({ accountId: z.zohoAccountId || "me" });

/**
 * Newest first. Without a folderId Zoho lists the incoming folders (Inbox and the Inbox-type
 * Newsletter / Notification folders), not Sent, Spam, Trash, Drafts or Archive.
 */
export async function listMails(z: ZohoMcp, opts: { limit: number; pageToken?: string; folderId?: string }) {
  const r = await z.call<{ messages?: ZohoListedMail[]; nextPageToken?: string }>("ZohoMail_list_mails", {
    path_variables: acct(z),
    query_params: { limit: opts.limit, sortBy: "time", sortOrder: false, fields: LIST_FIELDS, ...(opts.folderId ? { folderId: opts.folderId } : {}), ...(opts.pageToken ? { pageToken: opts.pageToken } : {}) },
  });
  return { messages: (r?.messages ?? []).filter((m) => m?.messageId), nextPageToken: r?.nextPageToken || undefined };
}

/**
 * Mails WITH ATTACHMENTS, newest first, by 1-based offset (the invoice finder pages far back with this).
 * `includeSent` asks Zoho to mix Sent into the folder-less listing; Sent / Archive are also paged by folderId
 * by the caller, so this does not rely on it.
 */
export async function listAttachmentMails(z: ZohoMcp, opts: { start: number; limit: number; folderId?: string; includeSent?: boolean }) {
  const r = await z.call<{ messages?: ZohoListedMail[] } | ZohoListedMail[] | null>("ZohoMail_list_mails", {
    path_variables: acct(z),
    query_params: {
      hasAttachment: true,
      ...(opts.includeSent ? { includeSent: true } : {}),
      limit: opts.limit,
      start: opts.start,
      sortBy: "time",
      sortOrder: false,
      fields: LIST_FIELDS,
      ...(opts.folderId ? { folderId: opts.folderId } : {}),
    },
  });
  const list = Array.isArray(r) ? r : (r?.messages ?? []);
  return list.filter((m) => m?.messageId);
}

/** Zoho's folderType → how the app uses the folder. Inbox-type folders include Zoho's Notification / Newsletter. */
function folderKind(type: string): MailFolder["kind"] {
  switch (type) {
    case "Inbox":
      return "inbox";
    case "Archive":
      return "archive";
    case "Spam":
      return "spam";
    case "Trash":
      return "trash";
    case "Drafts":
    case "Templates":
    case "Snoozed":
    case "Sent":
    case "Outbox":
      return "other";
    default:
      return "custom"; // folders the owner made
  }
}

export async function listFolders(z: ZohoMcp): Promise<MailFolder[]> {
  const r = await z.call<{ folders?: { folderId?: string; folderName?: string; folderType?: string; path?: string }[] }>("ZohoMail_list_folders", {
    path_variables: acct(z),
    query_params: { fields: "folderId,folderName,folderType,path" },
  });
  return (r?.folders ?? [])
    .filter((f) => f.folderId && f.folderName)
    .map((f) => ({ id: String(f.folderId), name: f.path && f.path.split("/").filter(Boolean).length > 1 ? f.path.replace(/^\//, "") : f.folderName!, type: f.folderType ?? "", kind: folderKind(f.folderType ?? "") }));
}

/** The full raw RFC 5322 message (headers, bodies, attachments). */
export async function getOriginal(z: ZohoMcp, messageId: string) {
  const r = await z.call<{ originalContent?: string }>("ZohoMail_get_mail_original", { path_variables: { ...acct(z), messageId } });
  if (typeof r?.originalContent !== "string" || !r.originalContent) throw new Error(`Zoho returned no content for mail ${messageId}`);
  return r.originalContent;
}

/** The signed-in Zoho Mail account (used once when connecting). */
export async function getPrimaryAccount(z: ZohoMcp) {
  const r = await z.call<Record<string, unknown>>("ZohoMail_get_account", { path_variables: { accountId: "me" } });
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const fromList = Array.isArray(r?.emailAddress) ? str((r.emailAddress as { mailId?: string; isPrimary?: boolean }[]).find((e) => e.isPrimary)?.mailId ?? (r.emailAddress as { mailId?: string }[])[0]?.mailId) : null;
  const email = (str(r?.primaryEmailAddress) ?? str(r?.mailboxAddress) ?? str(r?.emailAddress) ?? fromList)?.toLowerCase() ?? null;
  const accountId = str(r?.accountId) ?? (typeof r?.accountId === "number" ? String(r.accountId) : null);
  const displayName = [str(r?.firstName), str(r?.lastName)].filter(Boolean).join(" ") || str(r?.displayName);
  return { email, accountId, displayName };
}

export type ZohoSend = {
  fromAddress: string;
  toAddress: string;
  ccAddress?: string;
  bccAddress?: string;
  subject: string;
  content: string;
  contentType: "html" | "plaintext";
  inReplyTo?: string;
  referencesHeader?: string;
};

export async function sendMail(z: ZohoMcp, mail: ZohoSend) {
  const body = Object.fromEntries(Object.entries({ ...mail, encoding: "UTF-8" }).filter(([, v]) => v !== undefined && v !== ""));
  // never retried: a timeout after Zoho accepted it would send the mail twice
  return z.call<{ messageId?: string | number; mailId?: string } | null>("ZohoMail_send_mail", { path_variables: acct(z), body }, { retry: false });
}

/** Read / unread / archive on Zoho's side (max 250 ids per call). */
export async function bulkAction(z: ZohoMcp, kind: "read" | "unread" | "archive", messageIds: string[]) {
  const tool = kind === "read" ? "ZohoMail_mark_mails_as_read" : kind === "unread" ? "ZohoMail_mark_mails_as_unread" : "ZohoMail_archive_mails";
  for (let i = 0; i < messageIds.length; i += 250) {
    await z.call(tool, { path_variables: acct(z), body: { messageIds: messageIds.slice(i, i + 250) } });
  }
}
