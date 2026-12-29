# Roadmap — RelayDesk

This roadmap clearly distinguishes **implemented capabilities** from **planned future work**. Items are only listed as completed once verified in the codebase.

## Implemented (current package version 1.0.0)

- [x] Independent **RelayDesk** identity, SVG visual branding (`logo.svg`, `logo-icon.svg`, `banner.svg`), CLI wrapper (`bin/relaydesk.mjs`), and MIT attribution (`NOTICE.md`).
- [x] Multi-account WhatsApp Web bridge via `@whiskeysockets/baileys` with isolated auth directories and `markOnlineOnConnect: false`.
- [x] Local-first SQLite WAL persistence with composite `(account_id, id)` primary keys, FTS5 search + triggers, online backup and restore scripts.
- [x] **73 MCP tools** (including new `get_group_info` with live Baileys metadata + local fallback), hierarchical scoped API keys (`read`, `draft`, `send`, `admin`), and dynamic tool/resource/prompt counts.
- [x] **MCP Resources** (`relaydesk://accounts`, `relaydesk://health`, `relaydesk://inbox`, `relaydesk://analytics`, `relaydesk://contacts/{jid}/brief`, `relaydesk://chats/{jid}/history`).
- [x] **MCP Prompts** (`draft_style_matched_reply`, `daily_inbox_triage`, `summarize_conversation`, `follow_up_review`).
- [x] Contact Intelligence CRM UI at `/profiles` with Auth Wall, scrypt first-run setup, writing-DNA profiles, follow-up queue, outbound approvals, pipeline, search, and honest audio/voice labeling.
- [x] Outbound safety: opt-out list, audit trail with key attribution, draft-and-confirm mode, quiet hours, durable outbox retries.
- [x] Reminders, thread-level tasks, inbox workflow, analytics + health snapshots, safe local automation rules, semantic memory (local hashed embeddings plus optional compatible remote endpoint).
- [x] Event bridge, MCP `notifications/message` push subscriptions, signed HTTP webhooks with retries.
- [x] Security hardening: HTTP security headers, explicit CORS headers, single consolidated rate-limit layer on `/api`, encoded `/qr` redirect, raw QR redaction across all account endpoints, cloud-metadata SSRF blocking, private-IP guard for outbound media, graceful HTTP server shutdown.
- [x] Honest `/qr` pairing page (removed fabricated pairing code hash and unsupported audio-transcription and SQLite-encryption claims).
- [x] Hardened `Dockerfile`, `docker-compose.yml` (`no-new-privileges`, `cap_drop: ALL`, `tmpfs`), clean `.dockerignore`, GitHub Actions CI, issue/PR templates, and Dependabot config.

## Planned (v1.1 — Operations & Security)

- [ ] Optional **real** WhatsApp phone-number pairing code flow via Baileys `requestPairingCode` (opt-in from authenticated CRM UI).
- [ ] Optional audio transcription provider (disabled by default, with explicit status reporting).
- [ ] Runtime API key management UI & encrypted key storage (replacing env-only rotation).
- [ ] Per-key rate limiting and per-account / per-chat API key scopes.
- [ ] Configurable SQLite encryption-at-rest guidance & optional SQLCipher adapter evaluation.
- [ ] Structured OpenTelemetry / Prometheus `/metrics` exporter for observability stacks.

## Planned (v1.2 — Collaboration & UX)

- [ ] Optional modular frontend build (TypeScript + Vite) to break up `public/app.js` into maintainable components.
- [ ] Multi-user CRM RBAC with individual operator accounts and audit attribution.
- [ ] Group management actions with confirmation guards (update group subject/description).
- [ ] Automated end-to-end Playwright smoke suite for the `/profiles` Auth Wall and key flows.
