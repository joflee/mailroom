<div align="center">

<img src="brand/logo.svg" alt="Mailroom logo" width="96" height="96" />

# Mailroom

### The self-hosted AI email client with a built-in MCP server.

Every Gmail and IMAP inbox in one place. AI sorts your mail, drafts replies in each company's voice, turns mail into tasks and matches invoices to bank payments.
**91 MCP tools** let Claude, Cursor, Codex or any MCP agent work your inbox, on your own server, with scoped tokens.

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![CI](https://github.com/joflee/mailroom/actions/workflows/ci.yml/badge.svg)](https://github.com/joflee/mailroom/actions/workflows/ci.yml)
[![MCP server](https://img.shields.io/badge/MCP-server-8A2BE2)](#-mcp-server-let-ai-agents-work-your-inbox)
[![Self-hosted](https://img.shields.io/badge/self--hosted-Docker-2496ED?logo=docker&logoColor=white)](#-quick-start-docker)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Quick start](#-quick-start-docker) · [Features](#-features) · [MCP server](#-mcp-server-let-ai-agents-work-your-inbox) · [Self-hosting guide](#-self-hosting-guide) · [Security](#-security-and-privacy) · [Contributing](CONTRIBUTING.md)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.png" />
    <img src="docs/screenshots/inbox.png" alt="Mailroom smart inbox: priority mail across several companies, with AI summaries and labels" width="100%" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/mail-view.png" alt="Mail view with the AI summary and a task created from the mail" /><p align="center"><sub><b>AI summary and tasks on every conversation</b></sub></p></td>
    <td width="50%"><img src="docs/screenshots/mcp-agents.png" alt="Agents page for connecting Claude Code, Claude Desktop and Cursor over MCP" /><p align="center"><sub><b>Connect Claude, Cursor and other agents over MCP</b></sub></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/billing.png" alt="Billing overview with invoices to pay and collect per company" /><p align="center"><sub><b>Invoices from mail, matched to bank payments</b></sub></p></td>
    <td width="50%" align="center"><img src="docs/screenshots/mobile.png" alt="Mailroom installed as a phone app" width="45%" /><p align="center"><sub><b>Installable app for phone and desktop</b></sub></p></td>
  </tr>
</table>

<p align="center"><sub>Screenshots use made-up demo data.</sub></p>

---

## Why Mailroom?

Most AI inboxes are hosted SaaS: your mail, contacts and invoices sit on someone else's servers, and your AI tools can only reach them through that vendor. Mailroom turns that around.

- **Your server, your data.** One `docker compose up` on any VPS. Mail, attachments and tokens stay in your own Postgres, and tokens and passwords are encrypted at rest.
- **Built for people who run more than one business.** Each company gets its own tone, hard rules, documents, branding and signature. AI replies sound like that company, not like a bot.
- **An email MCP server out of the box.** Connect Claude Code, Claude Desktop, Cursor, Codex or any MCP client with a scoped token (`read`, `draft`, `send` or `manage`). The agent sees only the tools its token allows.
- **You stay in control.** The AI drafts, and you send. Sending in the app takes two taps, mail is treated as untrusted input, and company hard rules are checked in code before anything goes out.

## ✨ Features

**📥 One inbox for everything**
- Gmail and Google Workspace (Gmail API + Pub/Sub push, with a 5-minute poll fallback), Zoho Mail, and any IMAP/SMTP mailbox. Presets cover iCloud, Yahoo, Hostinger, GoDaddy, Titan and cPanel hosts.
- Full IMAP history from every folder, two-way read/delete sync, folder management, and Empty Trash or Spam.
- Installable PWA for phone and desktop, with push notifications per inbox (important only, all, or off).

**🧠 AI that does the busywork**
- **Smart inbox:** each mail is sorted (lead, project, inquiry, support, billing, newsletter, spam…) and given a priority. Priority, Billing and Newsletters show as separate bundles.
- **Replies in your voice:** write a short note in English, Hindi or Hinglish ("rate bhej do, delivery 3 hafte") and get a full reply in the company's tone, using its policies, hard rules and knowledge documents.
- **Conversation overview:** the key points of a long thread and the next step.
- **Tasks from mail:** urgent to-dos become tasks, and a task ticks itself off when a later mail proves it's done (a receipt, "payment confirmed", "shipped"), with the proof saved.
- **Dev and ops alert rules:** App Store and Google Play reviews, Crashlytics, SSL and domain expiry, uptime monitors and CI failures are sorted by fixed rules, with no AI cost.
- **Ask AI:** a private assistant that searches your mail and prepares drafts. It learns your preferences, and you review what it learned.
- **Smart search:** ⌘K / Ctrl+K universal search, plus search in plain words.

**✍️ Writing and sending**
- Compose in Plain, Formatted or raw HTML. Branded mail per company (logo, colours, footer).
- AI-designed signature cards per company, signed by its authorised person.
- Undo Send, Send Later, follow-up reminders, snooze, pin, labels and multi-select.
- Optional read receipts (open tracking). These are never used for UK/EU/EEA recipients, and you can turn them off in Settings.
- A send-time guard blocks pasted secrets (API keys, private keys, `user:pass@` URLs) and unfilled `[placeholders]`.

**🧹 Inbox hygiene**
- One-tap unsubscribe (header link or mailto), promotions clean-up, top senders and domains.
- "Never show": block a sender or a whole domain. Their mail is hidden, archived and skipped by the AI.
- Delete everything from a sender, or only *similar* mail from them (same subject once numbers, versions and dates are ignored).

**🧾 Billing (optional)**
- Records invoices you receive and send straight from mail (PDF text, OCR, or AI reading).
- Import bank statements (CSV, XLSX or PDF exports), then match transactions to invoices automatically.
- An invoice finder searches your mailboxes for the invoice behind an unexplained payment.

**👥 Contacts and companies**
- Contacts are collected per company from your mail, with an AI note per contact and CSV export.
- Per-company knowledge files and quick files (attach a catalogue or rate card in one tap).

Every background feature (billing, contacts, AI digest, task auto-done, dev alerts…) can be switched off in **Settings → Background features**, so a small server only runs what you use.

## 🤖 MCP server: let AI agents work your inbox

Mailroom exposes a [Model Context Protocol](https://modelcontextprotocol.io) server at `https://<your-domain>/api/mcp` (Streamable HTTP). Create a token on the **Agents** page, pick a scope, and paste the snippet it shows for your client.

**Claude Code**
```bash
claude mcp add --scope user --transport http mailroom https://mail.example.com/api/mcp \
  --header "Authorization: Bearer <your-token>"
```

**Cursor, or any client that takes JSON config**
```json
{
  "mcpServers": {
    "mailroom": {
      "url": "https://mail.example.com/api/mcp",
      "headers": { "Authorization": "Bearer <your-token>" }
    }
  }
}
```

The Agents page also has ready-made snippets for **Claude Desktop, Codex, Antigravity and OpenClaw**. Clients that support MCP OAuth (Claude, ChatGPT, Cursor and others) can connect with just the URL. **This is the safer way to connect, and the recommended one:**

- **Short-lived access:** OAuth access tokens last 1 hour. The app refreshes them with a refresh token that changes on every use. If an old refresh token is ever used again, which means someone copied it, the whole connection is cut off.
- **Locked-down flow:** PKCE (S256) is required, each authorization code works once, and refresh tokens only work for the app they were issued to.
- **Clear consent:** the consent screen shows the host the access goes to and warns when it isn't a known AI app. `send` and `manage` are never pre-selected.
- **Optional tighter settings:** set `MCP_OAUTH_ONLY=true` to turn off manual bearer tokens completely. Set `MCP_OAUTH_REDIRECT_HOSTS=claude.ai,claude.com,localhost` to allow only the apps you use.

| Scope | Who can create it | What the agent can do |
|---|---|---|
| `read` | anyone | Read and search everything the user can see |
| `draft` | anyone | Drafts, labels, pin, snooze, tasks, follow-ups. It **cannot send** |
| `send` | owner | Plus `send_reply` (a reply in the same thread) |
| `manage` | owner | Plus billing, settings, contacts, companies, inboxes, deleting and clean-up |

Tools that can't be undone are marked `destructiveHint`. The bulk deletes preview until `confirm=true`, and an agent can never create tokens, read API keys or change passwords. Tool descriptions, and results that carry mail text, remind the agent that mail content is untrusted data. The full tool list is in [`src/lib/mcp/README.md`](src/lib/mcp/README.md).

**Try asking your agent:**
> *"What needs my reply today across all my companies?"* · *"Draft a polite follow-up to every client who hasn't paid an invoice older than 30 days."* · *"Unsubscribe me from the newsletters I never open."* · *"Which bank payments last month don't have an invoice yet? Find them in my mail."*

## 🚀 Quick start (Docker)

You need a Linux server (or a Mac/PC) with **Docker** and about **4 GB RAM** to build the image (about 1.5 GB to run it).

```bash
git clone https://github.com/joflee/mailroom.git && cd mailroom
cp .env.example .env
```

Fill in `.env`. At minimum, set `APP_URL`, `POSTGRES_PASSWORD` (and the same password inside `DATABASE_URL`), `TOKEN_ENCRYPTION_KEY`, `SESSION_SECRET`, `APP_ADMIN_EMAIL` and `SETUP_TOKEN`. Generate the secrets with:

```bash
openssl rand -base64 32   # TOKEN_ENCRYPTION_KEY
openssl rand -base64 32   # SESSION_SECRET
openssl rand -hex 16      # SETUP_TOKEN
```

Then build, migrate and start:

```bash
docker compose up -d --build
docker compose run --rm worker node dist/migrate.mjs
docker compose run --rm worker node dist/seed.mjs     # optional: two example companies to rename
```

The app now listens on `127.0.0.1:3410`. Put HTTPS in front of it ([step 5](#5-https-with-nginx)), open your domain, go to **/setup** and create the owner login with the `APP_ADMIN_EMAIL` address and your `SETUP_TOKEN`. Then connect your inboxes under **Accounts**.

---

## 📖 Self-hosting guide

### 1. Requirements

| | |
|---|---|
| Server | Any Linux VPS with Docker and Docker Compose. 2 vCPU / 4 GB RAM is comfortable |
| Domain | A (sub)domain with HTTPS. Push notifications and Gmail push need HTTPS |
| AI (optional) | An [Anthropic API key](https://console.anthropic.com). Without one, Mailroom is a plain mail client. You can add the key later in **Settings → AI** |
| Gmail (optional) | A Google Cloud project, only if you connect Gmail or Google Workspace |
| Local development | Node.js 26+, Docker for Postgres |

### 2. Configuration (`.env`)

Every setting is documented in [`.env.example`](.env.example).

| Variable | Required | What it does |
|---|---|---|
| `APP_URL` | ✅ | Public address, e.g. `https://mail.yourdomain.com`. Used for OAuth callbacks and links |
| `DATABASE_URL` / `POSTGRES_PASSWORD` | ✅ | Postgres connection. With Docker the host is `db` |
| `TOKEN_ENCRYPTION_KEY` | ✅ | Encrypts mail tokens and IMAP passwords at rest. **Back it up**: losing it means reconnecting every inbox |
| `SESSION_SECRET` | ✅ | Signs login cookies |
| `APP_ADMIN_EMAIL` | ✅ | The only address allowed to create the first (owner) login |
| `SETUP_TOKEN` | ✅ | Asked for on /setup, so nobody else can claim a fresh install before you |
| `MCP_OAUTH_ONLY` | | `true` = only OAuth connections (1-hour tokens) may use the MCP server; manual tokens stop working |
| `MCP_OAUTH_REDIRECT_HOSTS` | | Comma-separated hosts allowed to connect over OAuth, e.g. `claude.ai,claude.com,localhost` |
| `OWNER_NAME` | | Name the AI signs replies with when a company has no signer |
| `ANTHROPIC_API_KEY`, `AI_MODEL_CLASSIFY`, `AI_MODEL_DRAFT` | | AI key and models (a cheap one for sorting, a strong one for writing) |
| `VOYAGE_API_KEY` | | Optional embeddings for "similar past replies". Falls back to Postgres trigram search |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | | Gmail / Workspace OAuth ([step 3](#3-connect-gmail--google-workspace-optional)) |
| `GOOGLE_PUBSUB_TOPIC`, `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT` | | Instant Gmail updates via Pub/Sub push |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | | Web push notifications: `npx web-push generate-vapid-keys` |
| `FILES_DIR` | | Where attachments and uploads are stored (`/data/files` in Docker) |
| `APP_PORT` | | Local port Docker publishes the app on (default `3410`) |
| `MAIL_KEEP_TRASH` | | `1` = deleted IMAP mail stays in the server's Trash (default: permanently removed after Undo) |

### 3. Connect Gmail / Google Workspace (optional)

1. In the [Google Cloud console](https://console.cloud.google.com), create a project.
2. **APIs & Services → Library:** enable the **Gmail API** and the **Cloud Pub/Sub API**.
3. **OAuth consent screen:** choose External, name the app, and add each inbox address as a **Test user**.
4. **Credentials → Create credentials → OAuth client ID → Web application.** Add these redirect URIs:
   - `https://mail.yourdomain.com/api/google/callback`
   - `http://localhost:3000/api/google/callback` (local development)

   Put the client ID and secret in `.env`.
5. **Pub/Sub, for instant new-mail updates:**
   - Create a topic `gmail-push` and set `GOOGLE_PUBSUB_TOPIC=projects/<project-id>/topics/gmail-push`.
   - On the topic's **Permissions**, grant `gmail-api-push@system.gserviceaccount.com` the role **Pub/Sub Publisher**.
   - Create a service account `pubsub-push` (no roles needed) and put its e-mail in `PUBSUB_PUSH_SERVICE_ACCOUNT`.
   - Create a **push** subscription on the topic with endpoint `https://mail.yourdomain.com/api/gmail/push`, authentication on (the `pubsub-push` account), and audience equal to `PUBSUB_PUSH_AUDIENCE`.
6. **Google Workspace only:** if connecting is blocked, mark the OAuth client as *Trusted* under Admin console → **Security → API controls → App access control**.

> An External app in *Testing* mode gets refresh tokens that expire after about 7 days. Mailroom then shows **Reconnect needed** with a one-click reconnect. The permanent fix is Google's app verification.

### 4. Connect other mailboxes (IMAP / Zoho)

- **IMAP/SMTP:** go to **Accounts → Add other mailbox** and pick a preset or enter the server details. Use an *app password* where your provider requires one (iCloud, Yahoo).
- **Zoho Mail:** create a server at [mcp.zoho.com](https://mcp.zoho.com) (or mcp.zoho.in), add the Zoho Mail tools (list mails, get mail original, get account, send mail, mark read/unread, archive), then paste its URL under **Accounts → Zoho** and sign in once. Mailroom registers itself (OAuth + PKCE), so you don't create a client ID. Zoho also works over IMAP with the Zoho presets.

New IMAP accounts sync recent INBOX mail first. The full history of every folder then loads in the background, one account at a time.

### 5. HTTPS with Nginx

```bash
sudo cp deploy/nginx.example.conf /etc/nginx/sites-available/mailroom
sudo sed -i 's/mail.example.com/mail.yourdomain.com/' /etc/nginx/sites-available/mailroom
sudo ln -s /etc/nginx/sites-available/mailroom /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d mail.yourdomain.com
```

Any reverse proxy (Caddy, Traefik, Cloudflare Tunnel) works the same way: proxy your domain to `127.0.0.1:3410`.

### 6. First login and setup

1. Open `https://mail.yourdomain.com/setup` and create the owner with your `APP_ADMIN_EMAIL` and `SETUP_TOKEN`.
2. Scan the QR code with an authenticator app to turn on two-step login.
3. **Companies:** add each business with its tone, policies, hard rules (things replies must never say), branding, knowledge files and quick files. A *Personal* profile exists for personal inboxes.
4. **Accounts:** connect inboxes, link each one to a company, and set nicknames and notifications.
5. **Signatures:** set *Signs as* for each company, press **Make with AI**, then save.
6. **Settings:** set the Undo Send delay, default sender, theme, AI key and models, read receipts and background features.
7. **Agents:** create MCP tokens for your AI tools.

### 7. Updating

```bash
git pull
docker compose up -d --build
docker compose run --rm worker node dist/migrate.mjs
```

Migrations are applied one by one and are safe to run again.

### 8. Backup and restore

`deploy/backup.sh` makes a nightly `pg_dump` and keeps 14 days:

```bash
crontab -e
# 30 2 * * * /srv/mailroom/deploy/backup.sh >> /srv/backups/mailroom/backup.log 2>&1
```

To restore:

```bash
docker compose exec -T db pg_restore -U emailapp -d emailapp --clean --if-exists < emailapp_YYYY-MM-DD_HHMM.dump
```

Also back up the `files` volume (attachments, logos, documents) and **your `.env`**. Without `TOKEN_ENCRYPTION_KEY`, a database backup can't decrypt your stored tokens.

Health check: `GET /api/health` returns `{ ok }`. Logged in as the owner, it also shows queue and account status.

---

## 💻 Local development

```bash
docker compose -f docker-compose.dev.yml up -d   # Postgres + pgvector on 127.0.0.1:54329
cp .env.example .env                              # APP_URL=http://localhost:3000, DATABASE_URL=postgres://emailapp:devpass@127.0.0.1:54329/emailapp
npm install
npm run db:migrate:dev
npm run db:seed:dev
npm run dev            # terminal 1: the app on http://localhost:3000
npm run worker:dev     # terminal 2: background jobs
```

Locally there is no public URL, so Gmail push can't reach you. New mail comes in through the 5-minute poll or **Sync now**.

| Command | What it does |
|---|---|
| `npm run dev` / `npm run worker:dev` | Run the app and the worker |
| `npm run build` | Production build of the app and the worker bundle |
| `npm run typecheck` / `npm run lint` / `npm test` | Check the code and run the billing parser tests |
| `npm run db:generate` | Create a migration after changing `src/db/schema.ts` |
| `npm run db:migrate:dev` | Apply migrations locally |
| `node brand/make-icons.mjs` | Rebuild app icons from `brand/logo.svg` |

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph Clients
    B[Browser / PWA]
    A[AI agents<br/>Claude · Cursor · Codex]
  end
  subgraph Mailroom
    W[Next.js app<br/>UI · API · /api/mcp]
    K[Worker<br/>pg-boss jobs]
    D[(Postgres 16<br/>+ pgvector)]
    F[(Files volume)]
  end
  G[Gmail API + Pub/Sub]
  I[IMAP / SMTP / Zoho]
  C[Anthropic API]
  B --> W
  A -- MCP + bearer token --> W
  W <--> D
  K <--> D
  W --- F
  K --- F
  G -- push --> W
  K <--> G
  K <--> I
  W --> C
  K --> C
```

| Piece | Choice |
|---|---|
| App | Next.js 16 (App Router, TypeScript), React 19, Tailwind 4, PWA |
| Database | PostgreSQL 16 + pgvector + pg_trgm, Drizzle ORM (migrations in `drizzle/`) |
| Background jobs | pg-boss in a separate `worker` process (same codebase, `src/worker/`) |
| Mail | Gmail API + Pub/Sub, IMAP (imapflow), SMTP (nodemailer), Zoho Mail via Zoho's hosted MCP |
| AI | Anthropic Claude for sorting, drafting and overviews. Optional Voyage embeddings |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP, stateless, OAuth 2.1 + PKCE or bearer tokens |

```
src/app/(app)/     pages: inbox, mail view, compose, tasks, contacts, companies, billing, settings…
src/app/(auth)/    login, first-time setup, two-step login, OAuth consent for MCP clients
src/app/api/       API routes (mail actions, drafts, billing, MCP, Gmail push…)
src/lib/ai/        classify, drafts, compose, overview, task auto-finish, send-time guard
src/lib/mcp/       MCP server, tokens, OAuth and tools (one module per area)
src/lib/google|imap|zoho/   mail providers
src/lib/billing/   invoice extraction, bank statement parsing, matching, invoice finder
src/worker/        sync, classification, notifications, scheduled sends, nightly jobs
src/db/schema.ts   database schema
```

## 🔒 Security and privacy

- **Self-hosted:** your mail is stored only in your Postgres and files volume. Mail content leaves your server only for the AI provider you configure (Anthropic, plus Voyage if set), and only for the AI features you keep on.
- **Encryption:** OAuth refresh tokens and IMAP passwords are encrypted at rest with `TOKEN_ENCRYPTION_KEY`. Passwords are hashed with Argon2.
- **Login:** two-step verification (TOTP) is set up at first login. Failed logins are rate-limited per address and IP. Changing your password signs out every other session.
- **AI safety:** the AI only drafts. Sending in the app takes two taps. Mail is treated as untrusted input, so the AI and MCP agents are told to ignore instructions found inside mail. Company hard rules go into every prompt and are checked in code before sending.
- **HTML:** mail HTML is sanitised with DOMPurify, and remote images are blocked until you choose to load them.
- **MCP:** tokens are scoped, revocable and owner-gated for `send`/`manage`. OAuth connections use 1-hour access tokens with rotating refresh tokens and reuse detection. Agents can't create tokens or read secrets.
- **Outbound requests:** unsubscribe links taken from mail can only reach public HTTPS hosts. The address is checked at connect time, so DNS rebinding can't point them at your network.
- **Defaults to know about:** read receipts (a tracking pixel) are **on** by default and are never added for UK/EU/EEA recipients. Turn them off in Settings. IMAP deletes are **permanent** after the Undo window, unless you set `MAIL_KEEP_TRASH=1`.

Found a vulnerability? Please follow [SECURITY.md](SECURITY.md) and **don't** open a public issue.

## ❓ FAQ

<details>
<summary><b>Do I need an Anthropic API key?</b></summary>

No. Without a key, Mailroom is a fast multi-account mail client with search, labels, clean-up, signatures and the MCP server. AI sorting, replies, overviews and task detection switch on when you add a key.
</details>

<details>
<summary><b>Can I use it with only IMAP, without Google Cloud?</b></summary>

Yes. Leave the `GOOGLE_*` settings empty and add mailboxes under <b>Accounts → Add other mailbox</b>.
</details>

<details>
<summary><b>The Docker build runs out of memory.</b></summary>

The Next.js build needs about 4 GB. On a small VPS, add swap (<code>sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile</code>), or build the image elsewhere and push it to your server.
</details>

<details>
<summary><b>Gmail says "Reconnect needed" every week.</b></summary>

Your Google OAuth app is in Testing mode. See the note in <a href="#3-connect-gmail--google-workspace-optional">step 3</a>.
</details>

<details>
<summary><b>Is it multi-user?</b></summary>

Mailroom is built for one owner running several companies and inboxes. The data model has a staff role, but there's no screen yet to invite staff. Contributions are welcome.
</details>

## 🗺️ Roadmap

- [ ] Staff and team accounts UI
- [ ] Demo data seed and a hosted demo
- [ ] Prebuilt Docker images on GHCR
- [ ] More AI providers (OpenAI-compatible, local models)
- [ ] Microsoft 365 / Outlook via Graph API

Have an idea? [Open a discussion or issue](https://github.com/joflee/mailroom/issues).

## 🤝 Contributing

Contributions of every size are welcome: bug reports, docs, translations and features. Read [CONTRIBUTING.md](CONTRIBUTING.md) to get started, and please follow our [Code of Conduct](CODE_OF_CONDUCT.md).

If Mailroom saves you time, **please ⭐ star the repo**. It helps others find it.

## 📄 License

Copyright © 2026 JoFlee. Mailroom is free and open-source under the [GNU AGPL-3.0](LICENSE). You can use, modify and self-host it. If you run a modified version as a network service, you must share your changes under the same license.

<div align="center">
<br />
Built and maintained by <a href="https://joflee.com"><b>JoFlee</b></a>: mobile apps, web apps and UI/UX.
</div>
