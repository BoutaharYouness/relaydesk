import crypto from 'node:crypto';
import { getDatabase } from './db/index.js';
import { cancelPendingOutboxForDraft } from './outbound-outbox.js';
import { profileEvents } from './profiles/service.js';

export type DraftKind = 'text' | 'media';
export type OutboundDraftStatus =
  | 'pending'
  | 'approved'
  | 'sending'
  | 'sent'
  | 'rejected'
  | 'cancelled'
  | 'expired'
  | 'failed';

export const OUTBOUND_MEDIA_TYPES = ['image', 'video', 'audio', 'document'] as const;
export type OutboundMediaType = (typeof OUTBOUND_MEDIA_TYPES)[number];

export interface OutboundDraft {
  id: string;
  account_id: string;
  recipient: string;
  recipient_jid: string | null;
  kind: DraftKind;
  body: string | null;
  media_type: OutboundMediaType | null;
  source: string | null;
  file_name: string | null;
  mimetype: string | null;
  ptt: boolean;
  reply_to_message_id: string | null;
  status: OutboundDraftStatus;
  original_body: string;
  final_body: string;
  edited: boolean;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
  approved_by: string | null;
  approved_at: number | null;
  sent_at: number | null;
  sent_message_id: string | null;
  sent_account_id: string | null;
  error: string | null;
}

interface OutboundDraftRow extends Omit<OutboundDraft, 'ptt' | 'edited'> {
  ptt: number;
  edited: number;
}

export interface DraftEdit {
  id: number;
  account_id: string;
  chat_jid: string | null;
  draft_id: string | null;
  original_text: string;
  final_text: string;
  created_at: number;
}

export interface CreateOutboundDraftInput {
  accountId: string;
  recipient: string;
  recipientJid?: string | null;
  kind: DraftKind;
  body?: string | null;
  mediaType?: string | null;
  source?: string | null;
  fileName?: string | null;
  mimetype?: string | null;
  ptt?: boolean;
  replyToMessageId?: string | null;
  createdBy?: string | null;
  ttlMs?: number;
  now?: number;
}

export interface UpdateOutboundDraftInput {
  body?: string | null;
  recipient?: string;
  recipientJid?: string | null;
}

const DEFAULT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
// Once a draft is approved its content is locked until sent, rejected or cancelled.
const EDITABLE_STATUSES: OutboundDraftStatus[] = ['pending', 'failed'];

/** Whether direct outbound sends must go through a draft confirmation first. */
export function isOutboundConfirmationRequired(): boolean {
  const raw = (process.env.OUTBOUND_CONFIRMATION || '').trim().toLowerCase();
  return ['1', 'true', 'on', 'yes', 'required', 'always'].includes(raw);
}

export function getOutboundDraftTtlMs(): number {
  const raw = process.env.OUTBOUND_DRAFT_TTL_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_DRAFT_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 60_000) return DEFAULT_DRAFT_TTL_MS;
  return Math.floor(parsed);
}

function toDraft(row: OutboundDraftRow): OutboundDraft {
  return {
    ...row,
    ptt: Boolean(row.ptt),
    edited: Boolean(row.edited),
  };
}

export type DraftEventAction =
  | 'created'
  | 'updated'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'sent'
  | 'failed';

function notifyDraftUpdated(draft: OutboundDraft, action: DraftEventAction): void {
  try {
    profileEvents.emit('draft_updated', {
      draft_id: draft.id,
      action,
      status: draft.status,
      account_id: draft.account_id,
      recipient_jid: draft.recipient_jid,
      kind: draft.kind,
      updated_at: draft.updated_at,
    });
  } catch {
    // UI notification is best-effort; never fail a draft mutation over SSE.
  }
}

function validateDraftContent(input: {
  kind: DraftKind;
  body?: string | null;
  mediaType?: string | null;
  source?: string | null;
}): void {
  if (input.kind === 'text') {
    if (!input.body || !input.body.trim()) {
      throw new Error('A text draft needs non-empty text.');
    }
    return;
  }
  if (!input.mediaType || !(OUTBOUND_MEDIA_TYPES as readonly string[]).includes(input.mediaType)) {
    throw new Error('media_type must be one of: image, video, audio, document.');
  }
  if (!input.source || !input.source.trim()) {
    throw new Error('A media draft needs a local file path or http(s) URL in source.');
  }
}

export function createOutboundDraft(input: CreateOutboundDraftInput): OutboundDraft {
  const now = input.now ?? Date.now();
  const accountId = input.accountId.trim();
  const recipient = input.recipient.trim();
  if (!accountId) throw new Error('account_id is required.');
  if (!recipient) throw new Error('recipient is required.');
  validateDraftContent({
    kind: input.kind,
    body: input.body,
    mediaType: input.mediaType,
    source: input.source,
  });

  const body = input.body ?? '';
  const ttlMs = input.ttlMs ?? getOutboundDraftTtlMs();
  const id = `draft_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const row = {
    id,
    account_id: accountId,
    recipient,
    recipient_jid: input.recipientJid ?? null,
    kind: input.kind,
    body: input.kind === 'media' ? body || null : body,
    media_type: input.kind === 'media' ? (input.mediaType as OutboundMediaType) : null,
    source: input.kind === 'media' ? (input.source ?? null) : null,
    file_name: input.kind === 'media' ? (input.fileName ?? null) : null,
    mimetype: input.kind === 'media' ? (input.mimetype ?? null) : null,
    ptt: input.ptt && input.kind === 'media' ? 1 : 0,
    reply_to_message_id: input.replyToMessageId ?? null,
    status: 'pending',
    original_body: body,
    final_body: body,
    edited: 0,
    created_by: input.createdBy ?? null,
    created_at: now,
    updated_at: now,
    expires_at: now + ttlMs,
    approved_by: null,
    approved_at: null,
    sent_at: null,
    sent_message_id: null,
    sent_account_id: null,
    error: null,
  };

  getDatabase()
    .prepare(
      `INSERT INTO outbound_drafts (
        id, account_id, recipient, recipient_jid, kind, body, media_type, source,
        file_name, mimetype, ptt, reply_to_message_id, status, original_body,
        final_body, edited, created_by, created_at, updated_at, expires_at
      ) VALUES (
        @id, @account_id, @recipient, @recipient_jid, @kind, @body, @media_type, @source,
        @file_name, @mimetype, @ptt, @reply_to_message_id, @status, @original_body,
        @final_body, @edited, @created_by, @created_at, @updated_at, @expires_at
      )`
    )
    .run(row);

  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'created');
  return draft;
}

function expireDrafts(now: number): void {
  const db = getDatabase();
  const expired = db
    .prepare(
      `SELECT id FROM outbound_drafts
       WHERE status IN ('pending', 'approved')
         AND expires_at IS NOT NULL AND expires_at <= ?`
    )
    .all(now) as Array<{ id: string }>;
  if (expired.length === 0) return;
  db.prepare(
    `UPDATE outbound_drafts
     SET status = 'expired', updated_at = ?
     WHERE status IN ('pending', 'approved')
       AND expires_at IS NOT NULL AND expires_at <= ?`
  ).run(now, now);
  for (const row of expired) cancelPendingOutboxForDraft(row.id, now);
}

export function getOutboundDraft(id: string, now: number = Date.now()): OutboundDraft | null {
  const row = getDatabase().prepare('SELECT * FROM outbound_drafts WHERE id = ?').get(id) as
    | OutboundDraftRow
    | undefined;
  if (!row) return null;
  // Reads stay side-effect free so read-scoped API keys never mutate state;
  // an expired pending/approved draft is reported as "expired" and the write
  // paths (claim/approve/update) enforce the same expiry check.
  if (
    (row.status === 'pending' || row.status === 'approved') &&
    row.expires_at !== null &&
    row.expires_at <= now
  ) {
    return toDraft({ ...row, status: 'expired' });
  }
  return toDraft(row);
}

export interface ListOutboundDraftsOptions {
  accountId?: string;
  status?: OutboundDraftStatus | 'all';
  limit?: number;
  now?: number;
}

export function listOutboundDrafts(options: ListOutboundDraftsOptions = {}): OutboundDraft[] {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options.accountId && options.accountId !== 'all') {
    clauses.push('account_id = ?');
    params.push(options.accountId);
  }
  if (options.status && options.status !== 'all') {
    clauses.push('effective_status = ?');
    params.push(options.status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = getDatabase()
    .prepare(
      `SELECT * FROM (
         SELECT *, CASE
           WHEN status IN ('pending', 'approved') AND expires_at IS NOT NULL AND expires_at <= ?
             THEN 'expired'
           ELSE status
         END AS effective_status
         FROM outbound_drafts
       ) ${where}
       ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(now, ...params, limit) as Array<OutboundDraftRow & { effective_status: OutboundDraftStatus }>;
  return rows.map((row) => toDraft({ ...row, status: row.effective_status }));
}

export function countOutboundDrafts(
  status: OutboundDraftStatus | 'all' = 'pending',
  accountId?: string,
  now: number = Date.now()
): number {
  const clauses: string[] = [];
  const params: Array<string | number> = [now];
  if (status !== 'all') {
    clauses.push('effective_status = ?');
    params.push(status);
  }
  if (accountId && accountId !== 'all') {
    clauses.push('account_id = ?');
    params.push(accountId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const row = getDatabase()
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT *, CASE
           WHEN status IN ('pending', 'approved') AND expires_at IS NOT NULL AND expires_at <= ?
             THEN 'expired'
           ELSE status
         END AS effective_status
         FROM outbound_drafts
       ) ${where}`
    )
    .get(...params) as { count: number };
  return row.count;
}

export function updateOutboundDraft(
  id: string,
  patch: UpdateOutboundDraftInput,
  now: number = Date.now(),
  options: { allowApproved?: boolean } = {}
): OutboundDraft {
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  const editableStatuses: OutboundDraftStatus[] = options.allowApproved
    ? [...EDITABLE_STATUSES, 'approved']
    : EDITABLE_STATUSES;
  if (!editableStatuses.includes(current.status)) {
    throw new Error(`Draft "${id}" is ${current.status} and can no longer be edited.`);
  }

  const nextBody = patch.body === undefined ? current.body : patch.body;
  if (current.kind === 'text' && (!nextBody || !nextBody.trim())) {
    throw new Error('A text draft needs non-empty text.');
  }
  const nextBodyText = nextBody ?? '';
  const nextRecipient = patch.recipient?.trim() || current.recipient;
  const nextRecipientJid =
    patch.recipientJid !== undefined ? patch.recipientJid : current.recipient_jid;

  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET body = ?, final_body = ?, edited = ?, recipient = ?, recipient_jid = ?, updated_at = ?
       WHERE id = ? AND status IN (${
         options.allowApproved ? "'pending', 'failed', 'approved'" : "'pending', 'failed'"
       }) AND (expires_at IS NULL OR expires_at > ?)`
    )
    .run(
      current.kind === 'media' ? nextBodyText || null : nextBodyText,
      nextBodyText,
      nextBodyText !== current.original_body ? 1 : 0,
      nextRecipient,
      nextRecipientJid,
      now,
      id,
      now
    );
  if (Number(result.changes) === 0) {
    const latest = getOutboundDraft(id, now);
    throw new Error(
      `Draft "${id}" is ${latest?.status || 'unavailable'} and can no longer be edited.`
    );
  }

  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'updated');
  return draft;
}

export function approveOutboundDraft(
  id: string,
  approvedBy: string,
  now: number = Date.now()
): OutboundDraft {
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  if (!EDITABLE_STATUSES.includes(current.status)) {
    throw new Error(`Draft "${id}" is ${current.status} and cannot be approved.`);
  }
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ?, error = NULL
       WHERE id = ? AND status IN ('pending', 'failed')
         AND (expires_at IS NULL OR expires_at > ?)`
    )
    .run(approvedBy, now, now, id, now);
  if (Number(result.changes) === 0) {
    const latest = getOutboundDraft(id, now);
    throw new Error(
      `Draft "${id}" is ${latest?.status || 'unavailable'} and cannot be approved.`
    );
  }
  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'approved');
  return draft;
}

/**
 * Atomically move a draft into the transient `sending` state before an actual
 * WhatsApp send. Only one caller can win, preventing concurrent approve/send
 * requests or an outbox worker from transmitting the same draft twice.
 */
export function claimOutboundDraftForSend(
  id: string,
  now: number = Date.now()
): OutboundDraft | null {
  expireDrafts(now);
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET status = 'sending', updated_at = ?, error = NULL
       WHERE id = ? AND status IN ('pending', 'approved', 'failed')
         AND (expires_at IS NULL OR expires_at > ?)`
    )
    .run(now, id, now);
  if (Number(result.changes) === 0) return null;
  return getOutboundDraft(id, now);
}

/** Return a claimed draft to `approved` after a transient outbox retry. */
export function releaseOutboundDraftToApproved(
  id: string,
  now: number = Date.now()
): OutboundDraft | null {
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET status = 'approved', updated_at = ?
       WHERE id = ? AND status = 'sending'`
    )
    .run(now, id);
  if (Number(result.changes) === 0) return null;
  const draft = getOutboundDraft(id, now);
  if (draft) notifyDraftUpdated(draft, 'approved');
  return draft;
}

export function rejectOutboundDraft(
  id: string,
  rejectedBy: string | null,
  reason: string | null = null,
  now: number = Date.now()
): OutboundDraft {
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  if (current.status === 'sent') {
    throw new Error(`Draft "${id}" was already sent.`);
  }
  if (current.status === 'sending') {
    throw new Error(`Draft "${id}" is being sent right now and cannot be rejected.`);
  }
  if (current.status === 'rejected') return current;
  if (current.status === 'cancelled' || current.status === 'expired') {
    throw new Error(`Draft "${id}" is ${current.status} and cannot be rejected.`);
  }
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET status = 'rejected', approved_by = ?, updated_at = ?, error = ?
       WHERE id = ? AND status IN ('pending', 'approved', 'failed')`
    )
    .run(rejectedBy, now, reason, id);
  if (Number(result.changes) === 0) {
    const latest = getOutboundDraft(id, now);
    throw new Error(`Draft "${id}" is ${latest?.status || 'unavailable'} and cannot be rejected.`);
  }
  cancelPendingOutboxForDraft(id, now);
  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'rejected');
  return draft;
}

export function cancelOutboundDraft(id: string, now: number = Date.now()): OutboundDraft {
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  if (current.status === 'sent') {
    throw new Error(`Draft "${id}" was already sent and cannot be cancelled.`);
  }
  if (current.status === 'sending') {
    throw new Error(`Draft "${id}" is being sent right now and cannot be cancelled.`);
  }
  if (current.status === 'cancelled') return current;
  if (current.status === 'expired') {
    throw new Error(`Draft "${id}" is expired and cannot be cancelled.`);
  }
  if (current.status === 'rejected') {
    throw new Error(`Draft "${id}" was rejected and cannot be cancelled.`);
  }
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts SET status = 'cancelled', updated_at = ?
       WHERE id = ? AND status IN ('pending', 'approved', 'failed')`
    )
    .run(now, id);
  if (Number(result.changes) === 0) {
    const latest = getOutboundDraft(id, now);
    if (latest?.status === 'cancelled') return latest;
    throw new Error(`Draft "${id}" is ${latest?.status || 'unavailable'} and cannot be cancelled.`);
  }
  cancelPendingOutboxForDraft(id, now);
  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'cancelled');
  return draft;
}

export interface MarkDraftSentInput {
  accountId: string;
  messageId: string;
  finalBody?: string | null;
  now?: number;
}

/** Record a successful send. When the text differs from the original draft, keep the edit as a style signal. */
export function markOutboundDraftSent(id: string, input: MarkDraftSentInput): OutboundDraft {
  const now = input.now ?? Date.now();
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  const finalBody = input.finalBody === undefined || input.finalBody === null
    ? current.final_body
    : input.finalBody;
  const edited = finalBody !== current.original_body;

  const db = getDatabase();
  db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE outbound_drafts
         SET status = 'sent', final_body = ?, edited = ?, error = NULL,
             sent_at = ?, sent_message_id = ?, sent_account_id = ?, updated_at = ?
         WHERE id = ? AND status NOT IN ('sent', 'cancelled', 'rejected', 'expired')`
      )
      .run(
        finalBody,
        edited ? 1 : 0,
        now,
        input.messageId,
        input.accountId,
        now,
        id
      );
    if (Number(result.changes) === 0) {
      const latest = getOutboundDraft(id, now);
      throw new Error(
        `Draft "${id}" is ${latest?.status || 'unavailable'} and cannot be marked sent.`
      );
    }
    if (edited) {
      db.prepare(
        `INSERT INTO draft_edits (account_id, chat_jid, draft_id, original_text, final_text, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        current.account_id,
        current.recipient_jid,
        id,
        current.original_body,
        finalBody,
        now
      );
    }
  })();

  const draft = getOutboundDraft(id, now)!;
  notifyDraftUpdated(draft, 'sent');
  return draft;
}

export function markOutboundDraftFailed(
  id: string,
  error: string,
  now: number = Date.now()
): OutboundDraft {
  const current = getOutboundDraft(id, now);
  if (!current) throw new Error(`Draft "${id}" was not found.`);
  const result = getDatabase()
    .prepare(
      `UPDATE outbound_drafts
       SET status = 'failed', error = ?, updated_at = ?
       WHERE id = ? AND status NOT IN ('sent', 'cancelled', 'rejected', 'expired')`
    )
    .run(error.slice(0, 1000), now, id);
  const draft = getOutboundDraft(id, now)!;
  if (Number(result.changes) > 0) notifyDraftUpdated(draft, 'failed');
  return draft;
}

export function listDraftEdits(
  accountId: string,
  chatJid?: string | null,
  limit: number = 5
): DraftEdit[] {
  const db = getDatabase();
  const capped = Math.max(1, Math.min(limit, 50));
  if (chatJid) {
    return db
      .prepare(
        `SELECT * FROM draft_edits
         WHERE account_id = ? AND chat_jid = ?
         ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .all(accountId, chatJid, capped) as DraftEdit[];
  }
  return db
    .prepare(
      `SELECT * FROM draft_edits WHERE account_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(accountId, capped) as DraftEdit[];
}

/** Compact shape returned to MCP clients and the CRM API. */
export function summarizeOutboundDraft(draft: OutboundDraft) {
  return {
    draft_id: draft.id,
    status: draft.status,
    account_id: draft.account_id,
    kind: draft.kind,
    recipient: draft.recipient,
    recipient_jid: draft.recipient_jid,
    text: draft.kind === 'text' ? draft.body : undefined,
    caption: draft.kind === 'media' ? draft.body : undefined,
    media_type: draft.media_type,
    source: draft.source,
    file_name: draft.file_name,
    mimetype: draft.mimetype,
    ptt: draft.kind === 'media' ? draft.ptt : undefined,
    reply_to_message_id: draft.reply_to_message_id,
    edited: draft.edited,
    original_text: draft.original_body,
    final_text: draft.final_body,
    created_by: draft.created_by,
    created_at: new Date(draft.created_at).toISOString(),
    updated_at: new Date(draft.updated_at).toISOString(),
    expires_at: draft.expires_at ? new Date(draft.expires_at).toISOString() : null,
    approved_by: draft.approved_by,
    approved_at: draft.approved_at ? new Date(draft.approved_at).toISOString() : null,
    sent_at: draft.sent_at ? new Date(draft.sent_at).toISOString() : null,
    sent_message_id: draft.sent_message_id,
    sent_account_id: draft.sent_account_id,
    error: draft.error,
  };
}
