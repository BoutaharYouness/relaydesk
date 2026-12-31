# Health diagnostics and WhatsApp alerts

`GET /health` is the liveness endpoint. Unauthenticated callers get a small
summary (`status`, `uptime_seconds`, connected account counts, pending-QR
count). With an API key, the response also includes a `diagnostics` object.

```bash
curl -fsS -H "Authorization: Bearer $API_KEY" http://127.0.0.1:8080/health
```

## Diagnostics

The `diagnostics` object is best-effort and never blocks the health response:

- `storage.accessible`, `storage.free_bytes`, `storage.total_bytes` — storage
  mount check and filesystem capacity.
- `last_message_at`, `last_inbound_message_at` — newest message timestamp
  overall and newest incoming-only message timestamp.
- `seconds_since_last_message`, `seconds_since_last_inbound` — age of those
  timestamps.
- `last_connection_event_at` – last Baileys `connection.update` or QR event
  across all accounts.
- `last_connection_event_by_account` – map of account id to ISO timestamp of
  its latest connection/QR event.
- `accounts_inbound` – per-account list `{account_id, last_inbound_message_at,
  seconds_since_last_inbound}`; accounts with no inbound messages yet are
  included with `null`.
- `accounts_needing_qr` – account ids in `qr_ready` state.
- `warnings` – machine-readable warnings (`account_qr_ready`,
  `inbound_silence`, `storage_unavailable`, `database_unavailable`).
  `account_qr_ready` and `inbound_silence` carry the affected `account_id` so a
  single silent account does not mask healthy ones; if the grouped query is
  unavailable the endpoint falls back to the aggregate inbound timestamp.

These fields make the health endpoint useful to an external monitor: alert on
missing/non-200 responses, a recent connection event that is not `open`,
`accounts_needing_qr`, or a large `seconds_since_last_inbound`.

## WhatsApp alerts

The server can send its own health warnings to WhatsApp through an already
connected account. Set the destination(s) in the environment:

```bash
ALERT_WHATSAPP_TO=+15555550100
ALERT_WHATSAPP_ACCOUNT=default
INBOUND_SILENCE_ALERT_HOURS=24
ALERT_CHECK_INTERVAL_MS=60000
```

- `ALERT_WHATSAPP_TO` accepts comma-separated numbers or JIDs. Empty disables
  WhatsApp alert delivery (the monitor loop still starts and logs that alerts
  are disabled; `/health` diagnostics remain available).
- `ALERT_WHATSAPP_ACCOUNT` is optional; by default the first connected account
  sends the alert.
- A warning is sent once while it remains active and is re-armed when it clears.
  Warning state is in-memory, so a process restart can repeat an unresolved
  warning once.
- `INBOUND_SILENCE_ALERT_HOURS=0` disables the inactivity warning.

The alerts currently cover a **QR re-pair needed**, **no inbound messages for
more than N hours**, **storage unavailable**, and **database unavailable**.
They are sent as normal WhatsApp messages from the bridge, so they appear in
the configured destination chat and use the account's own history.

## True outage alerts

The bridge cannot send a WhatsApp message while its own host or service is
down. For uptime monitoring, add an external probe on `GET /health` and send
alerts through an independent channel, such as a separate WhatsApp account on
another device. The endpoint is intentionally cheap and returns 200 while the
process is alive.

The service also logs the last connection event time, so after a recovery the
`diagnostics.last_connection_event_at` value should be recent.

The repository does not currently include a GitHub-hosted uptime probe. See
[`BACKUPS.md`](BACKUPS.md) for backup, restore and smoke-check commands.

Authorized `/health` responses also include `outbox` counts (pending, sending,
sent, failed, cancelled), the current number of due `reminders`, and the
current `quiet_hours` window status (see `docs/SCHEDULING.md`).
