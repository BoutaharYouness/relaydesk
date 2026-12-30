import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parseApiKeys } from '../src/api-keys.js';
import { ensureDirectories } from '../src/config.js';
import {
  closeDatabase,
  createAccountRecord,
  getDatabase,
  resolveAccountIdFromDb,
  updateAccountRecord,
} from '../src/db/index.js';
import { createWhatsAppMcpServer } from '../src/mcp/server.js';
import { isSameAuthContext } from '../src/middleware/auth.js';
import { createOutboundDraft, getOutboundDraft } from '../src/outbound-drafts.js';
import { sendOutboundDraft } from '../src/outbound-draft-send.js';
import { countOutbox, isPermanentOutboxError } from '../src/outbound-outbox.js';
import { createServerApp } from '../src/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('hardening regressions', () => {
  it('rejects API_KEYS labels reserved for built-in identities', () => {
    const parsed = parseApiKeys(
      [
        'api-key:admin:12345678-reserved',
        'crm-session:admin:12345678-reserved',
        'anonymous:admin:12345678-reserved',
        'reader:read:12345678-valid',
      ].join(';')
    );
    assert.deepEqual(
      parsed.map((key) => key.label),
      ['reader']
    );
  });

  it('compares MCP session ownership by both label and source', () => {
    const base = { label: 'reader', scopes: ['read'] as const };
    assert.equal(
      isSameAuthContext(
        { ...base, scopes: [...base.scopes], source: 'env' },
        { ...base, scopes: [...base.scopes], source: 'env' }
      ),
      true
    );
    assert.equal(
      isSameAuthContext(
        { ...base, scopes: [...base.scopes], source: 'env' },
        { ...base, scopes: [...base.scopes], source: 'session' }
      ),
      false
    );
    assert.equal(
      isSameAuthContext(
        { label: 'a', scopes: [...base.scopes], source: 'env' },
        { label: 'b', scopes: [...base.scopes], source: 'env' }
      ),
      false
    );
  });

  it('treats invalid recipients and unknown accounts as permanent outbox failures', () => {
    assert.equal(isPermanentOutboxError('Unknown account "ghost".'), true);
    assert.equal(
      isPermanentOutboxError('Could not resolve recipient "not a jid".'),
      true
    );
    assert.equal(isPermanentOutboxError('WhatsApp account "default" is not connected.'), false);
  });

  it('rejects unknown account identifiers but accepts exact phone matches', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-reg-accounts-'));
    try {
      process.env.STORAGE_DIR = tmpDir;
      closeDatabase();
      ensureDirectories();
      getDatabase();
      const work = createAccountRecord('Work', 'work');
      updateAccountRecord(work.id, { phone_number: '15550002222' });
      assert.equal(resolveAccountIdFromDb('work'), 'work');
      assert.equal(resolveAccountIdFromDb('WORK'), 'work');
      assert.equal(resolveAccountIdFromDb('+1 555 000 2222'), 'work');
      assert.throws(() => resolveAccountIdFromDb('ghost'), /Unknown account/);
      assert.throws(() => resolveAccountIdFromDb('555'), /Unknown account/);
    } finally {
      closeDatabase();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      delete process.env.STORAGE_DIR;
    }
  });

  it('loads .env values in CLI scripts without overriding existing environment', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-reg-env-'));
    try {
      const envPath = path.join(tmpDir, '.env');
      fs.writeFileSync(
        envPath,
        [
          '# comment',
          'RELAYDESK_TEST_ENV=from-file',
          'RELAYDESK_TEST_QUOTE="quoted value"',
          'PREEXISTING=override-attempt',
        ].join('\n')
      );
      const loaderUrl = pathToFileURL(path.join(ROOT, 'scripts', 'env.mjs')).href;
      const script = `
        import { loadEnv } from ${JSON.stringify(loaderUrl)};
        process.env.PREEXISTING = 'keep';
        const loaded = loadEnv(${JSON.stringify(envPath)});
        console.log(JSON.stringify({
          loaded,
          a: process.env.RELAYDESK_TEST_ENV,
          b: process.env.RELAYDESK_TEST_QUOTE,
          c: process.env.PREEXISTING,
        }));
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: tmpDir,
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      const parsed = JSON.parse(result.stdout.trim()) as {
        loaded: boolean;
        a: string;
        b: string;
        c: string;
      };
      assert.equal(parsed.loaded, true);
      assert.equal(parsed.a, 'from-file');
      assert.equal(parsed.b, 'quoted value');
      assert.equal(parsed.c, 'keep');

      const missing = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { loadEnv } from ${JSON.stringify(loaderUrl)}; console.log(loadEnv(${JSON.stringify(
            path.join(tmpDir, 'missing.env')
          )}));`,
        ],
        { cwd: tmpDir, encoding: 'utf8' }
      );
      assert.equal(missing.status, 0, missing.stderr);
      assert.equal(missing.stdout.trim(), 'false');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses to restore a database while a recorded RelayDesk process is alive', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-reg-restore-'));
    try {
      const fakeBackup = path.join(tmpDir, 'backup.db');
      fs.writeFileSync(fakeBackup, 'not-a-real-db');
      fs.writeFileSync(path.join(tmpDir, '.relaydesk.pid'), `${process.pid}\n`);
      const result = spawnSync(
        process.execPath,
        [path.join(ROOT, 'scripts', 'restore-db.mjs'), fakeBackup, '--confirm'],
        { cwd: tmpDir, encoding: 'utf8' }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /appears to be running/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('HTTP and MCP hardening regressions', () => {
  const ENV_KEYS = [
    'STORAGE_DIR',
    'CRM_PASSWORD',
    'API_KEY',
    'API_KEYS',
    'RATE_LIMIT_RPM',
    'PUBLIC_URL',
    'OUTBOUND_CONFIRMATION',
    'OUTBOUND_DRAFT_TTL_MS',
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;
  let server: Server;
  let base: string;
  const API_KEY = 'regression-api-key-12345';
  let mcpClient: Client;
  let mcpServer: ReturnType<typeof createWhatsAppMcpServer>;

  before(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-reg-http-'));
    process.env.STORAGE_DIR = tmpDir;
    process.env.CRM_PASSWORD = 'regression-crm-password';
    process.env.API_KEY = API_KEY;
    delete process.env.API_KEYS;
    process.env.RATE_LIMIT_RPM = '0';
    delete process.env.OUTBOUND_CONFIRMATION;
    delete process.env.OUTBOUND_DRAFT_TTL_MS;
    closeDatabase();
    ensureDirectories();
    getDatabase();

    server = createServerApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.PUBLIC_URL = base;

    mcpServer = createWhatsAppMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    mcpClient = new Client({ name: 'regression-test', version: '1.0.0' });
    await Promise.all([
      mcpClient.connect(clientTransport),
      mcpServer.connect(serverTransport),
    ]);
  });

  after(async () => {
    await mcpClient.close().catch(() => {});
    await mcpServer.close().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${API_KEY}`, ...extra };
  }

  function textOf(result: { content?: unknown }): string {
    const content = result.content as Array<{ type: string; text?: string }> | undefined;
    return content?.find((block) => block.type === 'text')?.text || '';
  }

  it('gates detailed health telemetry and rejects anonymous MCP when CRM auth is configured', async () => {
    const publicHealth = await fetch(`${base}/health`);
    assert.equal(publicHealth.status, 200);
    const publicPayload = (await publicHealth.json()) as Record<string, unknown>;
    assert.equal(publicPayload.status, 'online');
    assert.equal('storage' in publicPayload, false);
    assert.equal('diagnostics' in publicPayload, false);

    const detailed = await fetch(`${base}/health`, { headers: authHeaders() });
    assert.equal(detailed.status, 200);
    const detailedPayload = (await detailed.json()) as Record<string, unknown>;
    assert.ok('storage' in detailedPayload);
    assert.ok('diagnostics' in detailedPayload);

    const anonymousMcp = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'anon', version: '1.0.0' },
        },
      }),
    });
    assert.equal(anonymousMcp.status, 401);
    await anonymousMcp.arrayBuffer();
  });

  it('maps unknown accounts to 400 across HTTP routes and media downloads', async () => {
    const checks: Array<Promise<Response>> = [
      fetch(`${base}/api/analytics?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/semantic/status?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/semantic/search?q=hello&account_id=ghost-account`, {
        headers: authHeaders(),
      }),
      fetch(`${base}/api/tasks?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          account_id: 'ghost-account',
          chat: '15550001111',
          title: 'Ghost task',
        }),
      }),
      fetch(`${base}/media/missing-message?account_id=ghost-account`, {
        headers: authHeaders(),
      }),
      fetch(`${base}/api/outbound/drafts`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          account_id: 'ghost-account',
          recipient: '15550001111@s.whatsapp.net',
          text: 'Hello',
        }),
      }),
      fetch(`${base}/api/profiles?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/profiles/15550001111@s.whatsapp.net?account_id=ghost-account`, {
        headers: authHeaders(),
      }),
      fetch(`${base}/api/profiles/15550001111@s.whatsapp.net/brief?account_id=ghost-account`, {
        headers: authHeaders(),
      }),
      fetch(
        `${base}/api/profiles/15550001111@s.whatsapp.net/avatar?account_id=ghost-account`,
        { headers: authHeaders() }
      ),
      fetch(`${base}/api/outbox?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/reminders?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/outbound/drafts?account_id=ghost-account`, { headers: authHeaders() }),
      fetch(`${base}/api/profiles/15550001111@s.whatsapp.net`, {
        method: 'PUT',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ account_id: 'ghost-account', display_name: 'Ghost' }),
      }),
      fetch(`${base}/api/profiles/15550001111@s.whatsapp.net?account_id=ghost-account`, {
        headers: authHeaders(),
      }),
    ];
    const responses = await Promise.all(checks);
    for (const response of responses) {
      assert.equal(response.status, 400, await response.clone().text());
    }
    await Promise.all(responses.map((response) => response.arrayBuffer()));
  });

  it('serves the /profiles/index.html shell without directory leakage', async () => {
    const response = await fetch(`${base}/profiles/index.html`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /\/profiles\/app\.js/);
    assert.match(response.headers.get('cache-control') || '', /no-store/);
  });

  it('advertises PUBLIC_URL in the SSE endpoint event rather than the Host header', async () => {
    const controller = new AbortController();
    const response = await fetch(`${base}/sse`, {
      headers: authHeaders(),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      text,
      new RegExp(`event: endpoint\\ndata: ${escapedBase}/messages\\?sessionId=`)
    );
    controller.abort();
    await reader.cancel().catch(() => {});
  });

  it('allows only one concurrent send of an approved draft', async () => {
    const draft = createOutboundDraft({
      accountId: 'default',
      recipient: '15550001111',
      recipientJid: '15550001111@s.whatsapp.net',
      kind: 'text',
      body: 'Send me exactly once',
      createdBy: 'regression-test',
    });
    let releaseSend!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let sendCalls = 0;
    const sendText = async () => {
      sendCalls += 1;
      await gate;
      return {
        success: true,
        accountId: 'default',
        messageId: 'reg-concurrent-sent',
        recipient: '15550001111@s.whatsapp.net',
        timestamp: Date.now(),
      };
    };
    const first = sendOutboundDraft({
      draftId: draft.id,
      actor: 'regression-test',
      confirm: true,
      sendText,
    });
    await assert.rejects(
      sendOutboundDraft({
        draftId: draft.id,
        actor: 'regression-test',
        confirm: true,
        sendText,
      }),
      /being sent|cannot be sent/i
    );
    assert.equal(getOutboundDraft(draft.id)?.status, 'sending');
    releaseSend();
    const outcome = await first;
    assert.equal(outcome.kind, 'sent');
    assert.equal(sendCalls, 1);
    assert.equal(getOutboundDraft(draft.id)?.status, 'sent');
  });

  it('creates drafts over HTTP, rejects invalid recipients, and locks approved content', async () => {
    const invalid = await fetch(`${base}/api/outbound/drafts`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ recipient: 'definitely not a recipient', text: 'Hello' }),
    });
    assert.equal(invalid.status, 400);
    await invalid.arrayBuffer();

    const emptyText = await fetch(`${base}/api/outbound/drafts`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ recipient: '15550001111@s.whatsapp.net', text: '   ' }),
    });
    assert.equal(emptyText.status, 400);
    await emptyText.arrayBuffer();

    const badMedia = await fetch(`${base}/api/outbound/drafts`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        recipient: '15550001111@s.whatsapp.net',
        kind: 'media',
        media_type: 'bogus',
        source: '/tmp/example.jpg',
      }),
    });
    assert.equal(badMedia.status, 400);
    await badMedia.arrayBuffer();

    const created = await fetch(`${base}/api/outbound/drafts`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ recipient: '15550001111@s.whatsapp.net', text: 'Hello' }),
    });
    assert.equal(created.status, 201);
    const createdPayload = (await created.json()) as {
      status: string;
      draft: { draft_id: string; status: string };
    };
    assert.equal(createdPayload.status, 'draft_created');
    assert.equal(createdPayload.draft.status, 'pending');
    const draftId = createdPayload.draft.draft_id;

    const approved = await fetch(`${base}/api/outbound/drafts/${draftId}/approve`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.equal(approved.status, 200);
    await approved.arrayBuffer();

    const editAfterApprove = await fetch(`${base}/api/outbound/drafts/${draftId}`, {
      method: 'PATCH',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ text: 'Changed after approval' }),
    });
    assert.equal(editAfterApprove.status, 409);
    await editAfterApprove.arrayBuffer();

    const reapprove = await fetch(`${base}/api/outbound/drafts/${draftId}/approve`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.equal(reapprove.status, 409);
    await reapprove.arrayBuffer();

    const sendingFilter = await fetch(`${base}/api/outbound/drafts?status=sending`, {
      headers: authHeaders(),
    });
    assert.equal(sendingFilter.status, 200);
    await sendingFilter.arrayBuffer();

    const rejected = await fetch(`${base}/api/outbound/drafts/${draftId}/reject`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ reason: 'changed my mind' }),
    });
    assert.equal(rejected.status, 200);
    await rejected.arrayBuffer();
  });

  it('rejects invalid recipients and unknown accounts in outbound MCP tools without queuing', async () => {
    const beforeCount = countOutbox();
    const badRecipient = await mcpClient.callTool({
      name: 'send_whatsapp_message',
      arguments: { recipient_number: 'definitely not a recipient', text: 'Hello' },
    });
    assert.equal(badRecipient.isError, true);
    assert.match(textOf(badRecipient), /Could not resolve recipient/i);

    const badMediaRecipient = await mcpClient.callTool({
      name: 'send_media',
      arguments: {
        recipient_number: 'definitely not a recipient',
        media_type: 'image',
        source: '/tmp/not-a-real-image.jpg',
        caption: 'Hello',
      },
    });
    assert.equal(badMediaRecipient.isError, true);
    assert.match(textOf(badMediaRecipient), /Could not resolve recipient/i);

    const unknownAccount = await mcpClient.callTool({
      name: 'send_whatsapp_message',
      arguments: {
        recipient_number: '15550001111@s.whatsapp.net',
        text: 'Hello',
        account: 'ghost-account',
      },
    });
    assert.equal(unknownAccount.isError, true);
    assert.match(textOf(unknownAccount), /Unknown account/i);

    const badOptOut = await mcpClient.callTool({
      name: 'set_outbound_opt_out',
      arguments: { recipient: 'not a recipient', opted_out: true },
    });
    assert.equal(badOptOut.isError, true);
    assert.match(textOf(badOptOut), /Could not resolve/i);

    const unknownTaskAccount = await mcpClient.callTool({
      name: 'list_tasks',
      arguments: { account: 'ghost-account' },
    });
    assert.equal(unknownTaskAccount.isError, true);
    assert.match(textOf(unknownTaskAccount), /Unknown account/i);

    assert.equal(countOutbox(), beforeCount);
  });

  it('returns per-account profile entries for unread messages across accounts', async () => {
    createAccountRecord('Second', 'second');
    const jid = '15550009999@s.whatsapp.net';
    const timestamp = Date.now();
    const insert = getDatabase().prepare(`
      INSERT INTO contact_profiles (account_id, jid, display_name, phone_number, is_group, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `);
    insert.run('default', jid, 'Default Contact', '15550009999', timestamp, timestamp);
    insert.run('second', jid, 'Second Contact', '15550009999', timestamp, timestamp);
    const insertMsg = getDatabase().prepare(`
      INSERT INTO messages (
        id, account_id, chat_jid, sender_jid, sender_name, phone_number,
        text, timestamp, from_me, is_read
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    `);
    const now = Date.now();
    insertMsg.run('reg-unread-1', 'default', jid, jid, 'Default Contact', '15550009999', 'Hi from default', now);
    insertMsg.run('reg-unread-2', 'second', jid, jid, 'Second Contact', '15550009999', 'Hi from second', now + 1);

    const result = await mcpClient.callTool({
      name: 'get_unread_messages',
      arguments: { account: 'all', mark_as_read: false, limit: 10 },
    });
    assert.notEqual(result.isError, true);
    const payload = JSON.parse(textOf(result)) as {
      contact_profiles: Record<string, { display_name?: string }>;
    };
    const keys = Object.keys(payload.contact_profiles).filter((key) => key.endsWith(jid));
    assert.equal(keys.length, 2);
    const names = keys
      .map((key) => payload.contact_profiles[key].display_name)
      .sort();
    assert.deepEqual(names, ['Default Contact', 'Second Contact']);
  });
});
