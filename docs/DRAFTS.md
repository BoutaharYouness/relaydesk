# Draft-and-confirm outbound sending

Outbound messages can be split into two steps: an MCP client **drafts** a message,
a human **approves** it, and only then is it sent. Direct sends remain
available; confirmation can be enforced per deployment.

## Two ways to use it

1. **Always available, opt-in per send.** Call `create_outbound_draft` (or the
   CRM's Outbound Approvals review of a client-created draft), then
   `send_outbound_draft` with `confirm: true`.
2. **Enforced deployment-wide.** Set:

   ```bash
   OUTBOUND_CONFIRMATION=required
   ```

   With this mode, `send_whatsapp_message` and `send_media` do **not send**.
   They create a pending draft and return:

   ```json
   {
     "status": "confirmation_required",
     "sent": false,
     "draft": {
       "draft_id": "draft_ab12cd34ef56ab78",
       "status": "pending",
       "recipient_jid": "15555550100@s.whatsapp.net",
       "text": "Hi Maya, are we still on for tomorrow?",
       "created_by": "assistant"
     },
     "next_step": "Show this draft to the user; ... call send_outbound_draft with confirm: true ..."
   }
   ```

   `send_reaction` has no draft equivalent; in required mode it returns
   `confirmation_required` unless called with `confirm: true`.

`OUTBOUND_CONFIRMATION=off` is the default and preserves the previous direct
send behavior.

## MCP tools

| Tool | Scope | Behavior |
| :--- | :--- | :--- |
| `create_outbound_draft` | `draft` | Create a text or media draft without sending. Resolves the recipient JID. Returns the draft and instructions. |
| `get_outbound_draft` | `read` | Read one draft and its status/edit state. |
| `list_outbound_drafts` | `read` | List drafts, `pending` by default; `status: "all"` for history. |
| `update_outbound_draft` | `draft` | Edit text/caption/recipient of a pending draft. Keeps the original text. |
| `cancel_outbound_draft` | `draft` | Cancel a pending draft. |
| `send_outbound_draft` | `send` | Preview when `confirm` is not `true`; with `confirm: true` sends the draft (optionally with edited `text`/`caption`). |

`get_writing_brief` now also returns `recent_human_edits`: up to five
`{original_draft, sent_version, edited_at}` pairs for that chat, so an MCP client
can see how the human tends to rewrite its drafts. A note explains that these
are direction signals, not content to copy.

### Typical MCP client flow

1. Call `get_writing_brief` for the contact.
2. Call `create_outbound_draft` (or `send_whatsapp_message` in required mode,
   which returns a draft).
3. Show the draft text to the user and wait for their approval.
4. If the user wants changes, either pass the edited text to
   `send_outbound_draft` (`text` or `caption`) or call `update_outbound_draft`
   and confirm again.
5. Call `send_outbound_draft` with `confirm: true`.
6. If the send fails, the draft becomes `failed` with an `error`; once the
   connection is back, approve/retry it. If the draft is `expired`,
   `cancelled`, `rejected` or `sent`, a new draft is required.

Draft content is never sent automatically by the server.

## Draft lifecycle

```text
pending ──approve──▶ approved ──claim──▶ sending ──▶ sent
   │                    │                 │
   ├──send(confirm)─────┘                 └──send error──▶ failed (editable / retryable)
   ├──reject──▶ rejected
   ├──cancel──▶ cancelled
   ├──expire──▶ expired
   └──send error──▶ failed (editable / retryable)
```

- Default lifetime is 24 hours (`OUTBOUND_DRAFT_TTL_MS`, minimum 60 seconds).
  Reading or listing an expired pending/approved draft reports
  `status: "expired"` **without mutating the stored row** (so read-scoped keys
  stay read-only). The write paths (approve/update/claim) enforce the same
  expiry check and refuse expired drafts; a later write path may persist the
  terminal `expired` state.
- Only `pending` and `failed` drafts are editable through normal edit paths.
  Approval locks the body and recipient; edit/re-approve attempts on `approved`
  drafts are refused. A sender may supply a final `text`/`caption` at send time
  (`send_outbound_draft` body override / CRM save-and-send); that final body is
  sent and, if it differs, recorded as a human edit signal.
- A send (direct or outbox retry) atomically claims the draft as `sending`.
  Concurrent sends, rejects, cancels and expiry cannot touch a `sending` draft.
  A transient outbox retry returns the draft to `approved`.
- Once a message has been transmitted, later local bookkeeping failures never
  mark the draft `failed` or requeue it for a duplicate send. If a process
  crashes while a draft is `sending`, stale claims older than two minutes are
  recovered to `approved` on worker startup and each tick.
- `reject` only accepts `pending`/`approved`/`failed`; `cancel` does not allow
  `sent`, `sending`, `rejected` or `expired`; rejecting an already-rejected
  draft is idempotent. The outbox refuses to retry cancelled items.
- Sending an already-sent draft is refused; the sent message id is returned.
- MCP mutation tools that take `account` reject `"all"`; outbox `retry` ignores
  non-retryable terminal states. REST `send` flags on approve/send endpoints and
  `is_primary` on accounts must be real booleans, not truthy strings.

## Human approval in the CRM

The `/profiles` rail has an **Outbound approvals** button with a pending
badge. The view lists drafts (filters: Pending, Approved, Sending, Sent, Failed,
All) and shows recipient, account, creating key, time, media details and errors.

For `pending`/`failed` drafts a human can:

- edit the draft in place and click **Save edit**;
- click **Approve & send** (saves any unsaved edit first, then approves and
  sends);
- click **Reject**.

For approved drafts (body locked) a human can click **Send now** or **Reject**.
A draft that is currently `sending` shows its state without action buttons.

The Follow-Up queue's **Approve & Send** creates a real outbound draft for the
previewed reply and sends it through the same approval endpoint;
**Auto-draft all** creates pending drafts for the queue so they can be reviewed
in Outbound Approvals.

Draft changes are pushed live over the existing SSE stream
(`draft_updated`), so badges and the view refresh when a client creates a
draft. Browser sessions are required for approvals/mutations; the API is:

| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/outbound/drafts?status=pending&account_id=&limit=` | `read` | List drafts + `pending_count` |
| `GET /api/outbound/drafts/:id` | `read` | One draft |
| `POST /api/outbound/drafts` with `{account_id, recipient, text}` | `admin` / browser | Create a pending human-authored text draft |
| `PATCH /api/outbound/drafts/:id` with `{text}` or `{caption}` / `{recipient}` | `admin` / browser | Save an edit |
| `POST /api/outbound/drafts/:id/approve` with `{send: false}` or `{send: true}` | `admin` / browser | Approve, optionally send immediately |
| `POST /api/outbound/drafts/:id/send` | `admin` / browser | Send an already-approved draft |
| `POST /api/outbound/drafts/:id/reject` with `{reason?}` | `admin` / browser | Reject |
| `POST /api/outbound/drafts/:id/cancel` | `admin` / browser | Cancel |

A failed approve/send before transmission returns the error plus the updated
draft (`status: "failed"`, `error`); the send error is kept on the draft for the
next review. A failure that happens *after* WhatsApp accepted the send is only
logged and never turns the transmitted draft into `failed` or schedules a
duplicate.

Mutation routes under `/api/outbound/drafts` are additionally protected by the
same-origin browser mutation guard (see [`ACCESS_CONTROL.md`](ACCESS_CONTROL.md)).

## Edit signals

Edits are recorded only when an edited draft is **successfully sent**:

- `original_text` is the first text/caption the draft was created with.
- `final_text` is the text/caption at send time.
- A row is added to `draft_edits` and surfaced in `get_writing_brief` as
  `recent_human_edits`.
- Reverting an edit before sending records no signal.
- Sending unchanged records no signal.

Only text/caption edits are captured; media bytes are never analysed or
modified.

## Audit trail

Outbound audit entries (`outbound_audit` / `list_outbound_audit`) record:

- status `drafted` when a direct send was converted into a draft;
- `sent`, `blocked` (for example opt-out) or `failed` for draft sends;
- the tool name (`send_outbound_draft`, `crm_approve_outbound_draft`, ...);
- `auth_label` of the key or `crm-session` that performed the action.

Drafts also track `created_by`, `approved_by`, `approved_at` and
`sent_message_id`.

## Notes and limitations

- MCP `confirm: true` is an explicit second step, but it is still asserted by
  the client. If you need human-only approval, use `OUTBOUND_CONFIRMATION=required`
  and have clients create drafts that a human approves in the CRM (the MCP
  `send_outbound_draft` tool can send any pending draft, so scope `send` keys
  accordingly).
- With `OUTBOUND_CONFIRMATION=off`, a `send`-scoped key can still send directly;
  use drafts/approval mode if that should be impossible.
- Drafts are stored in the local SQLite database like other outbound data.
  Keep `STORAGE_DIR` private.
- Approval does not bypass opt-outs or WhatsApp connection checks; the send
  path enforces them.
- If quiet hours are active, approving/sending a draft does not send
  immediately: the draft is approved, queued in the outbox and delivered after
  quiet hours (see [`SCHEDULING.md`](SCHEDULING.md)). Admin keys can pass
  `force_now: true` to `send_outbound_draft` to bypass quiet hours.

## Verification

```bash
node --import tsx --test tests/outbound-drafts.test.ts tests/api-scopes.test.ts
```

These tests cover draft creation/validation, expiry, edit tracking, approval
transitions, the shared send path (preview, success, failure/retry, media),
enforced confirmation mode over MCP, human edits in `get_writing_brief`, and
the CRM API with read/admin scopes.
