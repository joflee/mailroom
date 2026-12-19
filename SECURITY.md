# Security Policy

Mailroom holds people's mail, OAuth tokens and mailbox passwords, so we take security reports seriously.

## Reporting a vulnerability

**Please don't open a public issue for security problems.**

Report privately through [GitHub private vulnerability reporting](https://github.com/sharad-paghadal/mailroom/security/advisories/new). Include:

- what the issue is and its impact (data exposure, auth bypass, injection…)
- steps to reproduce or a proof of concept
- the version or commit you tested

We aim to acknowledge reports within **3 working days** and to ship a fix or mitigation for confirmed high-severity issues as quickly as possible. We'll credit you in the release notes unless you'd rather stay anonymous.

## Scope

In scope: this repository's code: the web app, API routes, the MCP server (`/api/mcp`) and its OAuth flow, the worker, and the Docker setup.

Out of scope: vulnerabilities in third-party services (Gmail, Anthropic…), issues that need a compromised server or a leaked `.env`, and self-hosted instances that run with a modified configuration.

## Supported versions

Only the latest release on `main` gets security fixes. Please keep your instance up to date (`git pull && docker compose up -d --build`).

## Hardening checklist for self-hosters

- Keep `.env` private (`chmod 600 .env`) and back up `TOKEN_ENCRYPTION_KEY` somewhere safe.
- Serve Mailroom only over HTTPS. Never publish the Postgres port.
- Set `PUBSUB_PUSH_SERVICE_ACCOUNT` in production so only Google can call the Gmail push endpoint.
- Give AI agents the smallest MCP scope they need (`read` or `draft`), and revoke tokens you no longer use on the **Agents** page.
