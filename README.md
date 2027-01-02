<p align="center">
  <img src="assets/banner.svg" alt="RelayDesk — Self-hosted multi-account WhatsApp MCP gateway" width="100%" />
</p>

<p align="center">
  <img src="assets/logo.svg" alt="RelayDesk logo" height="44" />
</p>

<p align="center">
  <strong>Independent, self-hosted, multi-account WhatsApp MCP gateway &amp; contact intelligence CRM.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A520-0f766e?logo=node.js&logoColor=white" alt="Node.js 20+" />
  <img src="https://github.com/BoutaharYouness/relaydesk/actions/workflows/ci.yml/badge.svg" alt="CI" />
  <img src="https://img.shields.io/badge/MCP-Tools%20%7C%20Resources%20%7C%20Prompts-10b981" alt="MCP Capabilities" />
  <img src="https://img.shields.io/badge/Storage-SQLite%20WAL%20%2B%20FTS5-334155?logo=sqlite&logoColor=white" alt="SQLite WAL + FTS5" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white" alt="Docker Ready" />
  <img src="https://img.shields.io/badge/License-MIT-green.svg" alt="MIT License" />
</p>

---

## 1. Introduction

**RelayDesk** is a self-hosted Node.js + TypeScript gateway that connects one or more linked WhatsApp accounts to [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) clients. It combines multi-account WhatsApp messaging with a local-first contact intelligence CRM, writing-style profiling, outbound safety controls, durable scheduling, event-driven automations, semantic memory, and signed webhooks — all behind a single HTTP endpoint.

> RelayDesk is not affiliated with or endorsed by WhatsApp or Meta Platforms, Inc. Third-party attribution is documented in [`NOTICE.md`](NOTICE.md), and copyright notices are preserved in [`LICENSE`](LICENSE).

## 2. Features

- **Multi-account WhatsApp bridge**: Link multiple WhatsApp numbers through isolated `@whiskeysockets/baileys` sockets and auth directories, exposed via one shared `/mcp` (Streamable HTTP) and `/sse` (legacy SSE) endpoint.
- **Phone notification friendly**: Sockets set `markOnlineOnConnect: false` so linked devices stay quiet without silencing push notifications on your phone.
- **73 MCP tools + Resources + Prompts**: Full tool coverage for messaging, groups (`get_group_info`), media, reactions, profiles, inbox triage, drafts, scheduling, reminders, tasks, analytics, automations, semantic search, push subscriptions, and webhooks — plus 6 MCP resources/templates and 4 reusable workflow prompts.
- **Contact Intelligence CRM (`/profiles`)**: Zero-build responsive dashboard with Auth Wall, scrypt first-run password setup, writing-DNA style metrics, pinned notes/labels, follow-up queue, outbound approvals, pipeline, search, and local QR pairing (`/qr`).
- **Outbound safety & durability**: Persistent opt-out list, audit trail with key attribution, optional human-approval draft mode (`OUTBOUND_CONFIRMATION=required`), quiet hours deferral, and SQLite-backed outbox retries with exponential backoff.
- **Semantic memory**: Offline hashed n-gram vector embeddings (`hash-ngram-v1`) out of the box, or an optional compatible `/embeddings` endpoint.
- **Local-first SQLite WAL + FTS5**: Composite `(account_id, id)` message keys, trigger-synced full-text search, online integrity-checked backups, and graceful shutdown.
- **Production hardening**: Scoped API keys (`read` < `draft` < `send` < `admin`), session binding, HMAC-SHA256 `relaydesk_session` cookies, brute-force login lockout, HTTP security headers, explicit CORS header allowlist, per-IP rate limiting, log redaction, SSRF protection, and local SVG QR rendering.
- **Read-only Demo Mode**: Run `npm run demo` to launch a synthetic seeded workspace with zero live WhatsApp connections and blocked mutations.

## 3. Architecture & Usage Diagrams

### 3.1 Architecture Overview

```mermaid
flowchart LR
  MCP["MCP Clients"] -->|"Streamable HTTP /mcp or /sse"| S["RelayDesk Express Server"]
  UI["Browser Operator"] -->|"/profiles & /qr"| S
  S --> L["MCP Layer: 73 Tools · Resources · Prompts"]
  S --> R["REST API /api/* · /health · /ready"]
  L --> D["Domain Services (Profiles, Outbox, Tasks, Analytics, Semantic)"]
  R --> D
  L --> W["Multi-Account Baileys Manager"]
  D --> DB[("SQLite WAL + FTS5")]
  W --> DB
  W --> M["Media Store"]
  D --> E["Events → MCP Push & Signed Webhooks"]
```

Detailed design notes: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`PROJECT_ANALYSIS.md`](PROJECT_ANALYSIS.md), and [`ROADMAP.md`](ROADMAP.md).

### 3.2 End-to-end usage flow

```mermaid
flowchart TD
  A["1. Start RelayDesk<br/>Docker Compose or Node.js"] --> B["2. Open http://localhost:8080<br/>Landing page: live health, routes and aliases"]
  B --> C{"Who is using RelayDesk?"}
  C -->|"Browser operator"| D["3a. Unlock /profiles<br/>CRM_PASSWORD or first-run setup"]
  C -->|"MCP client / API"| E["3b. Connect to /mcp or /sse<br/>Authorization: Bearer scoped key"]
  D --> F["4. Pair WhatsApp account(s)<br/>/qr → WhatsApp → Linked devices"]
  F --> G["5. Messages arrive through Baileys<br/>stored in SQLite WAL + FTS5"]
  E --> G
  G --> H["6a. Work the CRM<br/>profiles · follow-up queue · pipeline · tasks · reminders · search"]
  G --> I["6b. Let MCP clients read, triage and answer<br/>writing briefs · drafts · scheduling · semantic memory"]
  H --> J["7. Outbound message<br/>direct send, draft approval or queued delivery"]
  I --> J
  J --> K["8. Deliver through the linked WhatsApp account<br/>scopes, opt-outs, quiet hours and audit enforced"]
  K --> L["9. React and observe<br/>events → MCP push / signed webhooks · automations · analytics"]
  L --> H
  L --> I
```

### 3.3 How outbound messages are sent

RelayDesk separates **composing** a message from **transmitting** it. The same guardrails apply to MCP clients and the CRM: scoped authentication, optional human confirmation, opt-out checks, quiet-hours deferral, reliable retry, and an audit entry with the acting key or browser session.

```mermaid
flowchart TD
  Start["Outbound request<br/>send_whatsapp_message · send_media · send_outbound_draft · CRM send"] --> Auth{"Valid credential<br/>and required scope?"}
  Auth -->|"No"| Deny["401 / 403<br/>Nothing sent"]
  Auth -->|"Yes"| Kind{"Is this a draft send?"}

  Kind -->|"Yes — draft_id"| Confirm{"confirm: true or<br/>human CRM approval?"}
  Confirm -->|"No"| Preview["Return preview<br/>status: confirmation_required<br/>Nothing sent"]
  Confirm -->|"Yes"| QuietDraft{"Quiet hours active<br/>and no admin force_now?"}
  QuietDraft -->|"Yes"| QueueDraft["Approve draft if needed<br/>Queue outbox item (reason: quiet_hours)<br/>Draft stays approved until delivered"]
  QuietDraft -->|"No"| Claim["Atomically claim draft<br/>pending / approved / failed → sending"]
  Claim --> SendDraft["Send through selected WhatsApp account"]
  SendDraft --> DraftOK{"Message transmitted?"}
  DraftOK -->|"Yes"| DraftSent["draft = sent<br/>message_id stored · audit sent"]
  DraftOK -->|"No, before transmission"| DraftFailed["draft = failed<br/>error stored · audit failed / blocked"]

  Kind -->|"No — direct send"| Required{"OUTBOUND_CONFIRMATION=required?"}
  Required -->|"Yes"| MakeDraft["Create pending draft<br/>status: confirmation_required<br/>Nothing sent"]
  Required -->|"No"| QuietDirect{"Quiet hours active<br/>and no admin force_now?"}
  QuietDirect -->|"Yes"| QueueDirect["Queue outbox item<br/>reason: quiet_hours<br/>status: queued"]
  QuietDirect -->|"No"| Guards["Preflight<br/>account · recipient · opt-out · media validation"]
  Guards --> Blocked{"Opted out or<br/>permanent error?"}
  Blocked -->|"Yes"| Block["Blocked / failed<br/>audit blocked or failed<br/>No automatic retry"]
  Blocked -->|"No"| Deliver["Send through selected WhatsApp account"]
  Deliver --> DirectOK{"Sent?"}
  DirectOK -->|"Yes"| Sent["status: sent<br/>message_id + delivery state<br/>audit sent"]
  DirectOK -->|"Transient error"| RetryQueue["Queue outbox item<br/>reason: retry · automatic backoff"]

  QueueDraft --> Worker["Outbox worker delivers when allowed"]
  QueueDraft --> Done["Return queued status to caller"]
  QueueDirect --> Done
  RetryQueue --> Done
  Preview --> Done
  MakeDraft --> Done
  DraftSent --> Done
  DraftFailed --> Done
  Block --> Done
  Sent --> Done
```

Key rules:

- **Scopes**: `send` is required for direct sends, reactions, `send_outbound_draft`, scheduling, and outbox retries. `create_outbound_draft` / `update_outbound_draft` / `cancel_outbound_draft` need `draft`.
- **Direct sends**: callable with `send` when `OUTBOUND_CONFIRMATION=off`. A recipient on the persistent opt-out list is always blocked.
- **Enforced confirmation**: with `OUTBOUND_CONFIRMATION=required`, `send_whatsapp_message` and `send_media` do not transmit; they create a `pending` draft and return `status: "confirmation_required"`.
- **Quiet hours**: during the configured window, direct sends and approved draft sends are queued in SQLite (`outbox`) and delivered after the window. Only an admin key can pass `force_now: true`; browser sessions, `send`-only keys, and the worker cannot bypass quiet hours.
- **Reactions**: `send_reaction` has no draft equivalent. In required mode it needs `confirm: true`; during quiet hours it returns `status: "quiet_hours"` instead of queueing.
- **Failure handling**: transient errors on a direct send are captured in the outbox for retry. A failed draft is persisted as `failed` only if the error happened before WhatsApp accepted the message; once transmitted, bookkeeping failures never cause a duplicate send.

### 3.4 Draft lifecycle

Drafts are stored in SQLite (`outbound_drafts`). A draft never sends itself: an MCP client must call `send_outbound_draft` with `confirm: true`, or a human must approve it in **Outbound Approvals** in the CRM.

```mermaid
stateDiagram-v2
    [*] --> pending: create_outbound_draft / required-mode send
    pending --> approved: human approves
    pending --> sending: send_outbound_draft confirm true
    pending --> rejected: reject
    pending --> cancelled: cancel
    pending --> expired: 24h TTL elapsed

    approved --> sending: CRM send now / outbox claim
    approved --> rejected: reject
    approved --> cancelled: cancel
    approved --> expired: TTL elapsed

    sending --> sent: WhatsApp accepted
    sending --> failed: error before transmission
    sending --> approved: transient retry / stale claim recovery

    failed --> approved: approve / edit and retry
    failed --> sending: send confirm true
    failed --> rejected: reject
    failed --> cancelled: cancel

    sent --> [*]
    rejected --> [*]
    cancelled --> [*]
    expired --> [*]
```

Draft behaviour:

- **Create**: text or media draft with resolved recipient, `created_by`, original body and optional reply target. Default lifetime is 24 hours (`OUTBOUND_DRAFT_TTL_MS`).
- **Edit**: only `pending` and `failed` drafts can be edited normally. Editing preserves `original_text`; approval locks the body and recipient, though the sender may supply a final `text`/`caption` override at send time.
- **Approve / send**: CRM approval records `approved_by` and can optionally send immediately. A send atomically claims the draft as `sending`, so concurrent sends and worker ticks cannot transmit it twice.
- **Human edit signals**: when an edited draft is successfully sent, the original vs final text is stored in `draft_edits` and returned by `get_writing_brief` as `recent_human_edits` — a few-shot signal of how the human rewrites replies.
- **Quiet hours**: approving/sending during quiet hours moves the draft to `approved` and queues an outbox item linked by `draft_id`; the worker marks the draft `sent` or `failed` after delivery.
- **Stale claims**: a draft stuck in `sending` for more than two minutes is recovered to `approved` on worker startup and each tick.
- **Terminal states**: `sent`, `rejected`, `cancelled` and `expired` drafts cannot be sent again. Reject/cancel are not allowed while `sending`.

### 3.5 Durable outbox, scheduling and reminders

The outbox is an in-process SQLite worker — no external queue is required. It delivers deferred, scheduled and retried outbound messages and updates any linked draft.

```mermaid
flowchart TD
  Src["Sources<br/>quiet hours · transient direct-send failure · schedule_message · draft send during quiet hours"] --> Pending["outbox item: pending<br/>payload + scheduled_for + reason + attempts"]
  Pending --> Tick["Worker tick every 10s<br/>refresh reminders · recover stale sending rows"]
  Tick --> Due{"Due and outside quiet hours?"}
  Due -->|"No, quiet hours"| Defer["Reschedule to next allowed time"]
  Defer --> Pending
  Due -->|"No, not due yet"| Pending
  Due -->|"Yes"| Claim["Atomic claim: pending → sending<br/>linked draft also claimed if draft_id"]
  Claim --> Send["Send text / media via WhatsApp account"]
  Send --> Outcome{"Result"}
  Outcome -->|"Success"| Sent["outbox = sent<br/>linked draft = sent<br/>audit sent · emit outbox.sent"]
  Outcome -->|"Transient failure<br/>and attempts left"| Retry["outbox = pending<br/>attempts + 1 · exponential backoff<br/>linked draft returns to approved"]
  Outcome -->|"Permanent failure or<br/>max attempts reached"| Failed["outbox = failed<br/>linked draft = failed<br/>audit blocked / failed · emit outbox.failed"]
  Retry --> Pending
  Failed --> Manual{"Operator action"}
  Manual -->|"retry_outbox_item / API retry"| Pending
  Manual -->|"cancel_outbox_item / API cancel"| Cancelled["outbox = cancelled"]
  Pending --> Manual2["Operator can cancel<br/>pending/failed item"]
  Manual2 --> Cancelled
```

Related scheduling and reminder features:

- **Reminders**: `create_reminder` stores local follow-ups (`time` or `if_no_reply` conditions); due reminders appear in `get_inbox` and `/api/reminders`, but RelayDesk never sends a WhatsApp message by itself when a reminder becomes due.
- **Scheduled sends**: `schedule_message` validates a delay between 5 seconds and 366 days, shifts out of quiet hours, and stores the full payload (including media source) in the outbox.
- **Manual controls**: `list_outbox`, `retry_outbox_item`, `cancel_outbox_item`, and the CRM/API outbox routes; `GET /health` (authorized) exposes outbox counts and quiet-hours status.
- **At-least-once delivery**: a crash between the WhatsApp send and the database update can theoretically duplicate a send; stale `sending` rows are recovered after two minutes.

### 3.6 Complete feature map

```mermaid
flowchart TB
  RD["RelayDesk<br/>self-hosted WhatsApp MCP gateway + contact intelligence CRM"]

  subgraph ACCESS["Access & security"]
    A1["Browser Auth Wall<br/>scrypt password · HMAC cookie session · logout"]
    A2["Scoped API keys<br/>read → draft → send → admin"]
    A3["Hardening<br/>rate limits · CORS allowlist · CSP headers · SSRF guard · same-origin mutations · login lockout"]
    A4["Audit attribution<br/>auth_label on sends, drafts and outbound audit"]
  end

  subgraph ENTRY["Entry points"]
    E1["Landing page /<br/>guide, routes, aliases, live health"]
    E2["CRM UI /profiles + QR /qr"]
    E3["MCP Streamable HTTP /mcp"]
    E4["Legacy SSE /sse + /messages"]
    E5["REST /api/* · /health · /ready · /media/:id"]
  end

  subgraph WA["WhatsApp connectivity"]
    W1["Multi-account Baileys manager<br/>isolated auth per account"]
    W2["Local QR pairing<br/>SVG rendered on server"]
    W3["Messaging<br/>text · media · groups · reactions · quoted replies"]
    W4["Inbound storage & sync<br/>composite message keys · history backfill"]
    W5["Phone-notification friendly<br/>markOnlineOnConnect: false"]
  end

  subgraph CRM["Contact intelligence CRM"]
    P1["Writing-DNA profiles<br/>style metrics · languages · topics · guidelines"]
    P2["Profile enrichment<br/>notes · labels · tags · relationship · pipeline"]
    P3["Follow-up queue<br/>unanswered chats · auto-draft all"]
    P4["Outbound Approvals<br/>edit · approve and send · reject"]
    P5["Workspace tools<br/>FTS5 search · tasks · reminders · analytics · MCP clients"]
    P6["Profile refresh lifecycle<br/>5-minute debounce · pending badge"]
  end

  subgraph OUT["Outbound safety & delivery"]
    O1["Draft workflow<br/>create · edit · approve · reject · cancel"]
    O2["Opt-out list + audit trail + delivery status"]
    O3["Quiet hours<br/>timezone-aware deferral"]
    O4["Durable outbox<br/>atomic claims · retries · backoff · cancel"]
    O5["Scheduled sends + follow-up reminders"]
    O6["Media checks<br/>size · SSRF · local path confinement"]
  end

  subgraph AUTO["Events & automation"]
    V1["Event bus<br/>message · draft · outbox · reminder · task · profile · account · automation"]
    V2["MCP push subscriptions<br/>notifications/message"]
    V3["Signed webhooks<br/>HMAC-SHA256 · retries · never follow redirects"]
    V4["Automation rules<br/>local-only actions: task, pin, mute, snooze, tag, reminder"]
  end

  subgraph INT["Intelligence & memory"]
    I1["SQLite WAL + FTS5<br/>full-text message search"]
    I2["Semantic memory<br/>offline hash embeddings or remote /embeddings"]
    I3["Writing briefs<br/>recent human edits as style signals"]
    I4["Conversation memories<br/>digests · context · recall tools"]
  end

  subgraph OPS["Operations"]
    X1["Docker Compose / Node CLI<br/>non-root container · named volume"]
    X2["Online backup + restore"]
    X3["Health, readiness, diagnostics<br/>alerts and monitoring hooks"]
    X4["Read-only demo mode<br/>seeded synthetic workspace"]
    X5["73 MCP tools · 6 resources/templates · 4 prompts"]
  end

  RD --> ACCESS
  RD --> ENTRY
  ENTRY --> WA
  ENTRY --> CRM
  ENTRY --> OUT
  WA --> OUT
  WA --> INT
  CRM --> INT
  OUT --> AUTO
  AUTO --> CRM
  CRM --> OUT
  INT --> AUTO
  RD --> OPS
```

Feature-to-surface summary:

| Domain | Primary surface | What it provides |
| :--- | :--- | :--- |
| Access & security | `/api/auth/*`, `/profiles`, API keys | CRM login, first-run setup, scoped keys, session binding, rate limits, audit attribution |
| WhatsApp connectivity | `/qr`, `/profiles`, `/mcp` | Multi-account pairing and sockets, inbound messages, groups, media, reactions, history sync |
| Contact intelligence CRM | `/profiles` | Writing-DNA profiles, notes/labels, follow-up queue, pipeline, approvals, tasks, reminders, analytics, search |
| Outbound safety | MCP outbound tools, `/api/outbound/*`, CRM | Drafts/approvals, opt-outs, audit, quiet hours, outbox retries, scheduled sends, delivery tracking |
| Events & automation | MCP push tools, webhooks, automations | Live notifications, signed HTTP webhooks, rule-based local actions, run logs |
| Intelligence | Search, semantic tools, profile tools | FTS5 keyword search, semantic message/memory search, writing briefs, conversation digests and memories |
| Operations | `/`, `/health`, `/ready`, CLI, Docker | Landing guide, health diagnostics, backups, restore, demo mode, containerized deployment |

## 4. Technologies

| Layer | Stack |
| :--- | :--- |
| Runtime & Language | Node.js `>=20` (tested on 20 & 22 in CI), TypeScript (`strict: true`, ESM) |
| MCP | `@modelcontextprotocol/sdk` `^1.32.3` (Streamable HTTP + SSE) |
| WhatsApp Protocol | `@whiskeysockets/baileys` `^7.3.1` |
| Persistence | `better-sqlite3` `^12.11.1` (WAL mode + FTS5 virtual tables) |
| HTTP & Security | Express 5, `cors`, `pino`, `zod` 4, custom security headers, SSRF guard, scrypt + HMAC-SHA256 |
| Frontend | Vanilla HTML/CSS/JS zero-build SPA (`/profiles`) + local SVG QR renderer |
| Container | Multi-stage `node:22-slim` Dockerfile, non-root `node` user, optional `ffmpeg` |

## 5. Requirements

- **Docker path**: Docker Desktop or Docker Engine + Docker Compose v2.24+ (the optional `.env` `env_file` long syntax requires Compose v2.24+; omit or adjust that block on older Compose).
- **Node.js path**: Node.js `20.x` or `22.x`, npm, and a C++ build toolchain (`python3`, `make`, `g++`) if compiling `better-sqlite3` from source.
- **Optional**: `ffmpeg` on `PATH` for `view_media` audio → MP3 conversion (or `INSTALL_FFMPEG=true` in Docker).

## 6. Installation (Node.js / CLI)

### One-command guided installer

```bash
node scripts/install.mjs
```

Automatically selects Docker Compose (when available) or Node.js, generates `.env` with scoped API keys and a `CRM_PASSWORD`, creates the data directory, starts the service, waits for `/health`, and runs the smoke test.

### Manual Node.js install

```bash
git clone https://github.com/BoutaharYouness/relaydesk.git
cd relaydesk
npm ci
cp .env.example .env
npm run build
npm start
```

### CLI commands (`bin/relaydesk.mjs`)

After `npm link` (or via `node bin/relaydesk.mjs`):

```bash
relaydesk start          # Start the production server
relaydesk demo           # Launch read-only showcase with seeded data
relaydesk health         # Run end-to-end health + MCP smoke probe
relaydesk backup         # Create an online integrity-checked SQLite backup
relaydesk restore <file> --confirm
relaydesk install        # Guided installer
relaydesk version        # Print version
```

For UI/API development without opening WhatsApp WebSockets:

```bash
SKIP_WHATSAPP_INIT=true npm run dev
```

## 7. Docker Installation

When upgrading an existing Compose deployment that used the old `./data` bind
mount, migrate its data to the named volume first; see
[`docs/INSTALL.md`](docs/INSTALL.md). The original directory is left untouched.

```bash
cp .env.example .env
# Edit .env to set CRM_PASSWORD and scoped API_KEYS before exposing publicly
docker compose up -d --build
```

Verify the running container:

```bash
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/ready
docker compose exec -T relaydesk node scripts/smoke.mjs --base-url http://127.0.0.1:8080
```

Enable optional `ffmpeg` inside the image for audio → MP3 conversion:

```bash
INSTALL_FFMPEG=true docker compose up -d --build
```

The Compose configuration runs as non-root user `node`, applies `no-new-privileges:true` and `cap_drop: [ALL]`, mounts `/tmp` as `tmpfs`, isolates traffic on `relaydesk_net`, and persists SQLite data, auth keys, and media in the Docker-managed `relaydesk_data` volume. Node.js installs use `./data` by default.

## 8. Configuration

All settings come from environment variables (see [`.env.example`](.env.example) and [`src/config.ts`](src/config.ts)):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | HTTP bind port and interface |
| `PUBLIC_URL` | `http://localhost:8080` | Base URL for links/SSE callbacks; `https://` enables `Secure` cookies & HSTS |
| `STORAGE_DIR` | `./data` (Node.js) / `/data` (Docker) | Persistent storage for SQLite DB (`db/whatsapp.db`), auth keys, logs, and media |
| `CRM_PASSWORD` | empty | Dedicated password for the `/profiles` Auth Wall |
| `API_KEY` | empty | Legacy single admin key for `/mcp`, `/sse`, `/messages`, and `/api/*` |
| `API_KEYS` | empty | Scoped keys: `label:scopes:token;...` (`read`, `draft`, `send`, `admin`). Non-blank with zero valid entries fails startup |
| `CORS_ORIGIN` | empty | Comma-separated origin allowlist for reads; empty = same-origin only |
| `RATE_LIMIT_RPM` | `120` | Per-IP requests/min on `/api`, `/mcp`, `/sse`, `/messages`, `/qr`, `/media` (`0` disables) |
| `MCP_SESSION_TTL_MS` | `1800000` | Idle Streamable HTTP MCP session expiry (30 min) |
| `MCP_MAX_SESSIONS` / `MCP_MAX_SSE_SESSIONS` | `200` / `100` | Concurrent MCP session caps (`503` beyond cap) |
| `TRUST_PROXY` | `loopback` | Express proxy trust for rate limiting, login lockout and secure cookies |
| `OUTBOUND_CONFIRMATION` | `off` | Set `required` to convert direct sends into drafts awaiting human approval |
| `QUIET_HOURS_START` / `END` / `TZ` | empty / `UTC` | Daily window deferring automated outbound sends into the outbox |
| `OUTBOX_ENABLED` | `true` | Durable scheduled & retry delivery worker |
| `WEBHOOKS_ENABLED` | `true` | Signed HTTP webhook dispatcher |
| `WEBHOOK_ALLOW_PRIVATE_IPS` | `true` | Allow localhost/private webhook targets after DNS validation (cloud metadata is always blocked; signed deliveries never follow redirects) |
| `OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS` | `false` | Block private/loopback/link-local fetches in `send_media` by default (DNS-validated SSRF protection; local files must be relative paths inside `STORAGE_DIR/media`) |
| `EMBEDDINGS_PROVIDER` | `hash` | Offline hashed n-grams or an external `/embeddings` endpoint |
| `SKIP_WHATSAPP_INIT` | `false` | Skip Baileys sockets for UI/API development |
| `DEMO_MODE` | `false` | Read-only showcase mode with seeded synthetic data |
| `LOG_LEVEL` | `warn` | Pino log level (`debug`, `info`, `warn`, `error`) |

## 9. WhatsApp Authentication & Session Setup

1. Open `http://localhost:8080`: the built-in landing page explains the project and links every entry point (`/profiles`, `/qr`, `/mcp`, `/sse`, `/health`, `/ready`, API routes and aliases). Click **Ouvrir le CRM** or go directly to `http://localhost:8080/profiles`.
2. If `CRM_PASSWORD` or `API_KEY` is set, sign in at the Auth Wall. If neither is set (and `API_KEYS` is empty), complete **First-time setup** in the browser (stored as an `scrypt` hash in SQLite).
3. Open **WhatsApp Accounts** (or visit `/qr` when authenticated) and scan the locally rendered SVG QR code from **WhatsApp → Linked devices → Link a device**.
4. To add a second number, create a new account in the CRM UI and scan its isolated QR code. Pairing payloads are rendered locally and never sent to third-party image hosts or leaked in `/api/accounts` JSON responses.

## 10. MCP Client Integration

### Streamable HTTP (Recommended)

```json
{
  "mcpServers": {
    "relaydesk": {
      "url": "http://localhost:8080/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_SCOPED_API_KEY"
      }
    }
  }
}
```

### Legacy SSE Transport

```json
{
  "mcpServers": {
    "relaydesk-sse": {
      "url": "http://localhost:8080/sse",
      "headers": {
        "Authorization": "Bearer YOUR_SCOPED_API_KEY"
      }
    }
  }
}
```

All linked accounts share the same endpoint. Pass `account` (id, label, phone number, or `"all"` on read tools); omitting it targets the primary account.

> Compatibility note: Verified against `@modelcontextprotocol/sdk` `^1.32.3` via Streamable HTTP (`scripts/smoke.mjs`) and automated MCP tests. Test against your exact client version when upgrading.

## 11. Available MCP Capabilities

### MCP Resources (read scope)

| URI | Description |
| :--- | :--- |
| `relaydesk://accounts` | Configured WhatsApp accounts & live states (no QR payloads) |
| `relaydesk://health` | Storage diagnostics, queue counts, and quiet hours |
| `relaydesk://inbox` | Unread inbox, due reminders, and active thread tasks |
| `relaydesk://analytics` | 30-day messaging & response summary |
| `relaydesk://contacts/{jid}/brief` | Contact writing brief & recent context (template) |
| `relaydesk://chats/{jid}/history` | Last 30 messages for a chat JID (template) |

### MCP Prompts

- `draft_style_matched_reply` — Fetch writing brief and draft a tone-matched reply.
- `daily_inbox_triage` — Prioritize unread chats, due reminders, and overdue tasks.
- `summarize_conversation` — Digest decisions, open loops, and durable memories.
- `follow_up_review` — Audit unanswered threads and propose reminders/tasks.

### MCP Tools (73 total)

Grouped by domain (every tool is enforced by `src/mcp/tool-scopes.ts`):

- **Accounts & sync (5)**: `list_whatsapp_accounts`, `get_connection_status`, `sync_whatsapp_data`, `sync_chat_history`, `sync_all_chats_history`
- **Messaging, groups & media (15)**: `get_unread_messages`, `get_chat_history`, `get_recent_messages_feed`, `wait_for_messages`, `get_all_chat_history`, `search_messages`, `list_recent_chats`, `search_chats`, `list_groups`, `get_group_info`, `download_media`, `view_media`, `send_whatsapp_message`, `send_media`, `send_reaction`
- **Outbound safety (4)**: `get_message_delivery_status`, `set_outbound_opt_out`, `list_outbound_opt_outs`, `list_outbound_audit`
- **Drafts & approvals (6)**: `create_outbound_draft`, `get_outbound_draft`, `list_outbound_drafts`, `update_outbound_draft`, `cancel_outbound_draft`, `send_outbound_draft`
- **Outbox & scheduling (4)**: `schedule_message`, `list_outbox`, `retry_outbox_item`, `cancel_outbox_item`
- **Reminders (4)**: `create_reminder`, `list_reminders`, `complete_reminder`, `cancel_reminder`
- **Push subscriptions (3)**: `subscribe_events`, `unsubscribe_events`, `get_event_subscription`
- **Webhooks (6)**: `create_webhook`, `list_webhooks`, `update_webhook`, `delete_webhook`, `list_webhook_deliveries`, `retry_webhook_delivery`
- **Thread tasks (5)**: `create_task`, `list_tasks`, `update_task`, `complete_task`, `delete_task`
- **Analytics (1)**: `get_analytics`
- **Automation rules (6)**: `create_automation_rule`, `list_automation_rules`, `update_automation_rule`, `delete_automation_rule`, `test_automation_rule`, `list_automation_runs`
- **Semantic memory (2)**: `semantic_search`, `index_semantic_memory`
- **Recall & memory (4)**: `get_conversation_digest`, `get_message_context`, `save_conversation_memory`, `list_conversation_memories`
- **Inbox workflow (3)**: `get_inbox`, `update_chat_workflow`, `mark_chat_read`
- **Contact profiles (5)**: `get_contact_profile`, `update_contact_profile`, `list_contact_profiles`, `rebuild_contact_profile`, `get_writing_brief`

## 12. REST API Overview

| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /` | Public | Browser landing page (HTML) explaining routes and aliases; status JSON for non-HTML clients; MCP root aliases when session headers are present |
| `GET /health` (`/status`) | Public (summary) / Key (full) | Liveness + optional diagnostics |
| `GET /ready` | Public | SQLite readiness probe (`200` / `503`) |
| `GET /api/auth/session` | Public | Auth/setup state |
| `POST /api/auth/setup` · `login` · `logout` | Public (rate-limited) | First-run setup, login, logout |
| `GET /api/mcp/status` | Read | Dynamic tool, resource, prompt, and push-client counts |
| `GET /api/accounts` | Read | List accounts (QR payloads redacted) |
| `POST /api/accounts` · `PUT /:id` · `DELETE /:id` | Admin / Session | Create/update/delete accounts; `is_primary` must be boolean |
| `GET /api/accounts/:id/qr.svg` | Admin / Session | Local SVG QR code (`read` keys get `403`) |
| `GET /api/profiles` · `GET /api/search` · `GET /api/analytics` | Read | CRM profiles, FTS5 search, analytics |
| `GET /api/outbound/drafts` · `/api/outbox` · `/api/tasks` | Read / Admin | Operational management APIs |
| `GET /media/:messageId` | Read / Session | On-demand decrypted media (`private, no-store`) |

## 13. Examples

Check health and readiness:

```bash
curl -s http://localhost:8080/health | jq
curl -s http://localhost:8080/ready | jq
```

Query MCP status with a read-scoped key:

```bash
curl -s -H "Authorization: Bearer $READER_TOKEN" http://localhost:8080/api/mcp/status | jq
```

Create an online backup before upgrades:

```bash
npm run db:backup
```

## 14. Troubleshooting

- **QR page stuck connecting**: Ensure your host has outbound WebSocket access to WhatsApp servers and check `docker compose logs -f relaydesk`.
- **`better-sqlite3` binding missing on local Node.js**: Use Node 20 or 22 (recommended) or rebuild native bindings (`npm rebuild better-sqlite3`). On bleeding-edge Node versions without prebuilt binaries, use Docker Compose.
- **No audio MP3 conversion in `view_media`**: Install `ffmpeg` locally or build Docker with `INSTALL_FFMPEG=true`.
- **Phone notifications silenced**: RelayDesk sets `markOnlineOnConnect: false` automatically; verify you are not running another bridge socket with the same linked device.
- **Lost browser CRM password**: Set a new `CRM_PASSWORD` environment variable (takes precedence) or remove the `crm_password_v1` row from `app_meta` in SQLite.

See [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) for detailed logs and recovery steps.

## 15. Security Guidelines

- Always set `CRM_PASSWORD` and scoped `API_KEYS` before exposing RelayDesk beyond localhost. A non-blank `API_KEYS` with no valid entries fails closed at startup.
- Terminate TLS at a reverse proxy and set `PUBLIC_URL=https://...` so cookies gain `Secure` and HSTS is enabled.
- Browser-authenticated mutations under `/api` require same-origin requests (cross-origin cookie mutations get `403`). `CORS_ORIGIN` only widens read access; do not rely on it for CSRF protection.
- Treat `send_media` local sources as relative paths inside `STORAGE_DIR/media`; absolute paths and traversal/symlink escapes are rejected. Remote media and webhook targets are DNS-validated against SSRF; signed webhooks never follow redirects.
- Enable `OUTBOUND_CONFIRMATION=required` to require human approval before client-initiated sends.
- MCP session ids are bound to the credential that opened them and active sessions are capped (`MCP_MAX_SESSIONS`, `MCP_MAX_SSE_SESSIONS`); unknown session ids return `404`.
- **Storage note**: SQLite WAL files and Baileys auth keys in `STORAGE_DIR` are **not encrypted at rest** by RelayDesk. Protect the volume with OS/disk encryption and `chmod 700`.
- Report vulnerabilities privately — see [`SECURITY.md`](SECURITY.md).

## 16. Development Guide

```bash
npm ci
npm run typecheck
npm run build
SKIP_WHATSAPP_INIT=true npm run dev
```

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) before opening pull requests.

## 17. Testing

```bash
npm run typecheck && npm run build && npm test
npm run test:coverage
```

Tests use Node's built-in test runner (`node --import tsx --test`). Live WhatsApp WebSocket tests are excluded by design because they require real phone credentials; all core subsystems, MCP tools/resources/prompts, auth/same-origin/scope guards, SSRF/webhook hardening, draft/outbox state-machine regressions, rate limits, backups, and demo mode are tested offline against isolated temp SQLite databases. See [`docs/TESTING.md`](docs/TESTING.md) or the test suite for manual WhatsApp verification steps.

## 18. Roadmap

See [`ROADMAP.md`](ROADMAP.md) for implemented v1.0.0 capabilities and planned v1.1 / v1.2 milestones.

## 19. Additional Documentation

- [`docs/ACCESS_CONTROL.md`](docs/ACCESS_CONTROL.md) — Scoped API keys
- [`docs/DRAFTS.md`](docs/DRAFTS.md) — Outbound approval workflow
- [`docs/SCHEDULING.md`](docs/SCHEDULING.md) — Quiet hours, outbox & reminders
- [`docs/EVENTS.md`](docs/EVENTS.md) — Events, push subscriptions & signed webhooks
- [`docs/AUTOMATIONS.md`](docs/AUTOMATIONS.md) — Event-driven automation rules
- [`docs/SEMANTIC_MEMORY.md`](docs/SEMANTIC_MEMORY.md) — Embeddings & semantic search
- [`docs/BACKUPS.md`](docs/BACKUPS.md) — Backup & restore guide
- [`docs/DEMO_MODE.md`](docs/DEMO_MODE.md) — Read-only demo showcase
- [`docs/MONITORING.md`](docs/MONITORING.md) — Health diagnostics & alerts
- [`docs/TESTING.md`](docs/TESTING.md) — Automated checks and manual WhatsApp verification
- [`docs/PROFILE_REFRESH.md`](docs/PROFILE_REFRESH.md) — Contact profile refresh lifecycle

## 20. License & Attribution

Licensed under the [MIT License](LICENSE).

- Copyright (c) 2026 RelayDesk Maintainer
- See [`NOTICE.md`](NOTICE.md) for third-party attribution and trademark notices.
