import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { closeDatabase } from '../src/db/index.js';
import {
  assertSafeOutboundHttpUrl,
  isCloudMetadataHost,
  isPrivateOrLoopbackHost,
} from '../src/middleware/url-safety.js';
import { createServerApp } from '../src/server.js';
import { shutdownAllWhatsAppAccounts } from '../src/whatsapp/index.js';
import { loadOutboundMedia } from '../src/whatsapp/outbound-media.js';

async function listen(app: ReturnType<typeof createServerApp>): Promise<{ server: Server; base: string }> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${address.port}` };
}

describe('RelayDesk v2 security hardening & honest endpoints', () => {
  let tmpDir: string;
  let server: Server;
  let base: string;
  const fakeQrPayload = 'SUPER_SECRET_QR_PAIRING_PAYLOAD_XYZ';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaydesk-sec-v2-'));
    process.env.STORAGE_DIR = tmpDir;
    delete process.env.API_KEY;
    delete process.env.API_KEYS;
    delete process.env.CRM_PASSWORD;
    closeDatabase();
    const app = createServerApp({ getCurrentQr: () => fakeQrPayload });
    ({ server, base } = await listen(app));
  });

  after(async () => {
    shutdownAllWhatsAppAccounts();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('emits standard HTTP security headers and explicit CORS metadata', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-dns-prefetch-control'), 'off');
    assert.ok(res.headers.get('permissions-policy'));
    const body = (await res.json()) as { service: string };
    assert.equal(body.service, 'relaydesk');
  });

  it('serves /ready checking database connectivity and dynamic /api/mcp/status', async () => {
    const readyRes = await fetch(`${base}/ready`);
    assert.equal(readyRes.status, 200);
    const ready = (await readyRes.json()) as { status: string; service: string };
    assert.equal(ready.status, 'ready');
    assert.equal(ready.service, 'relaydesk');

    const statusRes = await fetch(`${base}/api/mcp/status`);
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as {
      tool_count: number;
      resource_count: number;
      prompt_count: number;
      client_count: number;
    };
    assert.equal(status.tool_count, 73);
    assert.equal(status.resource_count, 6);
    assert.equal(status.prompt_count, 4);
    assert.equal(typeof status.client_count, 'number');
  });

  it('renders /qr honestly without fake pairing code, Whisper, or encryption claims', async () => {
    const res = await fetch(`${base}/qr`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('RelayDesk'));
    assert.ok(!/whisper/i.test(html), 'QR page must not claim Whisper support');
    assert.ok(!/Or enter pairing code/i.test(html), 'QR page must not show fake pairing code');
    assert.ok(!/encrypted local SQLite/i.test(html), 'QR page must not falsely claim DB encryption');
  });

  it('blocks cloud metadata endpoints and private IPs via SSRF url-safety guard', async () => {
    assert.equal(isCloudMetadataHost('169.254.169.254'), true);
    assert.equal(isCloudMetadataHost('metadata.google.internal'), true);
    assert.equal(isCloudMetadataHost('::ffff:169.254.169.254'), true);
    assert.equal(isCloudMetadataHost('example.com'), false);

    assert.equal(isPrivateOrLoopbackHost('127.0.0.1'), true);
    assert.equal(isPrivateOrLoopbackHost('localhost'), true);
    assert.equal(isPrivateOrLoopbackHost('10.0.0.5'), true);
    assert.equal(isPrivateOrLoopbackHost('192.168.1.1'), true);
    assert.equal(isPrivateOrLoopbackHost('::1'), true);
    assert.equal(isPrivateOrLoopbackHost('93.184.216.34'), false);

    assert.throws(
      () => assertSafeOutboundHttpUrl('http://169.254.169.254/latest/meta-data', { allowPrivateIps: true, label: 'Webhook' }),
      /cloud metadata/i
    );
    assert.throws(
      () => assertSafeOutboundHttpUrl('http://127.0.0.1:8080/internal', { allowPrivateIps: false, label: 'Media URL' }),
      /loopback or private/i
    );
    assert.doesNotThrow(
      () => assertSafeOutboundHttpUrl('http://127.0.0.1:8080/hook', { allowPrivateIps: true, label: 'Webhook' })
    );

    await assert.rejects(
      () => loadOutboundMedia('http://169.254.169.254/latest/meta-data', { mediaType: 'image' }),
      /cloud metadata/i
    );
  });

  it('never leaks raw QR payloads in POST/PUT /api/accounts JSON responses', async () => {
    const createRes = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Work Test' }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      account: { id: string };
      live: Record<string, unknown>;
    };
    assert.equal('qrCode' in created.live, false);
    assert.equal('has_pending_qr' in created.live, true);

    const updateRes = await fetch(`${base}/api/accounts/${encodeURIComponent(created.account.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Work Renamed' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = (await updateRes.json()) as { live: Record<string, unknown> };
    assert.equal('qrCode' in updated.live, false);
    assert.equal('has_pending_qr' in updated.live, true);

    const delRes = await fetch(`${base}/api/accounts/${encodeURIComponent(created.account.id)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
  });
});
