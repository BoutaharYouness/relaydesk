# Outbound safety controls

Outbound sending is one of RelayDesk's highest-risk capabilities. This guide
adds persistent opt-outs, an audit trail, and delivery-state reporting to the
outbound path.

## Do-not-contact opt-outs

Use the `set_outbound_opt_out` tool with a contact name, phone number or JID:

```json
{
  "recipient": "+15555550100",
  "opted_out": true,
  "reason": "asked not to be contacted"
}
```

The opt-out is stored in SQLite per account. `send_whatsapp_message` and
`send_media` refuse the send with an explanatory error; `send_reaction` is not
blocked. Set `"opted_out": false` to remove the block. `list_outbound_opt_outs`
shows the current list. An `account_id` of `*` in the table acts as a global
opt-out for all accounts.

## Audit trail

Successful and failed MCP sends write a row to the local `outbound_audit` table:
timestamp, account, tool, result (`sent`, `blocked`, `failed`), recipient JID,
message ID, and a short detail. Read it with `list_outbound_audit`.

Text previews in `detail` can contain message content. Treat that table as
private data. The audit trail is not yet a full MCP call log: only the outbound
send tools (`send_whatsapp_message`, `send_media`, `send_reaction`) write to it.

## Delivery status

Every successful send records `delivery_state: "sent"`. When Baileys reports a
message status update, the server maps it to `delivered` or `read` and stores
the latest state in `message_delivery`. `get_message_delivery_status` looks the
state up by message ID and reports `unknown` when no delivery record exists
(for example a message sent before delivery tracking or from another device).
The `send_whatsapp_message` and `send_media` responses include the initial
delivery state.

Receipts are best-effort and depend on WhatsApp delivering them to the linked
device. `sent` means the socket accepted the message; it does not prove the
recipient received it. For group chats, any participant's receipt records the
highest observed state. The state is persisted in SQLite, so it survives a
restart.

## Outbound transport and media hardening

- **Local media files:** `send_media` and draft media sources that reference a
  local file must be a relative path inside `STORAGE_DIR/media`. Absolute
  paths, drive/UNC paths, `..` traversal, null bytes and symlink escapes outside
  that directory are rejected. Use a filename relative to the media directory
  (for example `photo.jpg`).
- **Remote media URLs:** fetches reject non-http(s) schemes, resolve DNS and
  validate every resolved address before connecting, re-check the connected
  address to reduce rebinding, and block loopback/private/link-local/cloud
  metadata ranges unless `OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS=true`. Redirects are
  followed only after re-validating the new target, and sensitive headers are
  stripped on cross-origin redirects. Response bodies are size-capped and
  drained/aborted safely.
- **Account scoping:** mutation tools that accept an `account` argument reject
  `"all"`; pass a concrete account id/label/phone or omit it for the primary
  account. Read tools may use `"all"`.
- **Concurrency:** draft claims are atomic; an outbox worker crash cannot leave
  a draft stuck in `sending` (stale claims are recovered on startup and on each
  tick), and terminal draft/outbox states ignore late updates.

## Related controls

Draft-and-confirm approval, per-client read/send API scopes, quiet hours,
durable retries and the outbox are implemented in later layers. See
[`DRAFTS.md`](DRAFTS.md), [`ACCESS_CONTROL.md`](ACCESS_CONTROL.md) and
[`SCHEDULING.md`](SCHEDULING.md).
