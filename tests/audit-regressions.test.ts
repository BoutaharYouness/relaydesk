import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type express from 'express';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  getApiKeysConfigError,
  isApiAuthRequired,
  type AuthContext,
} from '../src/api-keys.js';
import { ensureDirectories, resolvePaths } from '../src/config.js';
import {
  closeDatabase,
  createAccountRecord,
  deleteAccountRecord,
  getDatabase,
  saveMessage,
} from '../src/db/index.js';
import { getHealthDiagnostics, getLastConnectionEventAt, noteConnectionEvent } from '../src/health.js';
import { createWhatsAppMcpServer } from '../src/mcp/server.js';
import { isSameAuthContext, resolveRequestAuth } from '../src/middleware/auth.js';
import { isSameOriginMutation } from '../src/middleware/same-origin.js';
import {
  approveOutboundDraft,
  cancelOutboundDraft,
  claimOutboundDraftForSend,
  countOutboundDrafts,
  createOutboundDraft,
  getOutboundDraft,
  listOutboundDrafts,
  markOutboundDraftSent,
  rejectOutboundDraft,
  updateOutboundDraft,
} from '../src/outbound-drafts.js';
import { sendOutboundDraft } from '../src/outbound-draft-send.js';
import {
  cancelOutboxItem,
  enqueueOutbox,
  getOutboxItem,
  markOutboxFailed,
  markOutboxRetry,
  markOutboxSent,
  recoverStuckOutboundDrafts,
  retryOutboxItem,
} from '../src/outbound-outbox.js';
import { processOutboxOnce } from '../src/outbox-worker.js';
import { createServerApp } from '../src/server.js';
import { shutdownAllWhatsAppAccounts } from '../src/whatsapp/index.js';

const JID = '15550001111@s.whatsapp.net';

function tempStorage(prefix: string): { tmpDir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.STORAGE_DIR = tmpDir;
  closeDatabase();
  ensureDirectories();
  getDatabase();
  return {
    tmpDir,
    cleanup: () => {
      closeDatabase();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      delete process.env.STORAGE_DIR;
    },
  };
}

function useEnv(values: Record<string, string | undefined>) {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) saved[key] = process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function mockApiRequest(headers: Record<string, string>): express.Request {
  return {
    method: 'GET',
    headers,
    query: {},
    protocol: 'http',
    get(name: string) {
      return (headers[name.toLowerCase()] as string | undefined) ?? undefined;
    },
  } as unknown as express.Request;
}

function mockMutationRequest(opts: {
  method?: string;
  headers?: Record<string, string>;
  host?: string;
}): express.Request {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.host) headers.host = opts.host;
  return {
    method: opts.method || 'POST',
    headers,
    protocol: 'http',
    get(name: string) {
      return headers[name.toLowerCase()];
    },
  } as unknown as express.Request;
}

async function connectMcp(auth?: AuthContext) {
  const server = createWhatsAppMcpServer(auth ? { auth } : {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'audit-regression-test', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: { content?: unknown }): string {
  const content = result.content as Array<{ type: string; text?: string }> | undefined;
  return content?.find((block) => block.type === 'text')?.text || '';
}

describe('API key configuration fail-closed and credential identity binding', () => {
  it('fails closed when API_KEYS is set but has zero valid entries', () => {
    const restore = useEnv({
      API_KEY: undefined,
      API_KEYS: 'not-a-valid-entry;also-broken',
      CRM_PASSWORD: undefined,
    });
    try {
      assert.ok(getApiKeysConfigError());
      assert.match(getApiKeysConfigError() || '', /API_KEYS is set/);
      assert.equal(isApiAuthRequired(), true);
      assert.equal(resolveRequestAuth(mockApiRequest({})), null);
      assert.equal(resolveRequestAuth(mockApiRequest({ authorization: 'Bearer anything' })), null);

      // Mixed lists still keep valid entries and omit broken ones.
      process.env.API_KEYS = 'broken;reader:read:reader-token-123456';
      assert.equal(getApiKeysConfigError(), null);
      const auth = resolveRequestAuth(mockApiRequest({ authorization: 'Bearer reader-token-123456' }));
      assert.equal(auth?.label, 'reader');

      // The server refuses to start with a malformed API_KEYS value rather
      // than silently booting in unauthenticated mode.
      process.env.API_KEYS = 'still-not-valid';
      assert.throws(() => createServerApp(), /API_KEYS is set/);
    } finally {
      restore();
    }
  });

  it('binds auth contexts to the presented token hash so label reuse cannot take over a session', () => {
    const restore = useEnv({ API_KEY: undefined, API_KEYS: 'rotator:admin:first-secret-token' });
    try {
      const before = resolveRequestAuth(
        mockApiRequest({ authorization: 'Bearer first-secret-token' })
      );
      const same = resolveRequestAuth(
        mockApiRequest({ authorization: 'Bearer first-secret-token' })
      );
      assert.ok(before);
      assert.ok(same);
      assert.equal(before.label, 'rotator');
      assert.ok(before.identity && before.identity.length === 64);
      assert.equal(isSameAuthContext(before, same), true);

      process.env.API_KEYS = 'rotator:admin:second-secret-token';
      const after = resolveRequestAuth(
        mockApiRequest({ authorization: 'Bearer second-secret-token' })
      );
      assert.ok(after);
      assert.equal(after.label, 'rotator');
      assert.notEqual(after.identity, before.identity);
      assert.equal(isSameAuthContext(before, after), false);
    } finally {
      restore();
    }
  });
});

describe('same-origin mutation guard', () => {
  const restoreEnv = useEnv({ PUBLIC_URL: undefined, CORS_ORIGIN: undefined });
  after(restoreEnv);

  it('allows safe methods, non-browser clients and matching origins', () => {
    assert.equal(isSameOriginMutation(mockMutationRequest({ method: 'GET' })), true);
    assert.equal(isSameOriginMutation(mockMutationRequest({ method: 'HEAD' })), true);
    assert.equal(isSameOriginMutation(mockMutationRequest({ method: 'OPTIONS' })), true);
    // CLI/API-key clients send no Origin or Referer.
    assert.equal(isSameOriginMutation(mockMutationRequest({ host: 'relaydesk.local' })), true);
    assert.equal(
      isSameOriginMutation(
        mockMutationRequest({ host: 'relaydesk.local', headers: { origin: 'http://relaydesk.local' } })
      ),
      true
    );
    assert.equal(
      isSameOriginMutation(
        mockMutationRequest({
          host: 'relaydesk.local',
          method: 'PUT',
          headers: { referer: 'http://relaydesk.local/profiles' },
        })
      ),
      true
    );
  });

  it('blocks cross-origin, malformed and scheme-confused origins', () => {
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: 'javascript:alert(1)' },
      { origin: 'http://relaydesk.local.evil.example' },
      { referer: 'https://evil.example/page' },
    ]) {
      assert.equal(
        isSameOriginMutation(mockMutationRequest({ host: 'relaydesk.local', headers })),
        false,
        `expected rejection for ${JSON.stringify(headers)}`
      );
    }
  });

  it('honours PUBLIC_URL and explicit CORS_ORIGIN allowlists', () => {
    process.env.PUBLIC_URL = 'https://desk.example.com';
    try {
      assert.equal(
        isSameOriginMutation(
          mockMutationRequest({ host: 'internal:8080', headers: { origin: 'https://desk.example.com' } })
        ),
        true
      );
      assert.equal(
        isSameOriginMutation(
          mockMutationRequest({ host: 'desk.example.com', headers: { origin: 'http://desk.example.com' } })
        ),
        false
      );
      process.env.CORS_ORIGIN = 'https://app.example.com';
      assert.equal(
        isSameOriginMutation(
          mockMutationRequest({ host: 'internal:8080', headers: { origin: 'https://app.example.com' } })
        ),
        true
      );
    } finally {
      delete process.env.PUBLIC_URL;
      delete process.env.CORS_ORIGIN;
    }
  });
});

describe('outbound draft lifecycle hardening', () => {
  let tmpDir: string;
  const restoreQuiet = useEnv({
    QUIET_HOURS_START: undefined,
    QUIET_HOURS_END: undefined,
    QUIET_HOURS_TZ: undefined,
    OUTBOUND_DRAFT_TTL_MS: undefined,
    OUTBOUND_CONFIRMATION: undefined,
  });

  before(() => {
    ({ tmpDir } = tempStorage('relaydesk-audit-drafts-'));
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
    restoreQuiet();
  });

  it('reports expired drafts on reads without mutating the stored status', () => {
    const now = 1_810_000_000_000;
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Expiring draft',
      now,
      ttlMs: 60_000,
    });
    const later = now + 60_000;

    assert.equal(getOutboundDraft(draft.id, later)?.status, 'expired');
    assert.equal(listOutboundDrafts({ status: 'pending', now: later }).some((d) => d.id === draft.id), false);
    const expiredList = listOutboundDrafts({ status: 'expired', now: later });
    assert.ok(expiredList.some((d) => d.id === draft.id));
    assert.equal(countOutboundDrafts('pending', 'default', later), 0);
    assert.ok(countOutboundDrafts('expired', 'default', later) >= 1);

    const rawStatus = (
      getDatabase().prepare('SELECT status FROM outbound_drafts WHERE id = ?').get(draft.id) as {
        status: string;
      }
    ).status;
    assert.equal(rawStatus, 'pending');

    assert.throws(
      () => approveOutboundDraft(draft.id, 'tester', later),
      /expired|cannot be approved/i
    );
    assert.throws(
      () => updateOutboundDraft(draft.id, { body: 'Too late' }, later),
      /expired|can no longer be edited/i
    );
    assert.equal(claimOutboundDraftForSend(draft.id, later), null);
  });

  it('enforces terminal-state guards for reject and cancel', () => {
    const sent = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Sent draft',
    });
    approveOutboundDraft(sent.id, 'tester');
    assert.ok(claimOutboundDraftForSend(sent.id));
    markOutboundDraftSent(sent.id, { accountId: 'default', messageId: 'm-sent-1' });
    assert.throws(() => rejectOutboundDraft(sent.id, 'tester'), /already sent/i);
    assert.throws(() => cancelOutboundDraft(sent.id), /already sent/i);

    const cancelled = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Cancel me',
    });
    assert.equal(cancelOutboundDraft(cancelled.id).status, 'cancelled');
    assert.equal(cancelOutboundDraft(cancelled.id).status, 'cancelled');
    assert.throws(() => rejectOutboundDraft(cancelled.id, 'tester'), /cancelled/);
    assert.throws(() => approveOutboundDraft(cancelled.id, 'tester'), /cancelled/);

    const rejected = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Reject me',
    });
    assert.equal(rejectOutboundDraft(rejected.id, 'tester', 'no').status, 'rejected');
    assert.equal(rejectOutboundDraft(rejected.id, 'tester', 'no').status, 'rejected');
    assert.throws(() => cancelOutboundDraft(rejected.id), /rejected/);
    assert.throws(() => approveOutboundDraft(rejected.id, 'tester'), /rejected/);
  });

  it('allows an explicit edit on an approved draft only through the allowApproved path', () => {
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Original',
    });
    approveOutboundDraft(draft.id, 'approver');
    assert.throws(
      () => updateOutboundDraft(draft.id, { body: 'Blocked edit' }),
      /approved and can no longer be edited/i
    );
    const updated = updateOutboundDraft(draft.id, { body: 'Allowed edit' }, Date.now(), {
      allowApproved: true,
    });
    assert.equal(updated.final_body, 'Allowed edit');
    assert.equal(updated.status, 'approved');
    assert.equal(updated.edited, true);
  });

  it('sends an approved draft with a send-time body override and records the edit', async () => {
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Approved original',
    });
    approveOutboundDraft(draft.id, 'approver');
    const sentTexts: string[] = [];
    const outcome = await sendOutboundDraft({
      draftId: draft.id,
      actor: 'tester',
      confirm: true,
      bodyOverride: 'Edited at send time',
      sendText: async (_recipient, text) => {
        sentTexts.push(text);
        return {
          success: true,
          accountId: 'default',
          messageId: 'm-edited-send',
          recipient: JID,
          timestamp: Date.now(),
        };
      },
    });
    assert.equal(outcome.kind, 'sent');
    assert.deepEqual(sentTexts, ['Edited at send time']);
    if (outcome.kind === 'sent') {
      assert.equal(outcome.draft.final_body, 'Edited at send time');
      assert.equal(outcome.draft.status, 'sent');
      assert.equal(outcome.draft.sent_message_id, 'm-edited-send');
    }
    const stored = getDatabase()
      .prepare('SELECT final_body, status, edited FROM outbound_drafts WHERE id = ?')
      .get(draft.id) as { final_body: string; status: string; edited: number };
    assert.equal(stored.final_body, 'Edited at send time');
    assert.equal(stored.status, 'sent');
    assert.equal(stored.edited, 1);
  });

  it('does not requeue or turn a transmitted draft into failed when local bookkeeping throws', async () => {
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Bookkeeping failure',
    });
    const db = getDatabase();
    db.exec(`
      CREATE TRIGGER fail_draft_sent_update
      BEFORE UPDATE ON outbound_drafts
      WHEN NEW.status = 'sent'
      BEGIN
        SELECT RAISE(ABORT, 'simulated bookkeeping failure');
      END;
    `);
    try {
      const outcome = await sendOutboundDraft({
        draftId: draft.id,
        actor: 'tester',
        confirm: true,
        sendText: async () => ({
          success: true,
          accountId: 'default',
          messageId: 'm-transmitted',
          recipient: JID,
          timestamp: Date.now(),
        }),
      });
      assert.equal(outcome.kind, 'sent');
      if (outcome.kind === 'sent') {
        assert.equal(outcome.draft.status, 'sent');
        assert.equal(outcome.draft.sent_message_id, 'm-transmitted');
      }
      // The underlying row was not changed by the failed bookkeeping update.
      const raw = db
        .prepare('SELECT status, error FROM outbound_drafts WHERE id = ?')
        .get(draft.id) as { status: string; error: string | null };
      assert.notEqual(raw.status, 'failed');
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_draft_sent_update');
    }
  });
});

describe('outbox state-machine hardening', () => {
  let tmpDir: string;

  before(() => {
    ({ tmpDir } = tempStorage('relaydesk-audit-outbox-'));
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('refuses to retry cancelled items and ignores status updates from terminal states', () => {
    const now = 1_820_000_000_000;
    const cancelled = enqueueOutbox({
      accountId: 'default',
      kind: 'text',
      recipient: JID,
      body: 'Cancelled item',
      now,
    });
    cancelOutboxItem(cancelled.id, now);
    assert.throws(() => retryOutboxItem(cancelled.id, now), /cancelled and cannot be retried/i);

    markOutboxSent(cancelled.id, { accountId: 'default', messageId: 'm-should-not-stick', now });
    assert.equal(getOutboxItem(cancelled.id)?.status, 'cancelled');
    markOutboxRetry(cancelled.id, { attempts: 2, nextAttemptAt: now + 5_000, error: 'x', now });
    assert.equal(getOutboxItem(cancelled.id)?.status, 'cancelled');
    markOutboxFailed(cancelled.id, { attempts: 9, error: 'x', now });
    assert.equal(getOutboxItem(cancelled.id)?.status, 'cancelled');

    const sent = enqueueOutbox({
      accountId: 'default',
      kind: 'text',
      recipient: JID,
      body: 'Sent item',
      now,
    });
    markOutboxSent(sent.id, { accountId: 'default', messageId: 'm-sent-bookkeeping', now });
    // A late retry/failure update must not resurrect a sent item.
    markOutboxRetry(sent.id, { attempts: 1, nextAttemptAt: now + 1_000, error: 'late', now });
    assert.equal(getOutboxItem(sent.id)?.status, 'sent');
    markOutboxFailed(sent.id, { attempts: 2, error: 'late', now });
    assert.equal(getOutboxItem(sent.id)?.status, 'sent');
  });

  it('recovers drafts stuck in sending after a crash', () => {
    const now = 1_820_000_100_000;
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Stuck sending draft',
      now,
    });
    approveOutboundDraft(draft.id, 'tester', now);
    assert.ok(claimOutboundDraftForSend(draft.id, now));
    assert.equal(getOutboundDraft(draft.id, now)?.status, 'sending');

    getDatabase()
      .prepare('UPDATE outbound_drafts SET updated_at = ? WHERE id = ?')
      .run(now - 5 * 60_000, draft.id);
    assert.ok(recoverStuckOutboundDrafts(now) >= 1);
    assert.equal(getOutboundDraft(draft.id, now)?.status, 'approved');
  });

  it('reports a delivered outbox item as sent without requeueing when bookkeeping throws', async () => {
    const now = 1_820_000_200_000;
    const item = enqueueOutbox({
      accountId: 'default',
      kind: 'text',
      recipient: JID,
      body: 'Bookkeeping failure item',
      now,
    });
    const db = getDatabase();
    db.exec(`
      CREATE TRIGGER fail_outbox_sent_update
      BEFORE UPDATE ON outbound_outbox
      WHEN NEW.status = 'sent'
      BEGIN
        SELECT RAISE(ABORT, 'simulated outbox bookkeeping failure');
      END;
    `);
    try {
      const result = await processOutboxOnce({
        now,
        maxItems: 1,
        sendText: async () => ({
          success: true,
          accountId: 'default',
          messageId: 'm-outbox-sent',
          recipient: JID,
          timestamp: now,
        }),
      });
      const attempt = result.attempts.find((a) => a.outbox_id === item.id);
      assert.equal(attempt?.outcome, 'sent');
      assert.equal(result.sent, 1);
      assert.equal(result.retried, 0);
      const stored = getOutboxItem(item.id);
      // markOutboxFailed runs after the failed markOutboxSent and must not
      // put the row back into the retry queue.
      assert.notEqual(stored?.status, 'pending');
      assert.notEqual(stored?.status, 'sending');
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_outbox_sent_update');
    }
  });
});

describe('MCP account scoping, read-only safety and tool defaults', () => {
  let tmpDir: string;
  const restoreEnv = useEnv({ DEMO_MODE: undefined, API_KEY: undefined, API_KEYS: undefined });

  before(() => {
    ({ tmpDir } = tempStorage('relaydesk-audit-mcp-'));
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
    restoreEnv();
  });

  it('rejects account "all" on mutation tools', async () => {
    const conn = await connectMcp();
    try {
      const calls: Array<{ name: string; args: Record<string, unknown> }> = [
        {
          name: 'create_outbound_draft',
          args: { recipient_number: JID, text: 'x', account: 'all' },
        },
        {
          name: 'send_whatsapp_message',
          args: { recipient_number: JID, text: 'x', account: 'all' },
        },
        {
          name: 'schedule_message',
          args: { recipient_number: JID, text: 'x', in_minutes: 60, account: 'all' },
        },
        { name: 'create_task', args: { chat: JID, title: 'x', account: 'all' } },
        { name: 'create_reminder', args: { message: 'x', in_minutes: 60, account: 'all' } },
        {
          name: 'set_outbound_opt_out',
          args: { recipient: JID, opted_out: true, account: 'all' },
        },
        { name: 'update_contact_profile', args: { identifier: JID, relationship: 'x', account: 'all' } },
        { name: 'rebuild_contact_profile', args: { identifier: JID, account: 'all' } },
      ];
      for (const call of calls) {
        const result = await conn.client.callTool({ name: call.name, arguments: call.args });
        assert.equal(result.isError, true, `${call.name} must reject account:"all"`);
        assert.match(textOf(result), /needs a specific account, not "all"/);
      }
    } finally {
      await conn.close();
    }
  });

  it('returns aggregate connection status for account "all" and unknown delivery state by default', async () => {
    const conn = await connectMcp();
    try {
      const status = await conn.client.callTool({
        name: 'get_connection_status',
        arguments: { account: 'all' },
      });
      assert.notEqual(status.isError, true);
      const payload = JSON.parse(textOf(status)) as {
        account_id: string;
        connected: boolean;
        accounts: unknown[];
        total_accounts: number;
        connected_accounts: number;
      };
      assert.equal(payload.account_id, 'all');
      assert.equal(typeof payload.connected, 'boolean');
      assert.ok(Array.isArray(payload.accounts));
      assert.equal(payload.total_accounts, payload.accounts.length);
      assert.equal(payload.connected_accounts <= payload.total_accounts, true);

      saveMessage({
        id: 'audit-delivery-unknown',
        account_id: 'default',
        chat_jid: JID,
        sender_jid: 'me@s.whatsapp.net',
        sender_name: null,
        phone_number: null,
        text: 'Outbound message with no delivery receipt',
        timestamp: Date.now(),
        from_me: 1,
        is_read: 1,
        raw_json: null,
      });
      const delivery = await conn.client.callTool({
        name: 'get_message_delivery_status',
        arguments: { message_id: 'audit-delivery-unknown' },
      });
      assert.notEqual(delivery.isError, true);
      const deliveryPayload = JSON.parse(textOf(delivery)) as { delivery_state: string };
      assert.equal(deliveryPayload.delivery_state, 'unknown');
    } finally {
      await conn.close();
    }
  });

  it('does not mark messages read or auto-index embeddings for read-scoped callers', async () => {
    saveMessage({
      id: 'audit-unread-1',
      account_id: 'default',
      chat_jid: JID,
      sender_jid: JID,
      sender_name: 'Maya',
      phone_number: '15550001111',
      text: 'Unread message for scope test',
      timestamp: Date.now(),
      from_me: 0,
      is_read: 0,
      raw_json: null,
    });

    const reader = await connectMcp({ label: 'reader', scopes: ['read'], source: 'env' });
    try {
      const unread = await reader.client.callTool({
        name: 'get_unread_messages',
        arguments: { mark_as_read: true },
      });
      assert.notEqual(unread.isError, true);
      const raw = getDatabase()
        .prepare('SELECT is_read FROM messages WHERE id = ?')
        .get('audit-unread-1') as { is_read: number };
      assert.equal(raw.is_read, 0);

      const search = await reader.client.callTool({
        name: 'semantic_search',
        arguments: { query: 'unread message scope test' },
      });
      assert.notEqual(search.isError, true);
      const embeddings = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM semantic_embeddings')
        .get() as { count: number };
      assert.equal(embeddings.count, 0);

      const contactProfile = await reader.client.callTool({
        name: 'get_contact_profile',
        arguments: { identifier: JID },
      });
      assert.notEqual(contactProfile.isError, true);
      const writingBrief = await reader.client.callTool({
        name: 'get_writing_brief',
        arguments: { identifier: JID },
      });
      assert.notEqual(writingBrief.isError, true);
      const profiles = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM contact_profiles')
        .get() as { count: number };
      assert.equal(profiles.count, 0, 'read-scoped profile reads must not auto-build profiles');
    } finally {
      await reader.close();
    }

    const admin = await connectMcp();
    try {
      await admin.client.callTool({
        name: 'get_unread_messages',
        arguments: { mark_as_read: true },
      });
      const raw = getDatabase()
        .prepare('SELECT is_read FROM messages WHERE id = ?')
        .get('audit-unread-1') as { is_read: number };
      assert.equal(raw.is_read, 1);

      await admin.client.callTool({
        name: 'semantic_search',
        arguments: { query: 'unread message scope test' },
      });
      const embeddings = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM semantic_embeddings')
        .get() as { count: number };
      assert.ok(embeddings.count > 0);

      const contactProfile = await admin.client.callTool({
        name: 'get_contact_profile',
        arguments: { identifier: JID },
      });
      assert.notEqual(contactProfile.isError, true);
      const profiles = getDatabase()
        .prepare('SELECT COUNT(*) AS count FROM contact_profiles')
        .get() as { count: number };
      assert.equal(profiles.count, 1, 'draft-scoped callers still auto-build missing profiles');
    } finally {
      await admin.close();
    }
  });
});

describe('account deletion cascade and health diagnostics per account', () => {
  let tmpDir: string;
  let otherAccountId = '';

  before(() => {
    ({ tmpDir } = tempStorage('relaydesk-audit-accounts-'));
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('deletes all account-scoped rows in one transaction and protects default', () => {
    const account = createAccountRecord('Scoped Account', 'scoped-account');
    const other = createAccountRecord('Other Account', 'other-account');
    otherAccountId = other.id;
    assert.equal(deleteAccountRecord('default'), false);

    saveMessage({
      id: 'scoped-msg',
      account_id: account.id,
      chat_jid: JID,
      sender_jid: JID,
      sender_name: 'Maya',
      phone_number: null,
      text: 'hello',
      timestamp: Date.now(),
      from_me: 0,
      is_read: 1,
      raw_json: null,
    });
    createOutboundDraft({
      accountId: account.id,
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Scoped draft',
    });
    enqueueOutbox({
      accountId: account.id,
      kind: 'text',
      recipient: JID,
      body: 'Scoped outbox',
    });
    saveMessage({
      id: 'other-msg',
      account_id: other.id,
      chat_jid: JID,
      sender_jid: JID,
      sender_name: 'Maya',
      phone_number: null,
      text: 'hello other',
      timestamp: Date.now(),
      from_me: 0,
      is_read: 1,
      raw_json: null,
    });

    assert.equal(deleteAccountRecord(account.id), true);
    const db = getDatabase();
    for (const table of ['messages', 'outbound_drafts', 'outbound_outbox']) {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE account_id = ?`).get(account.id) as {
        count: number;
      };
      assert.equal(row.count, 0, `${table} rows for deleted account`);
    }
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS count FROM messages WHERE account_id = ?').get(other.id) as { count: number }).count,
      1
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS count FROM whatsapp_accounts WHERE id = ?').get(account.id) as { count: number }).count,
      0
    );
  });

  it('tracks inbound silence and connection events per account', () => {
    const now = Date.UTC(2027, 0, 2, 12, 0, 0);
    // Keep the surviving account from the deletion test fresh relative to the
    // synthetic clock so only the old alpha message triggers a silence warning.
    getDatabase()
      .prepare('UPDATE messages SET timestamp = ? WHERE account_id = ?')
      .run(now - 10 * 60 * 1000, otherAccountId);
    saveMessage({
      id: 'health-alpha',
      account_id: 'alpha',
      chat_jid: JID,
      sender_jid: JID,
      sender_name: 'Alpha',
      phone_number: null,
      text: 'old',
      timestamp: now - 10 * 60 * 60 * 1000,
      from_me: 0,
      is_read: 1,
      raw_json: null,
    });
    saveMessage({
      id: 'health-beta',
      account_id: 'beta',
      chat_jid: JID,
      sender_jid: JID,
      sender_name: 'Beta',
      phone_number: null,
      text: 'recent',
      timestamp: now - 20 * 60 * 1000,
      from_me: 0,
      is_read: 1,
      raw_json: null,
    });
    noteConnectionEvent(now - 120_000, 'alpha');
    noteConnectionEvent(now - 60_000, 'beta');
    assert.equal(getLastConnectionEventAt('alpha'), now - 120_000);
    assert.equal(getLastConnectionEventAt('beta'), now - 60_000);
    assert.equal(getLastConnectionEventAt(), now - 60_000);

    const paths = resolvePaths();
    const result = getHealthDiagnostics({
      storageDir: paths.storageDir,
      dbPath: paths.dbPath,
      accounts: [],
      now,
      inboundSilenceHours: 1,
    });
    const silence = result.warnings.filter((warning) => warning.code === 'inbound_silence');
    assert.equal(silence.length, 1);
    assert.equal(silence[0].account_id, 'alpha');
    assert.ok(result.accounts_inbound.some((entry) => entry.account_id === 'alpha'));
    assert.ok(result.accounts_inbound.some((entry) => entry.account_id === 'beta'));
    assert.equal(
      result.last_connection_event_by_account.alpha,
      new Date(now - 120_000).toISOString()
    );
    assert.equal(
      result.last_connection_event_by_account.beta,
      new Date(now - 60_000).toISOString()
    );
  });
});

describe('HTTP hardening for same-origin, boolean flags, sessions and QR scope', () => {
  let tmpDir: string;
  let server: Server;
  let base: string;
  let restoreEnv: () => void;

  before(async () => {
    restoreEnv = useEnv({
      API_KEY: undefined,
      API_KEYS: undefined,
      CRM_PASSWORD: undefined,
      PUBLIC_URL: undefined,
      CORS_ORIGIN: undefined,
    });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaydesk-audit-http-'));
    process.env.STORAGE_DIR = tmpDir;
    closeDatabase();
    ensureDirectories();
    getDatabase();
    const app = createServerApp();
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address() as AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    shutdownAllWhatsAppAccounts();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
    restoreEnv();
  });

  it('blocks cross-origin browser mutations and allows same-origin ones', async () => {
    const blocked = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ label: 'Evil Origin' }),
    });
    assert.equal(blocked.status, 403);
    assert.match(JSON.stringify(await blocked.json()), /Cross-origin request blocked/);

    const blockedCreate = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ label: 'Never Created' }),
    });
    assert.equal(blockedCreate.status, 403);
    await blockedCreate.arrayBuffer();

    const sameOrigin = await fetch(`${base}/api/outbound/drafts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ recipient: JID, text: 'Same-origin draft' }),
    });
    assert.equal(sameOrigin.status, 201);
    await sameOrigin.arrayBuffer();
  });

  it('rejects non-boolean is_primary and draft approve send flags', async () => {
    createAccountRecord('Boolean Flag Account', 'boolean-flag-account');
    const badPrimary = await fetch(`${base}/api/accounts/boolean-flag-account`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ is_primary: 'true' }),
    });
    assert.equal(badPrimary.status, 400);
    assert.match(JSON.stringify(await badPrimary.json()), /is_primary must be a boolean/);

    const goodPrimary = await fetch(`${base}/api/accounts/boolean-flag-account`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ is_primary: false }),
    });
    assert.equal(goodPrimary.status, 200);
    await goodPrimary.arrayBuffer();

    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: JID,
      recipientJid: JID,
      kind: 'text',
      body: 'Boolean approve test',
    });
    const badSend = await fetch(`${base}/api/outbound/drafts/${draft.id}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ send: 'true' }),
    });
    assert.equal(badSend.status, 400);
    assert.match(JSON.stringify(await badSend.json()), /send must be a boolean/);
    assert.equal(getOutboundDraft(draft.id)?.status, 'pending');
  });

  it('returns 404 for unknown MCP session IDs instead of silently creating or closing', async () => {
    const del = await fetch(`${base}/mcp`, {
      method: 'DELETE',
      headers: { 'mcp-session-id': 'unknown-session-id' },
    });
    assert.equal(del.status, 404);
    await del.arrayBuffer();

    const post = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': 'unknown-session-id',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(post.status, 404);
    await post.arrayBuffer();
  });

  it('requires admin scope for the QR SVG endpoint', async () => {
    process.env.API_KEYS =
      'reader:read:reader-token-1234567890;boss:admin:boss-token-1234567890';
    try {
      const reader = await fetch(`${base}/api/accounts/default/qr.svg`, {
        headers: { authorization: 'Bearer reader-token-1234567890' },
      });
      assert.equal(reader.status, 403);
      assert.match(JSON.stringify(await reader.json()), /Admin scope required/);

      const admin = await fetch(`${base}/api/accounts/default/qr.svg`, {
        headers: { authorization: 'Bearer boss-token-1234567890' },
      });
      // No live QR payload exists in this test, so admin passes the scope gate
      // and reaches the honest "no pairing QR available" 404.
      assert.equal(admin.status, 404);
      assert.match(JSON.stringify(await admin.json()), /No pairing QR/);
    } finally {
      delete process.env.API_KEYS;
    }
  });
});
