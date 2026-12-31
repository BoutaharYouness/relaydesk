import express from 'express';
import { getDatabase } from '../db/index.js';
import { getCurrentQr, getWhatsAppStatus, renderQrSvg } from '../whatsapp/index.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readIndexStats(): { messages: number; contacts: number; audioMessages: number; sizeMb: string } {
  try {
    const db = getDatabase();
    const messagesRow = db.prepare('SELECT COUNT(*) AS count FROM messages').get() as
      | { count: number }
      | undefined;
    const contactsRow = db.prepare('SELECT COUNT(*) AS count FROM contact_profiles').get() as
      | { count: number }
      | undefined;
    let audioMessages = 0;
    try {
      const audioRow = db
        .prepare("SELECT COUNT(*) AS count FROM messages WHERE COALESCE(raw_json, '') LIKE '%audioMessage%'")
        .get() as { count: number } | undefined;
      audioMessages = Number(audioRow?.count) || 0;
    } catch {
      audioMessages = 0;
    }
    let sizeBytes = 0;
    try {
      const pages = db.prepare('PRAGMA page_count').get() as { page_count?: number } | undefined;
      const pageSize = db.prepare('PRAGMA page_size').get() as { page_size?: number } | undefined;
      sizeBytes = Number(pages?.page_count || 0) * Number(pageSize?.page_size || 0);
    } catch {
      sizeBytes = 0;
    }
    return {
      messages: Number(messagesRow?.count) || 0,
      contacts: Number(contactsRow?.count) || 0,
      audioMessages,
      sizeMb: sizeBytes > 0 ? (sizeBytes / (1024 * 1024)).toFixed(1) + ' MB' : 'local',
    };
  } catch {
    return { messages: 0, contacts: 0, audioMessages: 0, sizeMb: 'local' };
  }
}

function page(options: {
  state: 'connected' | 'qr' | 'initializing';
  accountLabel: string;
  phone: string;
  qrSvg?: string;
  stats: { messages: number; contacts: number; audioMessages: number; sizeMb: string };
  refreshSeconds?: number;
}): string {
  const { state, accountLabel, phone, qrSvg, stats, refreshSeconds } = options;
  const connected = state === 'connected';
  const pct = connected ? 100 : state === 'qr' ? 65 : 15;
  const heading = connected
    ? 'Bridge connected locally.'
    : state === 'qr'
    ? 'Scan to link your device.'
    : 'Preparing your local bridge.';
  const kicker = connected ? 'WhatsApp account linked' : 'Link WhatsApp Account';
  const lede = connected
    ? `Messages from ${escapeHtml(accountLabel)}${phone ? ' (' + escapeHtml(phone) + ')' : ''} sync directly into your local SQLite WAL store.`
    : 'Scan the QR code below from WhatsApp on your phone. Messages sync directly into your local SQLite WAL database.';
  const refresh = refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}" />` : '';

  const qrBlock = qrSvg
    ? `<div class="qr-wrap"><div class="qr-box" aria-label="WhatsApp pairing QR code">${qrSvg}</div><ol class="pair-steps">` +
      `<li>Open <strong>WhatsApp</strong> on your phone</li><li>Tap <strong>Linked devices</strong> → <strong>Link a device</strong></li><li>Point your camera at this QR code</li></ol></div>`
    : connected
    ? `<div class="pair-code-row"><span>Status</span><span class="pair-code mono">CONNECTED</span></div>`
    : `<div class="pair-code-row"><span>Generating QR code</span><span class="pair-code mono">…</span></div>`;

  const statusLine = connected
    ? `<i style="width:6px;height:6px;display:block;background:var(--accent);border-radius:50%"></i>Bridge socket connected · syncing locally`
    : state === 'qr'
    ? `<i style="width:6px;height:6px;display:block;background:var(--accent);border-radius:50%"></i>QR rendered locally · auto-refreshes every ${refreshSeconds || 20}s`
    : `<i style="width:6px;height:6px;display:block;background:var(--accent);border-radius:50%"></i>Starting local bridge…`;
  const indexNote = connected
    ? 'Local index is live. New messages are indexed as they arrive.'
    : state === 'qr'
    ? 'Pairing payloads are rendered locally as SVG and never sent to third-party image hosts.'
    : 'Waiting for the WhatsApp WebSocket to emit a pairing QR code…';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>RelayDesk — ${connected ? 'Connected' : 'Pair WhatsApp'}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="/profiles/logo-icon.svg" />
  ${refresh}
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/profiles/styles.css" />
</head>
<body class="theme-dark">
  <div class="auth-nav">
    <div class="brand"><img src="/profiles/logo-icon.svg" alt="" width="24" height="24" style="border-radius:6px" /><span class="brand-name">RelayDesk</span></div>
    <div class="nav-meta"><span>Device Pairing</span><span class="sep"></span><span class="mono">Local SQLite WAL</span></div>
  </div>
  <main class="auth-wrap">
    <section class="pair-card">
      <div class="pair-left">
        <div>
          <div class="kicker">${kicker}</div>
          <h1>${heading}</h1>
          <p class="lede" style="margin-bottom:0">${lede}</p>
        </div>
        ${qrBlock}
        <div style="color:var(--faint);display:flex;font-size:11px;align-items:center;justify-content:space-between;gap:10px">
          <span style="gap:6px;display:inline-flex;align-items:center">${statusLine}</span>
          <span class="mono">Account: ${escapeHtml(accountLabel)}</span>
        </div>
      </div>
      <div class="pair-right">
        <div>
          <div class="sync-head"><h2>Local Index Status</h2><span class="sync-pct mono">${pct}%</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="mono" style="color:var(--faint);font-size:11px;margin-top:7px">${indexNote}</div>
        </div>
        <div class="sync-grid">
          <div class="sync-stat"><span>Messages indexed</span><strong class="mono">${stats.messages.toLocaleString('en-US')}</strong></div>
          <div class="sync-stat"><span>Contacts mapped</span><strong class="mono">${stats.contacts.toLocaleString('en-US')}</strong></div>
          <div class="sync-stat"><span>Audio messages</span><strong class="mono">${stats.audioMessages.toLocaleString('en-US')}</strong></div>
          <div class="sync-stat"><span>SQLite DB size</span><strong class="mono">${escapeHtml(stats.sizeMb)}</strong></div>
        </div>
        <div class="privacy-box">
          <strong><span style="width:6px;height:6px;display:inline-block;background:var(--accent);border-radius:50%"></span>Local-First Storage</strong>
          <p>Messages and session keys stay inside your configured STORAGE_DIR. Note: SQLite is stored in standard WAL format without application-layer encryption — protect the host volume with disk encryption and restricted file permissions.</p>
        </div>
      </div>
    </section>
    <div class="auth-foot"><span class="live-dot"></span><span>MCP endpoint available at <span class="mono">/mcp</span><span class="sep">·</span><span class="mono">/sse</span></span></div>
  </main>
</body>
</html>`;
}

export function registerQrRoute(app: express.Express): void {
  app.get('/qr', (req, res) => {
    try {
      const accountParam = req.query.account ? String(req.query.account) : undefined;
      const waStatus = getWhatsAppStatus(accountParam);
      const qr = getCurrentQr(accountParam);
      const accountLabel = waStatus.label || waStatus.accountId || 'Primary';
      const phone = waStatus.phoneNumber || '';
      const stats = readIndexStats();

      if (waStatus.connected) {
        res.send(page({ state: 'connected', accountLabel, phone, stats }));
        return;
      }
      if (!qr) {
        res.send(page({ state: 'initializing', accountLabel, phone, stats, refreshSeconds: 3 }));
        return;
      }
      res.send(page({
        state: 'qr',
        accountLabel,
        phone,
        stats,
        qrSvg: renderQrSvg(qr, { pixelSize: 300 }),
        refreshSeconds: 20,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const unknown = /^Unknown account\b/i.test(message);
      res
        .status(unknown ? 400 : 500)
        .type('text/plain')
        .send(unknown ? 'Unknown account.' : 'Could not render pairing page.');
    }
  });
}
