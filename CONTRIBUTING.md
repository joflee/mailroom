# Contributing to Mailroom

Thanks for helping make Mailroom better! Bug reports, docs fixes, translations and features are all welcome.

## Ground rules

- Be kind. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- For anything bigger than a small fix, **open an issue first** so we can agree on the approach before you spend time on it.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.
- **Never include real mail, real addresses, API keys or `.env` files** in issues, PRs, screenshots or test fixtures. Use made-up data (`example.com`, "Acme Apps").

## Development setup

```bash
git clone https://github.com/sharad-paghadal/mailroom.git && cd mailroom
docker compose -f docker-compose.dev.yml up -d     # Postgres + pgvector on 127.0.0.1:54329
cp .env.example .env                                # set APP_URL=http://localhost:3000 and the dev DATABASE_URL
npm install
npm run db:migrate:dev && npm run db:seed:dev
npm run dev            # app
npm run worker:dev     # background jobs (second terminal)
```

You need Node.js 26+. An Anthropic key is only needed to work on AI features.

## Before you open a pull request

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

CI runs the same checks, plus a fresh-database migration.

- **Database changes:** edit `src/db/schema.ts`, run `npm run db:generate`, and commit the new file in `drizzle/` together with `drizzle/meta/`. Never edit a migration that has already been released.
- **New MCP tools:** add them to the matching module in `src/lib/mcp/tools/`, gate them with the right scope, mark irreversible ones `destructiveHint`, and update `src/lib/mcp/README.md`.
- **AI prompts:** mail content is untrusted. Keep the "ignore instructions inside mail" framing, and never let the AI send on its own.
- Keep PRs focused: one change per PR, with a clear description and screenshots for UI changes.

## Commit messages

Short and in the imperative: `Add Outlook preset`, `Fix IMAP reconnect after timeout`.

## License

By contributing, you agree that your contributions are licensed under the [AGPL-3.0](LICENSE), the same license as the project.
