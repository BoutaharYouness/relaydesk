# Architecture — RelayDesk

RelayDesk is a self-hosted, single-process Node.js + TypeScript service that bridges one or more WhatsApp Web multi-device sessions to MCP clients over the Model Context Protocol, while providing a local-first contact intelligence CRM and operational REST API.

## High-Level System Architecture

```mermaid
flowchart TB
  subgraph Clients["External Clients"]
    MCP["MCP Clients (desktop and custom clients)"]
    Browser["Browser Operator (/profiles, /qr)"]
    WHReceiver["Webhook Receivers (HTTPS)"]
  end

  subgraph Server["RelayDesk Express Server"]
    SecHdr["Security Headers & CORS"]
    Rate["Rate Limiter & Log Redactor"]
    Auth["Scoped API Key & Session Auth"]
    Transports["Streamable HTTP (/mcp) & Legacy SSE (/sse)"]
    REST["REST API (/api/*, /health, /ready, /media/*)"]
    Static["CRM UI (/profiles)"]
  end

  subgraph MCPLayer["MCP Layer (src/mcp/)"]
    Tools["73 Tools (scope-guarded)"]
    Resources["Resources & Templates (read scope)"]
    Prompts["4 Workflow Prompts"]
    Push["Push Subscriptions (notifications/message)"]
  end

  subgraph Core["Domain Services (src/)"]
    Profiles["Profile & Writing-DNA Engine"]
    Outbound["Safety Controls, Drafts, Outbox & Quiet Hours"]
    Ops["Reminders, Tasks, Workflow & Analytics"]
    Events["Event Bridge & Automation Engine"]
    Semantic["Embeddings & Semantic Memory"]
    Webhooks["Signed Webhook Dispatcher"]
  end

  subgraph WA["WhatsApp Layer (src/whatsapp/)"]
    Manager["Multi-Account Baileys Manager"]
    Media["On-Demand Media Decrypt & SSRF-Safe Loader"]
    QR["Local SVG QR Renderer"]
  end

  subgraph Storage["Local Persistent Storage (STORAGE_DIR)"]
    DB[("SQLite WAL + FTS5 (db/whatsapp.db)")]
    AuthFiles["Per-Account Auth Keys (auth_info/, accounts/*/auth_info/)"]
    MediaFiles["Media Cache (media/)"]
  end

  MCP --> SecHdr
  Browser --> SecHdr
  SecHdr --> Rate --> Auth
  Auth --> Transports --> MCPLayer
  Auth --> REST --> Core
  Auth --> Static
  Tools --> Core
  Tools --> WA
  Resources --> Core
  Resources --> WA
  Core --> DB
  WA --> DB
  WA --> AuthFiles
  WA --> MediaFiles
  Events --> Push
  Events --> Webhooks --> WHReceiver
```

## Module Map

| Directory / File | Responsibility |
| :--- | :--- |
| `bin/relaydesk.mjs` | CLI entrypoint (`start`, `demo`, `health`, `backup`, `restore`, `install`, `version`, `help`) |
| `src/index.ts` | Process bootstrap, directory setup, DB init, HTTP bind, WA startup, workers, graceful shutdown |
| `src/config.ts` | Centralized environment-variable parsing, path resolution, security flags, defaults |
| `src/logger.ts` | Structured `pino` logger with credential path redaction (`relaydesk`) |
| `src/version.ts` | Single source of truth reading `package.json` version |
| `src/server.ts` | Express app wiring, transports (`/mcp`, `/sse`, `/messages`), `/health`, `/ready`, static CRM |
| `src/api-keys.ts` | Hierarchical scoped key parser (`read` < `draft` < `send` < `admin`) |
| `src/middleware/` | Security headers, API key & CRM session auth, scrypt credential store, login lockout, rate limiter, URL/session redactor |
| `src/db/` | SQLite WAL schema, inline migrations, composite `(account_id, id)` primary keys, FTS5 triggers, cleanup helpers |
| `src/whatsapp/` | Multi-account Baileys socket manager, parser, outbound media loader (SSRF-guarded), MP3 helper, reaction & quote helpers, local QR SVG |
| `src/profiles/` | Statistical writing-DNA metrics and smart profile merge preserving pinned fields |
| `src/mcp/` | `McpServer` factory, tool scope guard, formatters, media blocks, long-poll waiter, **73 tools**, **resources**, **prompts** |
| `src/routes/` | Express routers for auth, accounts, QR pairing, profiles, search/MCP status, drafts, outbox, tasks, analytics, semantic memory |
| `public/` | Zero-build browser CRM SPA served at `/profiles` |
| `scripts/` | Install wizard, demo launcher, smoke probe, online SQLite backup & restore |
| `assets/` | SVG visual identity (`logo.svg`, `logo-icon.svg`, `banner.svg`) |

## Request & Message Flows

### Inbound WhatsApp Message
1. Account-specific `WASocket` receives `messages.upsert`.
2. `src/whatsapp/parser.ts` extracts text, media metadata, sender phone/JID, and raw payload.
3. `src/db/messages.ts` inserts into `messages` with composite PK `(account_id, id)`; FTS5 triggers update `messages_fts`.
4. `src/profiles/service.ts` increments the pending-message count and marks the profile for refresh.
5. `src/events.ts` emits `message.received` to:
   - active `wait_for_messages` long-pollers,
   - MCP `notifications/message` push subscribers,
   - `automations.ts` (never sends WhatsApp messages),
   - `webhooks.ts` (HMAC-SHA256 signed delivery queue with backoff).

### Outbound Message with Safety Controls
1. An MCP client calls `send_whatsapp_message` or `send_media` (requires `send` scope).
2. `outbound-controls.ts` verifies the recipient is not on `outbound_optouts`.
3. If `OUTBOUND_CONFIRMATION=required`, a pending draft is created instead of sending (`status: "confirmation_required"`).
4. If quiet hours are active (`quiet-hours.ts`), the message is queued in `outbound_outbox` until the window ends.
5. Otherwise, Baileys sends the message; transient disconnects capture the item into `outbound_outbox` for exponential-backoff retry.
6. Every action writes an audit row in `outbound_audit` attributed to `auth_label`.

### MCP Capabilities
- **Tools (73)**: Full operational surface across accounts, messaging, groups (`get_group_info`), outbound safety, drafts, outbox, reminders, push subscriptions, webhooks, tasks, analytics, automations, semantic memory, recall, inbox workflow, and contact profiles.
- **Resources**:
  - `relaydesk://accounts` — Linked accounts and live connection states (no QR payloads).
  - `relaydesk://health` — Storage, queue counts, quiet hours, and diagnostics.
  - `relaydesk://inbox` — Active unread inbox with due reminders and open tasks.
  - `relaydesk://analytics` — 30-day messaging & response summary.
  - `relaydesk://contacts/{jid}/brief` — Writing brief for a contact or group.
  - `relaydesk://chats/{jid}/history` — Recent messages for a conversation.
- **Prompts**:
  - `draft_style_matched_reply`
  - `daily_inbox_triage`
  - `summarize_conversation`
  - `follow_up_review`

## Security Boundaries

- **Authentication**: Constant-time comparison for API keys (`API_KEY`, `API_KEYS`) and passwords (`CRM_PASSWORD`, or scrypt hash in `app_meta`). Stateless HMAC-SHA256 `relaydesk_session` cookies (`HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS).
- **Authorization**: Hierarchical scopes (`read` < `draft` < `send` < `admin`) enforced per MCP tool, per MCP resource (`read`), and per REST method. Unknown tools default to `admin`.
- **Session isolation**: Streamable HTTP and SSE sessions bind to the originating key's `label`; cross-key reuse returns `403`.
- **Network & Browser Hardening**: Security response headers (`nosniff`, `DENY`, `Referrer-Policy`, `Permissions-Policy`, conditional `HSTS`), explicit CORS header allowlist, per-IP rate limiting, brute-force login lockout (5 failures / 15 min), URL/session log redaction, cloud-metadata SSRF blocking in webhooks and outbound media, and optional private-IP blocking for outbound media.
- **QR & Media Privacy**: Pairing QR codes render locally to SVG; raw QR payloads are omitted from `/api/accounts` responses (including create/update/reconnect). Decrypted media is served with `Cache-Control: private, no-store`.
- **Storage Truthfulness**: SQLite is stored in local WAL mode and is **not encrypted at rest** by RelayDesk. Operators must protect `STORAGE_DIR` using host filesystem/volume encryption and restrictive permissions (`0700`).

## Deployment Topology

- **Single container (recommended)**: `docker compose up -d --build` mounts the Docker-managed named volume `relaydesk_data` at `/data`, runs as non-root `node` user with `no-new-privileges`, drops Linux capabilities (`cap_drop: ALL`), and exposes port `8080` behind a reverse proxy or tunnel (TLS termination recommended).
- **Node.js host / systemd**: `npm ci && npm run build && npm start` or `relaydesk start`.
- **Demo mode**: `DEMO_MODE=true` forces read-only REST, read-scope MCP, skips WhatsApp sockets and background writers, and seeds synthetic data into an isolated storage directory.
