import {
  pgTable,
  pgEnum,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  bigint,
  jsonb,
  real,
  numeric,
  date,
  vector,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------- enums ----------
export const userRole = pgEnum("user_role", ["owner", "staff"]);
export const profileKind = pgEnum("profile_kind", ["business", "personal"]);
export const mailProvider = pgEnum("mail_provider", ["gmail", "imap", "zoho_mcp"]);

/** A provider folder (Zoho Mail today). `kind`: how the app treats it. */
export type MailFolder = { id: string; name: string; type: string; kind: "inbox" | "archive" | "custom" | "spam" | "trash" | "other" };

/**
 * Zoho Mail over Zoho's hosted MCP server (free plan: no IMAP/SMTP). The app calls the MCP tools
 * directly (no AI). OAuth per the MCP spec: dynamic client registration + PKCE, refresh token kept here.
 */
export type ZohoConfig = {
  /** https://<name>.zohomcp.<dc> — stable; the /mcp/<key>/message path changes when tools are edited */
  server: string;
  /** current MCP endpoint (re-read from the server's OAuth metadata when Zoho rotates it) */
  resource: string;
  clientId: string;
  tokenEndpoint: string;
  /** Zoho Mail accountId (numeric string) */
  zohoAccountId: string;
  refreshTokenEnc: string;
  accessTokenEnc?: string;
  /** epoch ms */
  accessExpiresAt?: number;
};
export const accountStatus = pgEnum("account_status", ["ok", "reconnect_needed", "error"]);
export const category = pgEnum("category", [
  "lead",
  "order",
  "inquiry",
  "support",
  "vendor_billing",
  "personal",
  "promotion",
  "spam",
  "other",
]);
export const priority = pgEnum("priority", ["urgent", "today", "later"]);
export const draftStatus = pgEnum("draft_status", ["draft", "scheduled", "sending", "sent", "discarded"]);
export const hideScope = pgEnum("hide_scope", ["sender", "domain", "category_pattern"]);
export const templateKind = pgEnum("template_kind", [
  "payment_received",
  "order_confirmed",
  "shipped",
  "quotation",
  "thank_you",
  "custom",
]);
export const threadState = pgEnum("thread_state", ["new", "assigned", "replied", "closed"]);
export const mcpScope = pgEnum("mcp_scope", ["read", "draft", "send", "manage"]);
export const memoryStatus = pgEnum("memory_status", ["proposed", "approved", "rejected"]);

const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").defaultNow().notNull();

// ---------- app users ----------
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name"),
  role: userRole("role").notNull().default("staff"),
  passwordHash: text("password_hash").notNull(),
  totpSecret: text("totp_secret"), // encrypted with TOKEN_ENCRYPTION_KEY
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  // profile
  photoPath: text("photo_path"),
  photoUpdatedAt: ts("photo_updated_at"),
  phone: text("phone"),
  jobTitle: text("job_title"),
  /** personal profile links shown in the signature card (https URLs) */
  socials: jsonb("socials").$type<PersonalLinks>(),
  passwordChangedAt: ts("password_changed_at"),
  createdAt: createdAt(),
});

export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    ip: text("ip"),
    success: boolean("success").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("login_attempts_email_idx").on(t.email, t.createdAt), index("login_attempts_ip_idx").on(t.ip, t.createdAt)],
);

// ---------- companies ----------
/** Branding used for HTML (branded) e-mails and given to the AI as company facts. */
export type PersonalLinks = { linkedin?: string; facebook?: string; instagram?: string; x?: string };
export const PERSONAL_LINK_KEYS = ["linkedin", "facebook", "instagram", "x"] as const;
export type Brand = {
  logoPath?: string; // FILES_DIR-relative
  logoMime?: string;
  /** square icon for lists / avatars (the wide logo goes in mails) */
  iconPath?: string;
  iconMime?: string;
  primaryColor?: string;
  accentColor?: string;
  font?: string;
  tagline?: string;
  website?: string;
  phone?: string;
  whatsapp?: string;
  address?: string;
  instagram?: string;
  facebook?: string;
  linkedin?: string;
  pinterest?: string;
  youtube?: string;
  footerNote?: string;
  /** the company's authorised person: signs replies and the signature card */
  signerName?: string;
  signerTitle?: string;
  signerPhone?: string;
  /** Read status for this company's outgoing mail (default on). */
  trackOpens?: boolean;
};
/** Legal / tax identity of a company, for Billing. Amounts are always kept in the invoice's own currency. */
export type BillingProfile = {
  legalName?: string;
  entityType?: "llc" | "llp" | "proprietorship" | "pvt_ltd" | "partnership" | "other";
  /** ISO 3166-1 alpha-2, e.g. "US", "IN" */
  country?: string;
  /** ISO 4217, e.g. "USD", "INR" */
  baseCurrency?: string;
  /** India: GSTIN (15 chars) */
  gstin?: string;
  /** India: PAN (firm PAN for LLP; proprietor's PAN for a proprietorship) */
  pan?: string;
  /** US: EIN */
  ein?: string;
  /** Indian state code / US state, for IGST vs CGST+SGST */
  state?: string;
  address?: string;
  /** first month of the financial year, 1-12 (India: 4, US calendar year: 1) */
  fyStartMonth?: number;
  /** extra names this company appears under on invoices / bank narrations (trade names, old names) */
  aliases?: string[];
};
export const companies = pgTable("companies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** "personal" = the owner's own profile: personal inboxes attach here; hidden from staff. */
  kind: profileKind("kind").notNull().default("business"),
  toneProfile: text("tone_profile").notNull().default(""),
  policies: text("policies").notNull().default(""),
  hardRules: text("hard_rules").notNull().default(""),
  signatureHtml: text("signature_html").notNull().default(""),
  brand: jsonb("brand").$type<Brand>().notNull().default({}),
  /** legal / tax identity used by Billing (entity type, country, currency, GSTIN/PAN/EIN…) */
  billing: jsonb("billing").$type<BillingProfile>().notNull().default({}),
  createdAt: createdAt(),
});

// ---------- connected Google accounts ----------
export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  displayName: text("display_name"),
  /** Owner's own name for this inbox, e.g. "Acme Sales" (shown instead of the address). */
  nickname: text("nickname"),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
  /** other companies this inbox also receives mail for (e.g. one shared address for an LLC and an LLP) — Billing searches it for them too */
  alsoCompanyIds: uuid("also_company_ids").array().notNull().default(sql`'{}'::uuid[]`),
  isPersonal: boolean("is_personal").notNull().default(false),
  provider: mailProvider("provider").notNull().default("gmail"),
  refreshTokenEnc: text("refresh_token_enc"), // Gmail only
  // IMAP/SMTP (Hostinger, Zoho, GoDaddy, cPanel…): password AES-GCM encrypted
  imap: jsonb("imap").$type<{ preset: string; username: string; imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; sentFolder?: string }>(),
  passwordEnc: text("password_enc"),
  imapUidValidity: bigint("imap_uid_validity", { mode: "bigint" }),
  imapLastUid: bigint("imap_last_uid", { mode: "bigint" }),
  zoho: jsonb("zoho").$type<ZohoConfig>(),
  /** newest Zoho receivedTime (epoch ms) already synced */
  zohoCursor: bigint("zoho_cursor", { mode: "number" }),
  /** the provider's folders (Zoho: Inbox, Notification, Newsletter, Archive, own folders…) */
  folders: jsonb("folders").$type<MailFolder[]>(),
  foldersCheckedAt: ts("folders_checked_at"),
  historyId: bigint("history_id", { mode: "bigint" }),
  watchExpiry: ts("watch_expiry"),
  status: accountStatus("status").notNull().default("ok"),
  lastError: text("last_error"),
  lastSyncedAt: ts("last_synced_at"),
  backfillDoneAt: ts("backfill_done_at"),
  /** Phone/desktop notifications for this inbox: important (urgent, leads, orders) | all | off. */
  notify: text("notify").$type<"important" | "all" | "off">().notNull().default("important"),
  /** Position in the sidebar (owner drags to reorder); ties fall back to the address. */
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: createdAt(),
});

// ---------- mail ----------
export const threads = pgTable(
  "threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    gmailThreadId: text("gmail_thread_id").notNull(),
    subject: text("subject"),
    lastMessageAt: ts("last_message_at"),
    /** Newest incoming message of this thread (kept by storeMessage) — the inbox lists these. */
    lastIncomingId: uuid("last_incoming_id"),
    messageCount: integer("message_count").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("threads_account_gmail_uq").on(t.accountId, t.gmailThreadId), index("threads_last_incoming_idx").on(t.lastIncomingId)],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    gmailId: text("gmail_id").notNull(),
    rfcMessageId: text("rfc_message_id"),
    referencesHeader: text("references_header"),
    replyTo: text("reply_to"),
    fromName: text("from_name"),
    fromEmail: text("from_email"),
    to: text("to"),
    cc: text("cc"),
    subject: text("subject"),
    snippet: text("snippet"),
    bodyText: text("body_text"),
    bodyHtml: text("body_html"),
    receivedAt: ts("received_at").notNull(),
    labels: text("labels").array().notNull().default([]),
    /** provider folder id (Zoho folderId); null for Gmail / IMAP */
    folder: text("folder"),
    isOutgoing: boolean("is_outgoing").notNull().default(false),
    isRead: boolean("is_read").notNull().default(false),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    // from a sender you blocked ("Never show"): out of every list, Promotions too; still in search
    blocked: boolean("blocked").notNull().default(false),
    /** List-Unsubscribe / List-Unsubscribe-Post headers (newsletters) — for one-tap unsubscribe */
    listUnsubscribe: text("list_unsubscribe"),
    listUnsubscribePost: text("list_unsubscribe_post"),
    /** "harvest" = old mail collected by the invoice finder: never AI-sorted, never notified */
    source: text("source").$type<"harvest">(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("messages_account_gmail_uq").on(t.accountId, t.gmailId),
    index("messages_received_idx").on(t.receivedAt),
    index("messages_thread_recv_idx").on(t.threadId, t.receivedAt),
    index("messages_folder_idx").on(t.accountId, t.folder).where(sql`${t.folder} is not null`),
    index("messages_unread_idx").on(t.accountId).where(sql`not ${t.isRead} and not ${t.isOutgoing} and not ${t.hidden}`),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id")
    .notNull()
    .references(() => messages.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  mime: text("mime"),
  size: integer("size"),
  gmailAttachmentId: text("gmail_attachment_id"),
  cachedPath: text("cached_path"),
  },
  (t) => [index("attachments_message_idx").on(t.messageId)],
);

export const classifications = pgTable("classifications", {
  messageId: uuid("message_id")
    .primaryKey()
    .references(() => messages.id, { onDelete: "cascade" }),
  category: category("category").notNull(),
  priority: priority("priority").notNull(),
  summaryOneLine: text("summary_one_line").notNull(),
  model: text("model").notNull(),
  confidence: real("confidence"),
  createdAt: createdAt(),
});

export const threadStatus = pgTable("thread_status", {
  threadId: uuid("thread_id")
    .primaryKey()
    .references(() => threads.id, { onDelete: "cascade" }),
  status: threadState("status").notNull().default("new"),
  assigneeUserId: uuid("assignee_user_id").references(() => users.id, { onDelete: "set null" }),
  pinned: boolean("pinned").notNull().default(false),
  snoozedUntil: ts("snoozed_until"),
  updatedAt: ts("updated_at").defaultNow().notNull(),
}, (t) => [index("thread_status_snoozed_idx").on(t.snoozedUntil).where(sql`${t.snoozedUntil} is not null`)]);

/** App labels (not Gmail labels): name + colour, optionally tied to one company. */
export const labels = pgTable("labels", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  color: text("color").notNull().default("blue"),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
});

export const threadLabels = pgTable(
  "thread_labels",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    labelId: uuid("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("thread_labels_uq").on(t.threadId, t.labelId)],
);

// ---------- phase 2+ (tables created now so migrations stay linear) ----------
export const drafts = pgTable(
  "drafts",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The mail being replied to; null for a brand-new mail (Compose). */
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
  /** Sending account for a new mail (replies use the account of messageId). */
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  bccAddr: text("bcc_addr"),
  instruction: text("instruction"),
  toAddr: text("to_addr"),
  ccAddr: text("cc_addr"),
  subject: text("subject"),
  draftText: text("draft_text"),
  draftHtml: text("draft_html"),
  templateId: uuid("template_id"),
  finalSentText: text("final_sent_text"),
  status: draftStatus("status").notNull().default("draft"),
  model: text("model"),
  sentGmailId: text("sent_gmail_id"),
  scheduledAt: ts("scheduled_at"),
  branded: boolean("branded").notNull().default(false),
  /** add the sender's signature card (when they have one for this company) */
  withSignature: boolean("with_signature").notNull().default(true),
  /** formatted / HTML body written in the composer (sent as the HTML part; draftText is the plain-text twin) */
  bodyHtml: text("body_html"),
  sendError: text("send_error"),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  sentAt: ts("sent_at"),
  /** "Remind me if no reply": when to check; state waiting → due (nudged) / replied / dismissed. */
  followUpAt: ts("follow_up_at"),
  followUpState: text("follow_up_state"),
  },
  (t) => [
    index("drafts_msg_status_idx").on(t.messageId, t.status),
    index("drafts_user_status_idx").on(t.createdByUserId, t.status),
    index("drafts_sched_idx").on(t.scheduledAt).where(sql`${t.status} = 'scheduled'`),
    index("drafts_follow_up_idx").on(t.followUpAt).where(sql`${t.followUpState} is not null`),
  ],
);

export const sentExamples = pgTable("sent_examples", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
  instruction: text("instruction"),
  incomingText: text("incoming_text").notNull(),
  finalReply: text("final_reply").notNull(),
  embedding: vector("embedding", { dimensions: 1024 }),
  createdAt: createdAt(),
});

export const hideRules = pgTable("hide_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  scope: hideScope("scope").notNull(),
  value: text("value").notNull(),
  // quiet = goes to Promotions (unsubscribe / mute); block = never shown
  mode: text("mode").notNull().default("quiet"),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  createdFromMessageId: uuid("created_from_message_id").references(() => messages.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const templates = pgTable("templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  kind: templateKind("kind").notNull(),
  name: text("name").notNull(),
  mjml: text("mjml").notNull(),
  variables: jsonb("variables").$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
});

export const quickFiles = pgTable("quick_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  path: text("path").notNull(),
  filename: text("filename"),
  mime: text("mime"),
  size: integer("size").notNull().default(0),
  createdAt: createdAt(),
});

/** Documents the AI reads when writing replies for a company (price list, FAQ, policies, product details). */
export const knowledgeFiles = pgTable("knowledge_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id")
    .notNull()
    .references(() => companies.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  filename: text("filename").notNull(),
  mime: text("mime"),
  size: integer("size").notNull(),
  path: text("path").notNull(),
  content: text("content").notNull(),
  createdAt: createdAt(),
});

export const agentMemory = pgTable("agent_memory", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").references(() => companies.id, { onDelete: "cascade" }),
  note: text("note").notNull(),
  source: text("source"), // chat | nightly | manual
  /** Why it was proposed (the edits or chat that led to it). */
  evidence: text("evidence"),
  status: memoryStatus("status").notNull().default("proposed"),
  reviewedAt: ts("reviewed_at"),
  createdAt: createdAt(),
});

export const agentChat = pgTable(
  "agent_chat",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  /** One chat thread; "New chat" starts another. */
  conversationId: uuid("conversation_id"),
  role: text("role").notNull(),
  content: jsonb("content").notNull(),
  createdAt: createdAt(),
  },
  (t) => [index("agent_chat_conv_idx").on(t.conversationId, t.createdAt)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    target: text("target"),
    details: jsonb("details"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt)],
);

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
});

/** Files attached to an outgoing reply, kept in FILES_DIR until it is sent. */
export const draftAttachments = pgTable("draft_attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  draftId: uuid("draft_id")
    .notNull()
    .references(() => drafts.id, { onDelete: "cascade" }),
  source: text("source").notNull(), // upload | quick_file | forward
  filename: text("filename").notNull(),
  mime: text("mime"),
  size: integer("size").notNull(),
  path: text("path"), // upload / quick file on disk
  attachmentId: uuid("attachment_id").references(() => attachments.id, { onDelete: "set null" }), // forward
  createdAt: createdAt(),
});

/** Tokens that let an AI agent (Claude, Cursor, Codex…) use the mail over MCP. Only a hash is stored. */
export const mcpTokens = pgTable("mcp_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  agent: text("agent").notNull(),
  scope: mcpScope("scope").notNull().default("draft"),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  lastUsedAt: ts("last_used_at"),
  revokedAt: ts("revoked_at"),
  /** OAuth tokens: the access token expires (null = a manual token, or one issued before expiry existed) */
  expiresAt: ts("expires_at"),
  /** OAuth refresh token (sha-256), rotated on every use; the previous one is kept to spot reuse */
  refreshHash: text("refresh_hash").unique(),
  prevRefreshHash: text("prev_refresh_hash"),
  refreshRotatedAt: ts("refresh_rotated_at"),
  refreshExpiresAt: ts("refresh_expires_at"),
  /** sha-256 of the OAuth client_id the token was issued to (refresh must come from the same client) */
  clientHash: text("client_hash"),
  createdAt: createdAt(),
});

/** OAuth authorization codes already exchanged (single use); rows past expiresAt can be deleted. */
export const oauthUsedCodes = pgTable("oauth_used_codes", {
  jti: text("jti").primaryKey(),
  expiresAt: ts("expires_at").notNull(),
});

/** App settings editable from the Settings page. Secret values are AES-GCM encrypted. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: ts("updated_at").defaultNow().notNull(),
});

/** Read status for mail sent from the app: a 1×1 image per sent mail; each load is an "open". */
export const mailOpens = pgTable(
  "mail_opens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => drafts.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    recipient: text("recipient"),
    subject: text("subject"),
    sentAt: ts("sent_at").defaultNow().notNull(),
    openCount: integer("open_count").notNull().default(0),
    firstOpenedAt: ts("first_opened_at"),
    lastOpenedAt: ts("last_opened_at"),
    /** "gmail" | "yahoo" | "apple" | "outlook" | null */
    lastClient: text("last_client"),
    /** Apple Mail Privacy Protection loaded the image by itself: delivered, but no proof that it was read */
    autoLoadedAt: ts("auto_loaded_at"),
  },
  (t) => [index("mail_opens_draft_idx").on(t.draftId)],
);

export type User = typeof users.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type Message = typeof messages.$inferSelect;

/** AI overview of a long conversation or of everything with one customer; rebuilt when new mail arrives. */
export const aiOverviews = pgTable(
  "ai_overviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<"thread" | "contact">().notNull(),
    /** thread id, or the customer's lower-case address */
    key: text("key").notNull(),
    /** how many messages it was built from (stale when the count changes) */
    messageCount: integer("message_count").notNull(),
    data: jsonb("data").$type<{ summary: string; keyPoints: string[]; status: string; nextStep: string; replyInstruction: string; openQuestions: string[] }>().notNull(),
    model: text("model").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ai_overviews_kind_key_uq").on(t.kind, t.key)],
);

/**
 * Contact list, built from mail (people who wrote in, people we wrote to) — one row per address,
 * tagged with the companies they deal with. Owner notes and edited fields are never overwritten.
 */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    name: text("name"),
    phone: text("phone"),
    location: text("location"),
    kind: text("kind").$type<"customer" | "vendor" | "personal" | "other">().notNull().default("other"),
    companyIds: uuid("company_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** owner's own notes about this person */
    notes: text("notes").notNull().default(""),
    /** AI line: what they asked / bought / where it stands */
    aiNote: text("ai_note"),
    aiAt: ts("ai_at"),
    /** owner changed name / phone / location / kind by hand: keep them */
    edited: boolean("edited").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    mailCount: integer("mail_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    firstAt: ts("first_at"),
    lastAt: ts("last_at"),
    lastSubject: text("last_subject"),
    lastMessageId: uuid("last_message_id"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("contacts_last_idx").on(t.lastAt), index("contacts_company_idx").using("gin", t.companyIds)],
);

/** Things the owner has to do, found in mail by AI ("fix the 404 pages Google reported") or added by hand. */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    /** why / what the mail says (short) */
    details: text("details"),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "set null" }),
    due: text("due"), // YYYY-MM-DD
    status: text("status").$type<"open" | "done" | "dismissed">().notNull().default("open"),
    source: text("source").$type<"ai" | "manual">().notNull().default("ai"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    doneAt: ts("done_at"),
    /** "ai" when a later mail proved it was done (receipt, "payment confirmed", "shipped") */
    doneBy: text("done_by").$type<"user" | "ai">(),
    /** the proof, a few words quoted from that mail */
    doneNote: text("done_note"),
    doneMessageId: uuid("done_message_id").references(() => messages.id, { onDelete: "set null" }),
  },
  (t) => [index("tasks_status_idx").on(t.status, t.due), uniqueIndex("tasks_message_title_uq").on(t.messageId, t.title)],
);

/** A person's e-mail signature for one company (Personal included): designed HTML card + plain-text twin. */
export const signatures = pgTable(
  "signatures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    html: text("html").notNull(),
    text: text("text").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("signatures_user_company_idx").on(t.userId, t.companyId)],
);

// ---------- billing ----------
/** One bank (or card / wallet / payment gateway) account belonging to a company. */
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    /** owner's name for it, e.g. "HDFC Current" */
    name: text("name").notNull(),
    bankName: text("bank_name"),
    /** last 4 digits only, never the full number */
    accountLast4: text("account_last4"),
    currency: text("currency").notNull().default("INR"),
    kind: text("kind").$type<"bank" | "card" | "wallet" | "gateway">().notNull().default("bank"),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("bank_accounts_company_idx").on(t.companyId)],
);

/** An uploaded bank statement file; the worker parses it into bank_transactions. */
export const bankStatements = pgTable(
  "bank_statements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankAccountId: uuid("bank_account_id").notNull().references(() => bankAccounts.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    mime: text("mime"),
    size: integer("size").notNull().default(0),
    /** FILES_DIR-relative */
    path: text("path").notNull(),
    status: text("status").$type<"queued" | "parsing" | "parsed" | "failed">().notNull().default("queued"),
    error: text("error"),
    /** how the rows were read: "csv" (column mapping) | "ai" */
    parser: text("parser"),
    periodFrom: date("period_from", { mode: "string" }),
    periodTo: date("period_to", { mode: "string" }),
    txnCount: integer("txn_count").notNull().default(0),
    /** rows skipped because they were already imported from an overlapping statement */
    duplicateCount: integer("duplicate_count").notNull().default(0),
    uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    parsedAt: ts("parsed_at"),
  },
  (t) => [index("bank_statements_account_idx").on(t.bankAccountId, t.createdAt)],
);

/** One line of a bank statement. amount > 0 = money in (credit), < 0 = money out (debit). */
export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankAccountId: uuid("bank_account_id").notNull().references(() => bankAccounts.id, { onDelete: "cascade" }),
    statementId: uuid("statement_id").references(() => bankStatements.id, { onDelete: "set null" }),
    txnDate: date("txn_date", { mode: "string" }).notNull(),
    valueDate: date("value_date", { mode: "string" }),
    description: text("description").notNull(),
    /** cheque no. / UTR / reference from the statement */
    reference: text("reference"),
    amount: numeric("amount", { precision: 16, scale: 2, mode: "string" }).notNull(),
    balance: numeric("balance", { precision: 16, scale: 2, mode: "string" }),
    currency: text("currency").notNull(),
    /** counterparty guessed from the narration ("AMAZON WEB SERVICES", "RAJ TEXTILES") */
    counterparty: text("counterparty"),
    /** sha256 of account + date + amount + normalised description + per-day sequence: re-uploads don't duplicate */
    dedupeHash: text("dedupe_hash").notNull(),
    /** owner marked it as not needing an invoice (transfer between own accounts, salary, tax, bank charges…) */
    ignored: boolean("ignored").notNull().default(false),
    ignoreReason: text("ignore_reason"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bank_txn_dedupe_uq").on(t.bankAccountId, t.dedupeHash),
    index("bank_txn_account_date_idx").on(t.bankAccountId, t.txnDate),
  ],
);

/**
 * An invoice the company received (a bill to pay: direction "received") or sent (to be paid: "sent").
 * Created from a mail (AI reads the body and the PDF), uploaded, or typed in.
 */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    direction: text("direction").$type<"received" | "sent">().notNull(),
    /** review = found by AI, waiting for the owner; open = confirmed, not fully paid */
    status: text("status").$type<"review" | "open" | "partial" | "paid" | "void">().notNull().default("review"),
    invoiceNumber: text("invoice_number"),
    counterpartyName: text("counterparty_name"),
    counterpartyEmail: text("counterparty_email"),
    /** their GSTIN / VAT / EIN */
    counterpartyTaxId: text("counterparty_tax_id"),
    issueDate: date("issue_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    currency: text("currency").notNull(),
    subtotal: numeric("subtotal", { precision: 16, scale: 2, mode: "string" }),
    taxTotal: numeric("tax_total", { precision: 16, scale: 2, mode: "string" }),
    total: numeric("total", { precision: 16, scale: 2, mode: "string" }).notNull(),
    /** sum of confirmed matches (kept by recomputeInvoicePaid) */
    paidAmount: numeric("paid_amount", { precision: 16, scale: 2, mode: "string" }).notNull().default("0"),
    /** e.g. { cgst: "90.00", sgst: "90.00" } or { igst: "180.00" } or { vat: "…" } */
    taxBreakdown: jsonb("tax_breakdown").$type<Record<string, string>>(),
    /** TDS deducted by the payer (India), expected short-payment */
    tdsAmount: numeric("tds_amount", { precision: 16, scale: 2, mode: "string" }),
    description: text("description"),
    category: text("category"),
    notes: text("notes"),
    /** rules = read locally without AI (pdftotext / OCR + invoice rules) */
    source: text("source").$type<"ai" | "rules" | "mail" | "upload" | "manual">().notNull().default("manual"),
    aiConfidence: real("ai_confidence"),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
    attachmentId: uuid("attachment_id").references(() => attachments.id, { onDelete: "set null" }),
    /** an uploaded copy (FILES_DIR-relative) when not from a mail attachment */
    filePath: text("file_path"),
    fileName: text("file_name"),
    fileMime: text("file_mime"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("invoices_company_idx").on(t.companyId, t.direction, t.status),
    index("invoices_message_idx").on(t.messageId),
    index("invoices_due_idx").on(t.dueDate),
  ],
);

/** Link between an invoice and a bank transaction that pays it (many-to-many: part payments, one payment for many invoices). */
export const invoiceMatches = pgTable(
  "invoice_matches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id").notNull().references(() => bankTransactions.id, { onDelete: "cascade" }),
    /** amount of this transaction applied to this invoice, in the invoice currency (positive) */
    amount: numeric("amount", { precision: 16, scale: 2, mode: "string" }).notNull(),
    status: text("status").$type<"suggested" | "confirmed" | "rejected">().notNull().default("suggested"),
    /** 0..1 */
    score: real("score").notNull().default(0),
    reason: text("reason"),
    matchedBy: text("matched_by").$type<"auto" | "ai" | "user">().notNull().default("auto"),
    confirmedByUserId: uuid("confirmed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invoice_matches_uq").on(t.invoiceId, t.transactionId),
    index("invoice_matches_txn_idx").on(t.transactionId),
  ],
);

export type BankAccount = typeof bankAccounts.$inferSelect;
export type BankStatement = typeof bankStatements.$inferSelect;
export type BankTransaction = typeof bankTransactions.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type InvoiceMatch = typeof invoiceMatches.$inferSelect;

/** Mail already looked at by the invoice finder (so the AI reads each mail at most once). */
export const billingScans = pgTable("billing_scans", {
  messageId: uuid("message_id").primaryKey().references(() => messages.id, { onDelete: "cascade" }),
  /** "invoice" | "not_invoice" | "no_company" | "error" | "duplicate" */
  result: text("result").notNull(),
  invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/** Text read from a mail attachment (PDF text layer, no AI) — the invoice finder searches amounts in it. */
export const docTexts = pgTable("doc_texts", {
  attachmentId: uuid("attachment_id").primaryKey().references(() => attachments.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  /** ok = text found | no_text = scanned / image (AI only on demand) | skipped = not a document | error */
  status: text("status").$type<"ok" | "no_text" | "skipped" | "error">().notNull(),
  text: text("text"),
  pages: integer("pages"),
  /** looks like an invoice / bill / receipt (words like "invoice", "bill to", "amount due") */
  invoiceLike: boolean("invoice_like").notNull().default(false),
  /** how the text was read: pdftotext (poppler, layout kept) | unpdf | ocr (local Tesseract) | xlsx | docx | text */
  method: text("method"),
  /** OCR mean confidence 0-100 (ocr only) */
  ocrConfidence: real("ocr_confidence"),
  error: text("error"),
  extractedAt: ts("extracted_at").notNull().defaultNow(),
});

/** Every money amount found in a document or mail body, in minor units, for "which mail has this amount?". */
export const docAmounts = pgTable(
  "doc_amounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
    /** null = found in the mail body */
    attachmentId: uuid("attachment_id").references(() => attachments.id, { onDelete: "cascade" }),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    /** ISO code when printed next to it ($ → USD, ₹/Rs → INR) */
    currency: text("currency"),
    /** total = next to Total / Amount due / Grand total / Balance due; other = any other money amount */
    kind: text("kind").$type<"total" | "other">().notNull(),
    /** a few words around it, for the reason shown to the owner */
    context: text("context"),
  },
  (t) => [index("doc_amounts_amount_idx").on(t.amountMinor), index("doc_amounts_message_idx").on(t.messageId)],
);

/** One "collect mail with attachments" run over a mailbox and period (progress + resume cursor). */
export const mailHarvests = pgTable(
  "mail_harvests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(),
    status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
    /** provider page token / offset to resume from */
    cursor: text("cursor"),
    listed: integer("listed").notNull().default(0),
    stored: integer("stored").notNull().default(0),
    indexed: integer("indexed").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("mail_harvests_account_idx").on(t.accountId, t.createdAt)],
);

/**
 * What Mailroom learned about one sender from invoices the owner confirmed or corrected (no AI): fills the next
 * invoice from the same sender (name, tax id, currency, category, direction).
 */
export const vendorProfiles = pgTable(
  "vendor_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    /** lower-case sender / recipient domain (or full address for gmail.com-style free mail) */
    senderKey: text("sender_key").notNull(),
    direction: text("direction").$type<"received" | "sent">().notNull(),
    counterpartyName: text("counterparty_name"),
    counterpartyTaxId: text("counterparty_tax_id"),
    currency: text("currency"),
    category: text("category"),
    /** label text that held the invoice number last time, e.g. "Invoice Number" (helps the rules pick the right one) */
    numberLabel: text("number_label"),
    confirmations: integer("confirmations").notNull().default(0),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("vendor_profiles_uq").on(t.companyId, t.senderKey, t.direction)],
);
