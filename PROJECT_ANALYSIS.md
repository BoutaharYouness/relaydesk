# Project Analysis — Upstream `whatsapp-mcp` v2.2.0

This document records the source-code audit performed before transforming the cloned repository (`https://github.com/leonhelfinger/whatsapp-mcp`, v2.2.0, MIT License) into **RelayDesk**.

## 1. Repository Inventory

- **Language & Runtime**: TypeScript (`strict: true`, `ES2022`, `NodeNext` modules) targeting Node.js >= 20.
- **Core Stack**:
  - `@modelcontextprotocol/sdk` `^1.32.3` (Streamable HTTP + legacy SSE transports)
  - `@whiskeysockets/baileys` `^7.3.0` (WhatsApp Web multi-device protocol)
  - `better-sqlite3` `^11.8.1` (single-file SQLite in WAL mode with FTS5)
  - `express` `^5.3.0`, `cors`, `express-rate-limit`, `pino`, `zod` `^4.6.7`
- **Source Footprint**: ~68 TypeScript modules under `src/`:
  - `src/db/`: schema initialization, inline migrations, composite `(account_id, id)` keys, FTS5 triggers, cleanup utilities.
  - `src/whatsapp/`: multi-socket Baileys lifecycle manager, message parser, outbound media loader, MP3 helper (`ffmpeg`), quoted replies, reactions, local QR SVG renderer.
  - `src/profiles/`: statistical writing-DNA metrics and contact profile smart-merge engine preserving pinned notes/labels.
  - `src/mcp/`: MCP server factory, scope guard, formatters, media content-block adapter, wait-for-messages long-polling, and 15 tool modules registering **72 tools**.
  - `src/middleware/`: scoped API keys, HMAC-SHA256 browser session cookies, scrypt first-run password store, login attempt limiter, rate limiter, URL/session log redactor.
  - `src/routes/`: Express REST APIs for auth, accounts, QR pairing, profiles, insights/search, outbound drafts, outbox, tasks, analytics, semantic memory.
  - Domain services: `outbound-controls.ts`, `outbound-drafts.ts`, `outbound-draft-send.ts`, `outbound-outbox.ts`, `outbox-worker.ts`, `quiet-hours.ts`, `reminders.ts`, `tasks.ts`, `analytics.ts`, `automations.ts`, `events.ts`, `push-subscriptions.ts`, `webhooks.ts`, `embeddings.ts`, `semantic-memory.ts`, `workflow.ts`, `health.ts`, `health-alerts.ts`, `demo-seed.ts`.
- **Frontend**: Vanilla HTML/CSS/JS SPA served at `/profiles` (`public/index.html`, `public/app.js` ~153 KB, `public/styles.css` ~72 KB).
- **Tests**: 34 test files using Node's built-in test runner (`node --import tsx --test`).

## 2. How WhatsApp Communication Works

- Each configured account in `whatsapp_accounts` owns an isolated auth directory (`auth_info` for `default`, `accounts/<id>/auth_info` for additional numbers) and its own `WASocket` instance managed inside `src/whatsapp/manager.ts`.
- `WHATSAPP_SOCKET_OPTIONS` sets `markOnlineOnConnect: false` so linked devices do not suppress phone push notifications, and `syncFullHistory: true`.
- Incoming messages are parsed in `src/whatsapp/parser.ts`, persisted with a composite primary key `(account_id, id)` in SQLite, indexed via FTS5 triggers (`messages_ai`, `messages_ad`, `messages_au`), and pushed through `events.ts` to MCP push subscribers, webhook queues, and automation rules.
- Media attachments are decrypted on demand via `downloadMediaMessage` and served through authenticated `/media/:messageId` with `Cache-Control: private, no-store` or returned directly to MCP clients via `view_media`.
- Outbound messages check `outbound_optouts`, optional `OUTBOUND_CONFIRMATION=required` draft mode, quiet hours (`quiet-hours.ts`), and retry transient failures via the SQLite-backed `outbound_outbox` worker.

## 3. Existing MCP Implementation Gaps

- **72 tools implemented** across 15 modules, protected by hierarchical scopes (`read` < `draft` < `send` < `admin`) enforced inside `installToolScopeGuard`.
- **0 MCP Resources** were registered (`resources` capability missing).
- **0 MCP Prompts** were registered (`prompts` capability missing).
- **Hardcoded metadata**: `src/routes/insights.ts` hardcoded `MCP_TOOL_COUNT = 72`, `MCP_CLIENT_COUNT = 3` (not real live client count), and a wrong fallback port `localhost:8787` instead of `8080`.
- **No group metadata inspection tool**: `list_groups` listed stored group chats, but there was no tool to fetch live Baileys group metadata (subject, description, participants, owner) with local fallback.

## 4. Bugs, Misleading Claims & Security Findings Identified

1. **Fake pairing code on `/qr` (`src/routes/qr.ts`)**: `pairingCode(qr)` generated a deterministic FNV-like hash string and displayed it as `"Or enter pairing code"`. This is not a real WhatsApp pairing code and actively misleads users.
2. **False Whisper.cpp claims (`src/routes/qr.ts` & `public/app.js`)**: Both the QR page and the CRM UI advertised `"Whisper.cpp"`, `"Voice notes (Whisper)"`, and `"transcribing recent voice notes"`, even though no speech-to-text engine exists in this repository.
3. **False database encryption claim (`src/routes/qr.ts`)**: The QR page claimed `"encrypted local SQLite store"`. The app uses plain `better-sqlite3` WAL SQLite files; encryption at rest is the operator's filesystem responsibility.
4. **Raw QR payload leak on account mutations (`src/routes/accounts.ts`)**: While `GET /api/accounts` stripped `qrCode` via `presentAccountStatus()`, `POST /api/accounts`, `PUT /api/accounts/:id`, and `POST /api/accounts/:id/reconnect` returned the raw `status` object.
5. **Missing HTTP security headers (`src/server.ts`)**: No `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, or HTTPS-only `Strict-Transport-Security`.
6. **Wildcard CORS headers (`src/server.ts`)**: `allowedHeaders: ['*']` and `exposedHeaders: ['*']` instead of explicit safe headers.
7. **Double rate limiting on `/api` (`src/server.ts`)**: Both the custom `createRateLimiter` (mounted on `/api`, `/mcp`, `/sse`, `/messages`, `/qr`, `/media`) and `express-rate-limit` (mounted on `/api`) ran on the same `/api` requests.
8. **Unencoded `/qr` redirect parameter (`src/server.ts`)**: `res.redirect(302, '/profiles?next=' + req.originalUrl)` did not URL-encode `next`.
9. **SSRF surface in outbound media & webhooks (`src/whatsapp/outbound-media.ts`, `src/webhooks.ts`)**: No cloud metadata endpoint protection (`169.254.169.254`, `metadata.google.internal`, `metadata.azure.com`). Outbound media had no opt-in guard for private/loopback IP literals.
10. **Graceful shutdown gap (`src/server.ts`, `src/index.ts`)**: `startServer()` discarded the `http.Server` handle, so `SIGTERM`/`SIGINT` did not close active HTTP sockets cleanly.
11. **Stale `.dockerignore` entries**: Referenced unrelated local directories (`WA Landing`, `cv-resume-builder-mcp`).
12. **Missing open-source governance files**: No `CODE_OF_CONDUCT.md`, `SECURITY.md`, `NOTICE.md`, `.github/workflows/ci.yml`, issue templates, PR template, or `dependabot.yml` present in the checkout.

## 5. License & Attribution

- Original repository license: **MIT License**, `Copyright (c) 2026 Leon Helfinger`.
- Transformation requirements under MIT: preserve the original copyright notice and permission notice in `LICENSE`, clearly attribute the upstream origin in `NOTICE.md` and `README.md`, and remove branding implying official affiliation with the original author or with WhatsApp/Meta.

## 6. Transformation Decisions

- **New independent name**: **RelayDesk** (`relaydesk`) — trademark-safe, memorable, product-oriented.
- **Keep proven core**: Preserve Baileys multi-account engine, SQLite WAL + FTS5 persistence, writing-DNA profiler, outbox/drafts/reminders/tasks/analytics/automations/semantic memory, and all 72 existing MCP tools.
- **Add genuine value**:
  - MCP Resources (4 static + 2 URI templates) and 4 MCP Prompts with `read` scope enforcement.
  - `get_group_info` MCP tool (73 tools total) using live Baileys `groupMetadata` with local SQLite fallback.
  - Live tool/resource/prompt counts and accurate server info in `/api/mcp/status` and `/ready` readiness endpoint.
  - Fix every bug, false claim, and security finding listed in Section 4.
  - Add `bin/relaydesk.mjs` CLI wrapper, SVG brand identity, hardened Docker configuration, GitHub Actions CI, and complete community documentation.
