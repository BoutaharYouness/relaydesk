# Changelog

All notable changes to **RelayDesk** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/).

## [Unreleased]

Current RelayDesk changes. Third-party notices and preserved
copyrights are documented in [`NOTICE.md`](NOTICE.md) and [`LICENSE`](LICENSE).

### Added
- **Independent identity & branding**: Renamed product, package, MCP server, logger, cookie (`relaydesk_session`), webhook user-agent (`relaydesk-webhooks/1.0`), and Docker stack to `relaydesk`. Added SVG logo suite (`assets/logo.svg`, `assets/logo-icon.svg`, `assets/banner.svg`).
- **CLI wrapper (`bin/relaydesk.mjs`)**: `relaydesk start | demo | install | health | backup | restore | version | help`.
- **MCP Resources (`src/mcp/resources.ts`)**: `relaydesk://accounts`, `relaydesk://health`, `relaydesk://inbox`, `relaydesk://analytics`, `relaydesk://contacts/{jid}/brief`, and `relaydesk://chats/{jid}/history` with `read` scope enforcement.
- **MCP Prompts (`src/mcp/prompts.ts`)**: `draft_style_matched_reply`, `daily_inbox_triage`, `summarize_conversation`, and `follow_up_review`.
- **`get_group_info` MCP tool** (`src/mcp/tools/messaging.ts`): Fetches live Baileys group metadata (subject, description, owner, participants, announce/restrict flags) with local SQLite cache fallback (73 tools total).
- **Readiness endpoint (`GET /ready`)**: Verifies SQLite database connectivity cleanly for orchestrators.
- **Dynamic MCP status metadata (`GET /api/mcp/status`)**: Reports real registered tool, resource, and prompt counts plus live push subscriber count instead of hardcoded constants.
- **Security headers middleware (`src/middleware/security-headers.ts`)**: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control`, and HTTPS-only HSTS.
- **SSRF protection (`src/middleware/url-safety.ts`)**: Blocks cloud metadata hosts across webhooks and outbound media fetches, and blocks loopback/private IPs in outbound media by default (`OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS=false`). Added `WEBHOOK_ALLOW_PRIVATE_IPS` toggle.
- **Governance & CI**: Added `PROJECT_ANALYSIS.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `NOTICE.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.github/workflows/ci.yml`, issue/PR templates, and `dependabot.yml`.
- **New test suites**: `tests/mcp-resources-prompts.test.ts` and `tests/security-hardening-v2.test.ts`.

### Changed
- Updated RelayDesk branding across public documentation, installer output, deployment examples, and interface labels; corrected outdated release and monitoring guidance.
- **Graceful HTTP shutdown**: `startServer()` returns `{ app, server }` and `src/index.ts` closes active HTTP sockets cleanly on `SIGINT`/`SIGTERM`.
- **CORS configuration**: Replaced wildcard `allowedHeaders`/`exposedHeaders` with explicit allowlists including `Mcp-Session-Id` and rate-limit headers.
- **Consolidated rate limiting**: Removed redundant duplicate `express-rate-limit` middleware from `/api` (already guarded by `createRateLimiter`).
- **Docker hardening**: Added OCI labels, `no-new-privileges`, `cap_drop: ALL`, `/tmp` tmpfs, dedicated bridge network, and healthcheck in `docker-compose.yml`.
- **Honest UI & pairing page**: Updated `/profiles` CRM and `/qr` pairing page to reflect actual capabilities (standard local SQLite WAL storage and no unsupported audio-transcription claims).

### Fixed
- **Removed fabricated pairing code on `/qr`**: Deleted the fake FNV-hash pairing code generator from `src/routes/qr.ts`.
- **Removed unsupported audio-transcription and database-encryption claims** from `src/routes/qr.ts` and `public/app.js`.
- **Fixed raw QR leak on account mutations**: `POST /api/accounts`, `PUT /api/accounts/:id`, and `POST /api/accounts/:id/reconnect` now sanitize `live` status with `presentAccountStatus()`.
- **Fixed unencoded `/qr` redirect**: Properly URL-encoded and validated relative `next` parameter on `/qr` auth redirect.
- **Fixed wrong fallback port**: Changed `localhost:8787` fallback in `src/routes/insights.ts` to `getPort()` (`8080`).
- **Cleaned `.dockerignore`**: Removed unrelated local directory entries (`WA Landing`, `cv-resume-builder-mcp`).
