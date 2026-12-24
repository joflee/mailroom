# Changelog

All notable changes to Mailroom are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- Read status: opening your own sent mail no longer counts as "opened". Only the recipient's copy carries the image, and automatic Apple Mail loads show as "Maybe seen" without a notification. Gmail accounts still have the image in the Sent copy, because Gmail stores exactly what was sent. Run the migrations when updating (0037).

### Changed

- Read status now also shows in the mail lists and on the mail itself. The Conversation list shows the newest mail first.

### Security

- MCP OAuth: access tokens now expire after 1 hour and come with a refresh token that rotates on every use. Reusing an old refresh token revokes the connection. Authorization codes are single use, `client_id` is required at the token step, and refresh tokens are bound to their client.
- OAuth consent screen: it shows where access is sent and warns about unknown hosts. `send` and `manage` are never pre-selected. Registration accepts only https, or http on localhost.
- New `MCP_OAUTH_ONLY` and `MCP_OAUTH_REDIRECT_HOSTS` settings.
- First-run setup needs `SETUP_TOKEN`.
- Failed logins are counted per address and IP, so others can't lock the owner out. The client IP comes from the proxy's `X-Real-IP`.
- Changing your password signs out other sessions.
- After login you are only sent to a path on this site.
- Unsubscribe requests are pinned to the public IP that was checked, and private IPv6 ranges are blocked.
- Attachments and invoice files are served with a fixed content type. Only exact image/PDF types open inline.
- Composer HTML is sanitised before the editor shows it and when a draft is saved.
- Gmail push always requires `PUBSUB_PUSH_SERVICE_ACCOUNT`.
- Staff fixes: staff can no longer lift owner blocks via unmute, read other companies' branding, act on other people's drafts, or see owner-only AI notes and overviews.
- Draft-scope MCP tokens can't remove attachments from scheduled mail.

Existing tokens keep working. OAuth connections made before this update stay valid until revoked; reconnect them to switch to short-lived tokens.

## [0.1.0] - 2026-12-19

First open-source release.

- One inbox for Gmail / Google Workspace, Zoho Mail and any IMAP/SMTP mailbox, with full IMAP history and two-way sync
- AI sorting, priority bundles, replies in each company's voice, conversation overviews and tasks from mail
- MCP server with 91 tools, scoped tokens (`read`, `draft`, `send`, `manage`) and OAuth 2.1 + PKCE
- Branded mail, AI signatures, Undo Send, Send Later, follow-ups, labels, snooze and pin
- Clean-up: unsubscribe, block senders or domains, delete similar mail, Empty Trash/Spam
- Billing: invoices from mail, bank statement import, payment matching and an invoice finder
- Installable PWA with push notifications, and two-step login
- Migrations now apply on a fresh database in one run
