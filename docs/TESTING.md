# Testing and verification

RelayDesk is verified in two layers: automated offline tests (no WhatsApp
account required) and manual live-WhatsApp checks that must be run against a
real linked device before trusting a deployment.

## Automated checks

Use Node.js 20 or 22 (the supported runtime range). Native `better-sqlite3`
bindings may require `python3 make g++` on Linux when no prebuilt binary is
available.

```bash
npm ci
npm run typecheck
npm run build
npm test
npm audit --omit=dev
npm audit
```

Docker-based verification on a clean Node 20/22 image (no host Node version
dependency):

```bash
docker run --rm -v "$PWD:/src:ro" node:20-slim sh -c \
  "apt-get update && apt-get install -y --no-install-recommends python3 make g++ && \
   cp -r /src/. /app && cd /app && rm -rf node_modules dist && \
   npm ci --no-audit --no-fund && npm run typecheck && npm run build && npm test"
```

Repeat with `node:22-slim`.

### Docker Compose smoke, readiness and persistence

```bash
SKIP_WHATSAPP_INIT=true docker compose up -d --build
curl -fsS http://127.0.0.1:8080/ready
docker compose exec -T relaydesk node scripts/smoke.mjs --base-url http://127.0.0.1:8080
docker compose restart relaydesk
curl -fsS http://127.0.0.1:8080/ready
docker compose down -v --remove-orphans
```

The smoke script checks `/health`, `/profiles`, MCP initialization/tool listing,
and key tools such as `wait_for_messages` and `get_inbox`.

### Backup and restore check

```bash
npm run db:backup
npm run db:restore -- <backup-file> --confirm
npm run smoke -- --base-url http://127.0.0.1:8080
```

Restore refuses corrupt backups and refuses to overwrite a backup onto itself.
Stop the service before restoring.

## Manual WhatsApp verification (requires a real phone)

Automated CI cannot link a WhatsApp account or prove WhatsApp delivery. Perform
these checks on a staging instance with a dedicated test phone/account:

1. **Pairing and QR:** start RelayDesk with an empty `STORAGE_DIR`, open
   `/profiles` (or `/qr`), sign in, create/select an account, and scan the
   locally rendered SVG QR code with *WhatsApp → Linked devices → Link a
   device*. Confirm `/api/accounts` reports the account without exposing QR
   payloads and `GET /api/accounts/:id/qr.svg` works only with an admin key or
   browser session.
2. **Connection state:** confirm `get_connection_status` reports the account
   `connected: true`, `state: "open"`, and `account: "all"` returns per-account
   entries plus aggregate counts.
3. **Inbound message:** send a WhatsApp message from another phone to the
   linked number. Confirm it appears in the CRM/`get_chat_history`, updates
   `last_inbound_message_at` for that account in `/health`, and (if subscribed)
   arrives over MCP push/webhook events.
4. **Outbound text:** send a message via `send_whatsapp_message` (or a draft via
   `create_outbound_draft` → `send_outbound_draft` with `confirm: true`) to the
   other phone. Confirm it arrives exactly once, is recorded in chat history,
   and `get_message_delivery_status` reports `sent` then `delivered`/`read`
   after the recipient device acknowledges.
5. **Media and audio:** send an image/document using a file placed under
   `STORAGE_DIR/media` with a relative source (absolute/traversal paths must be
   rejected), then a remote media URL. Confirm `download_media`/`view_media`
   work; install `ffmpeg` (or `INSTALL_FFMPEG=true`) to verify audio → MP3
   conversion. Verify a group message and receipt behavior.
6. **Multi-account isolation:** link a second number, send/receive on each, and
   confirm messages/chats/drafts/outbox/reminders are scoped to the correct
   account. Delete the second account from the CRM and confirm its auth
   directory, prefixed media cache, and account-scoped DB rows are removed
   while the primary account's data remains.
7. **Restart persistence:** restart RelayDesk, confirm the account reconnects
   without re-pairing, chat/history/drafts/outbox survive, and no duplicate
   outbox sends occur.
8. **Draft/outbox failure paths:** with `OUTBOX_ENABLED=true`, enqueue a
   scheduled message and verify delivery after the delay; simulate an
   offline/blocked recipient and verify retry/backoff and visible error state.
9. **Safety controls:** verify opt-outs block sends, quiet hours defer sends,
   `OUTBOUND_CONFIRMATION=required` turns direct sends into drafts, and
   `send_media` rejects disallowed private URLs/local paths.
10. **Auth/session behavior:** verify browser login/logout, scoped key
    permissions, `403` for cross-origin cookie mutations, `401` for missing/
    invalid keys, and `404` for unknown MCP session ids. Do not use production
    contacts for destructive tests.

Record the RelayDesk version, Node version, phone/WhatsApp app version, Baileys
version, timestamps, and observed results for each step. Never report manual
checks as automated coverage.
