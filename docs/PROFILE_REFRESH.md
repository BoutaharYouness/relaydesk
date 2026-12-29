# Contact Profile Refresh

The **Refresh pending** badge is a status indicator, not a button or a
background content-generation job. It appears when new messages need to be
reviewed before the contact profile is current.

## How the flag works

1. A meaningful message arrives for a chat. The server starts a five-minute
   debounce (so a burst of messages is processed once).
2. When the timer fires, the server rebuilds the deterministic baseline
   (statistics, sample replies), adds the pending message count, and marks the
   profile for refresh.
3. MCP message tools tell the connected client to call
   `update_contact_profile` with any new facts, topics, style notes and
   guidelines.
4. `update_contact_profile` clears the pending refresh state and message count
   and records the profile update time. The badge disappears.

If the MCP client does not act on the profile update guidance, the status
remains pending. Clicking the contact row opens the profile; the badge itself
is not an action.

## After a reply

After a successful MCP reply — `send_whatsapp_message` or `send_media` — the
server treats that chat as handled by the connected client:

- the chat's pending debounce timer is cancelled;
- the deterministic baseline is rebuilt from the conversation;
- the pending-message count becomes `0`, the refresh state is cleared, and
  the profile update time is recorded;
- the send response includes `profile_refreshed: true` when a profile was
  refreshed.

This only clears the pending flag and refreshes computed style metrics. It
does not invent semantic profile facts; for relationship, bio, writing
guidelines or shared-detail changes, the client should still call
`update_contact_profile` with what it learned. A new inbound message after
the reply starts a fresh debounce and will flag the chat again normally.

## Stale timer fix

Previously a successful `update_contact_profile` could be undone by a timer:

- a message arrived and scheduled the 5-minute auto-update;
- the client updated the profile before the timer fired (clearing the flag);
- the old timer then fired and set the pending state again.

The notifier now records the newest pending message timestamp. When the timer
fires it compares that with the last profile update time; if the profile
update is newer, the timer skips re-flagging it. A message that arrived after
the last profile update still sets the pending state normally.

## Checking the queue

Use the **Refresh pending** badge in the CRM to find profiles awaiting review.
MCP clients can use the contact-profile tools to inspect and update profiles.
The pending-message count tracks messages received since the last successful
`update_contact_profile` call.
