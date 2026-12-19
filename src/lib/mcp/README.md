# MCP server (`/api/mcp`)

One tool module per area in `tools/`. `tools/shared.ts` registers a tool only when the token's scope and the
user's role allow it, so an agent never sees a tool it can't use.

## Scopes

| Scope | Who | Adds |
|---|---|---|
| `read` | anyone | read and search everything the user may see |
| `draft` | anyone | drafts and new-mail drafts, pin / snooze / labels / read, tasks, follow-ups, own signature, suggest AI notes |
| `send` | owner | `send_reply` (a reply in the same thread) |
| `manage` | owner | billing (also to read it), settings, AI notes, blocked senders; new mail to anyone, delete and clean-up, contacts, companies, inboxes |

Owner-only screens whose data is more sensitive than mail (billing, settings, AI notes, sender rules) need
`manage` even to read, so `read` / `draft` tokens made before these tools existed did not gain them.
A `send` or `manage` token of a user who is no longer the owner works as `draft` (`tokens.ts`).

Auth (`tokens.ts`, `oauth.ts`, `app/api/oauth/*`, `app/(auth)/oauth/authorize`):
- **Manual tokens** (Agents page) never expire; revoke them there. `MCP_OAUTH_ONLY=true` turns them off.
- **OAuth:** dynamic registration (https, or http on loopback), then authorization code + PKCE S256. A code works once
  (`oauth_used_codes`). The token endpoint gives a 1-hour `em_` access token and an `emr_` refresh token, both on one
  `mcp_tokens` row bound to the client (`client_hash`). Each refresh rotates both in place. The previous refresh token
  sent again within 60 s is treated as a retry; later it revokes the row (theft). `MCP_OAUTH_REDIRECT_HOSTS` limits
  which apps may connect.
Owner-only screens in the app are owner-only tools here (billing, settings, AI notes, contacts edits…), and
staff never see personal-inbox mail (`visibleAccounts`). Tools that can't be undone or that reach outside
people are marked `destructiveHint`; the bulk deletes (`delete_all_from`, `empty_bin`) preview until `confirm=true`,
and `delete_company` needs the exact name.

## Coverage

| Feature (screen) | Tools |
|---|---|
| Inbox, views, filters (Zoho folders too), paging | `list_inbox`, `search_mail`, `inbox_overview`, `list_pending` |
| Conversation, attachments, AI overview | `get_thread`, `get_attachment`, `get_overview` |
| Pin, snooze, labels, read / unread, bulk | `update_thread`, `trash_threads`, `list_labels`, `create_label`, `delete_label` |
| Reply, compose, drafts, attachments, Send Later | `draft_reply`, `compose_mail`, `draft_attachments`, `list_drafts`, `discard_draft`, `send_reply`, `send_draft`, `cancel_scheduled` |
| Sent + read status | `list_sent` |
| Follow-ups | `list_followups`, `update_followup` |
| Tasks | `list_tasks`, `create_task`, `update_task` |
| Contacts | `list_contacts`, `update_contact`, `refresh_contacts` |
| Clean up, unsubscribe, blocked senders | `top_senders`, `unsubscribe_sender`, `send_unsubscribe_mail`, `unmute_sender`, `block_sender`, `unblock_sender`, `list_sender_rules`, `delete_all_from`, `empty_bin` |
| What I learned | `list_memories`, `propose_memory`, `review_memory`, `add_memory` |
| Companies, branding, signer, knowledge, quick files | `list_companies`, `get_company`, `create_company`, `update_company`, `update_billing_profile`, `delete_company`, `add_knowledge`, `remove_knowledge`, `add_quick_file`, `remove_quick_file` |
| Signatures | `get_signature`, `generate_signature`, `save_signature`, `delete_signature` |
| Inboxes | `list_accounts` (with folders), `update_account`, `sync_account` |
| Folders (IMAP): move mail, add / rename / delete folders | `move_threads`, `manage_folder` |
| Settings (models, invoice reader, Undo Send, default inbox, read status, background features) | `get_settings`, `update_settings`, `sort_unsorted_now` |
| Profile | `get_me`, `update_profile` |
| Billing: summary, invoices | `billing_summary`, `list_invoices`, `get_invoice`, `get_invoice_file`, `create_invoice`, `update_invoice`, `delete_invoice`, `invoice_from_mail`, `upload_invoice`, `reread_invoice_with_ai` |
| Billing: bank accounts, statements, transactions | `list_bank_accounts`, `save_bank_account`, `delete_bank_account`, `list_statements`, `upload_statement`, `statement_action`, `list_transactions`, `update_transaction` |
| Billing: matching, invoice finder | `match_payment`, `run_matching`, `find_invoice_mail`, `use_mail_for_transaction`, `find_invoices_for_payments`, `collect_mail`, `mail_collection_status` |

## Not exposed, on purpose

- **Secrets:** Anthropic / Voyage API keys, IMAP passwords, connecting Gmail or Zoho (browser consent).
- **Access:** creating or revoking MCP tokens (an agent must not grant itself access), password, 2FA, users.
- **Device-only:** push notifications on a device, theme, sidebar drag order (`update_account.sortOrder` covers it), logos (upload in the app).
- **Contacts CSV export:** `list_contacts` returns the same data.
- **The in-app assistant chat:** the MCP client is the assistant; the assistant's own tools (`inbox_overview`, `list_pending`, `propose_memory`, attachments on drafts) are all here.
