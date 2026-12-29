# Contributing to RelayDesk

Thank you for your interest in contributing to RelayDesk!

## Local Development Setup

Requirements: Node.js 20 or 22, npm, and a C++ toolchain for `better-sqlite3`
(or Docker Desktop).

```bash
npm ci
cp .env.example .env
SKIP_WHATSAPP_INIT=true npm run dev
```

For a read-only demo workspace with synthetic contacts and messages:

```bash
npm run demo
```

## Verification Before Opening a PR

Run all checks and make sure they pass:

```bash
npm run typecheck
npm run build
npm test
```

If you modify `Dockerfile`, `docker-compose.yml`, or startup scripts, also verify:

```bash
SKIP_WHATSAPP_INIT=true docker compose up -d --build
docker compose exec -T relaydesk node scripts/smoke.mjs --base-url http://127.0.0.1:8080
docker compose down -v
```

## Project Conventions

- **Strict TypeScript**: Keep `strict: true` clean with no `any` leaks.
- **MCP Scope Mapping**: Every new MCP tool must be classified in
  `src/mcp/tool-scopes.ts` (unknown tools default to `admin`).
- **Honest Capabilities**: Only document features that are actually implemented
  and verified in the repository.
- **Privacy First**: Never commit real `.env` files, WhatsApp auth keys,
  phone numbers, SQLite databases, or downloaded media.
- **Tests**: Add unit/integration tests using Node's built-in test runner
  (`node --import tsx --test`).

## Architecture Overview

- `bin/relaydesk.mjs`: CLI entrypoint.
- `src/db/`: SQLite WAL schema, inline migrations, FTS5 search, multi-account queries.
- `src/whatsapp/`: Multi-account Baileys manager, parser, SSRF-safe media loader, QR SVG renderer.
- `src/profiles/`: Writing-DNA statistical metrics and smart merge service.
- `src/mcp/`: MCP server, scope guard, **73 tools**, **resources**, **prompts**, formatters.
- `src/middleware/`: Security headers, URL SSRF safety, API key auth, sessions, rate limiting, redaction.
- `src/routes/`: Express REST API endpoints.
- `public/`: Zero-build Contact Intelligence CRM UI served at `/profiles`.
