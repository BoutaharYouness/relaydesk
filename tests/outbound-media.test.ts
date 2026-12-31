import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ensureDirectories } from '../src/config.js';
import { closeDatabase, saveMessage } from '../src/db/index.js';
import {
  buildOutboundMediaContent,
  inferMimeTypeFromName,
  loadOutboundMedia,
  MAX_OUTBOUND_MEDIA_BYTES,
  resolveQuotedMessage,
} from '../src/whatsapp/index.js';

describe('outbound media loading', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-outbound-media-'));
    process.env.STORAGE_DIR = tmpDir;
    closeDatabase();
    ensureDirectories();
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('loads a local file from the media directory and infers filename and MIME type', async () => {
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const file = path.join(mediaDir, 'photo.PNG');
    const bytes = Buffer.from([137, 80, 78, 71]);
    fs.writeFileSync(file, bytes);

    const loaded = await loadOutboundMedia('photo.PNG', { mediaType: 'image' });
    assert.deepEqual(loaded.buffer, bytes);
    assert.equal(loaded.fileName, 'photo.PNG');
    assert.equal(loaded.mimetype, 'image/png');
    assert.equal(loaded.size, bytes.length);

    assert.equal(inferMimeTypeFromName('clip.MP4'), 'video/mp4');
    assert.equal(inferMimeTypeFromName('no-extension'), undefined);
  });

  it('honours file_name and mimetype overrides', async () => {
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const file = path.join(mediaDir, 'blob.bin');
    fs.writeFileSync(file, Buffer.from('hello'));
    const loaded = await loadOutboundMedia('blob.bin', {
      mediaType: 'document',
      fileName: '../report.pdf',
      mimetype: 'application/pdf',
    });
    assert.equal(loaded.fileName, 'report.pdf');
    assert.equal(loaded.mimetype, 'application/pdf');
  });

  it('rejects missing paths, directories, empty files, bad protocols and oversized files', async () => {
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    await assert.rejects(
      loadOutboundMedia('missing.png', { mediaType: 'image' }),
      /not found/i
    );
    const subdir = path.join(mediaDir, 'subdir');
    fs.mkdirSync(subdir, { recursive: true });
    await assert.rejects(loadOutboundMedia('subdir', { mediaType: 'image' }), /not a file/i);
    await assert.rejects(loadOutboundMedia('', { mediaType: 'image' }), /source is required/i);
    await assert.rejects(
      loadOutboundMedia('ftp://example.com/pic.png', { mediaType: 'image' }),
      /unsupported media source/i
    );

    const empty = path.join(mediaDir, 'empty.txt');
    fs.writeFileSync(empty, '');
    await assert.rejects(loadOutboundMedia('empty.txt', { mediaType: 'document' }), /empty/i);

    const big = path.join(mediaDir, 'big.bin');
    const fd = fs.openSync(big, 'w');
    fs.ftruncateSync(fd, MAX_OUTBOUND_MEDIA_BYTES + 1);
    fs.closeSync(fd);
    await assert.rejects(loadOutboundMedia('big.bin', { mediaType: 'document' }), /size limit/i);
  });

  it('confines local media to relative paths inside the media directory', async () => {
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const secret = path.join(tmpDir, 'secret.txt');
    fs.writeFileSync(secret, 'top secret');

    // Absolute, drive-qualified, UNC and traversal paths are all rejected.
    await assert.rejects(
      loadOutboundMedia(secret, { mediaType: 'document' }),
      /relative path inside the RelayDesk media directory/i
    );
    await assert.rejects(
      loadOutboundMedia(path.join(mediaDir, 'photo.png'), { mediaType: 'image' }),
      /relative path inside the RelayDesk media directory/i
    );
    for (const source of ['../secret.txt', 'sub/../../secret.txt', '..\\secret.txt', 'photo\u0000.png']) {
      await assert.rejects(
        loadOutboundMedia(source, { mediaType: 'document' }),
        /relative path inside the RelayDesk media directory|invalid/i
      );
    }

    // A symlink inside the media directory that points outside must be rejected.
    const link = path.join(mediaDir, 'escape-link.txt');
    try {
      fs.symlinkSync(secret, link);
    } catch {
      // Windows without Developer Mode cannot create symlinks; the path checks
      // above still cover traversal and absolute paths there.
      return;
    }
    await assert.rejects(
      loadOutboundMedia('escape-link.txt', { mediaType: 'document' }),
      /outside the RelayDesk media directory/i
    );
  });

  it('downloads an http URL and uses its content-type and path filename', async () => {
    const payload = Buffer.from([1, 2, 3, 4, 5]);
    const server = http.createServer((req, res) => {
      if (req.url === '/pic.png') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': payload.length });
        res.end(payload);
      } else if (req.url === '/raw') {
        res.writeHead(200, { 'content-type': 'image/webp; charset=binary' });
        res.end(payload);
      } else {
        res.writeHead(404);
        res.end('not here');
      }
    });
    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const prevAllowPrivate = process.env.OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS;
    try {
      delete process.env.OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS;
      await assert.rejects(
        () => loadOutboundMedia(`${base}/pic.png`, { mediaType: 'image' }),
        /loopback or private/i
      );

      process.env.OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS = 'true';
      const loaded = await loadOutboundMedia(`${base}/pic.png`, { mediaType: 'image' });
      assert.deepEqual(loaded.buffer, payload);
      assert.equal(loaded.fileName, 'pic.png');
      assert.equal(loaded.mimetype, 'image/png');

      const fromHeader = await loadOutboundMedia(`${base}/raw`, { mediaType: 'image' });
      assert.equal(fromHeader.mimetype, 'image/webp');
      assert.equal(fromHeader.fileName, 'raw');

      await assert.rejects(loadOutboundMedia(`${base}/missing`, { mediaType: 'image' }), /HTTP 404/);
    } finally {
      if (prevAllowPrivate === undefined) delete process.env.OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS;
      else process.env.OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS = prevAllowPrivate;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('builds the right Baileys content shape for each media type', () => {
    const buffer = Buffer.from('abc');
    const image = buildOutboundMediaContent({
      mediaType: 'image',
      buffer,
      mimetype: 'image/jpeg',
      caption: 'Hi',
    }) as unknown as Record<string, unknown>;
    assert.equal(image.image, buffer);
    assert.equal(image.caption, 'Hi');

    const audio = buildOutboundMediaContent({
      mediaType: 'audio',
      buffer,
      mimetype: 'audio/ogg',
      ptt: true,
    }) as unknown as Record<string, unknown>;
    assert.equal(audio.audio, buffer);
    assert.equal(audio.ptt, true);

    const document = buildOutboundMediaContent({
      mediaType: 'document',
      buffer,
      mimetype: 'application/pdf',
      fileName: 'notes.pdf',
      caption: 'Here',
    }) as unknown as Record<string, unknown>;
    assert.equal(document.document, buffer);
    assert.equal(document.fileName, 'notes.pdf');
    assert.equal(document.caption, 'Here');
  });
});

describe('quoted reply resolution', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-quoted-reply-'));
    process.env.STORAGE_DIR = tmpDir;
    closeDatabase();
    ensureDirectories();

    const add = (id: string, account: string, chat: string, text: string, raw?: string | null) => {
      saveMessage({
        id,
        account_id: account,
        chat_jid: chat,
        sender_jid: chat,
        sender_name: 'Nina Berger',
        phone_number: null,
        text,
        timestamp: Date.now(),
        from_me: 0,
        is_read: 1,
        raw_json:
          raw === undefined
            ? JSON.stringify({
                key: { remoteJid: chat, fromMe: false, id },
                message: { conversation: text },
              })
            : raw,
      });
    };

    add('q-shared', 'default', 'chat-a@s.whatsapp.net', 'default copy');
    add('q-shared', 'work', 'chat-w@s.whatsapp.net', 'work copy');
    add('q-other-chat', 'default', 'chat-b@s.whatsapp.net', 'other chat');
    add('q-bad-raw', 'default', 'chat-a@s.whatsapp.net', 'bad raw', 'not json');
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('resolves the same message id by account and same chat', () => {
    const fromDefault = resolveQuotedMessage('default', 'chat-a@s.whatsapp.net', 'q-shared');
    assert.equal((fromDefault.message as { conversation?: string }).conversation, 'default copy');

    const fromWork = resolveQuotedMessage('work', 'chat-w@s.whatsapp.net', 'q-shared');
    assert.equal((fromWork.message as { conversation?: string }).conversation, 'work copy');
  });

  it('rejects a message from another chat, another account, a missing id or bad raw payload', () => {
    assert.throws(
      () => resolveQuotedMessage('default', 'chat-b@s.whatsapp.net', 'q-shared'),
      /different chat/i
    );
    assert.throws(
      () => resolveQuotedMessage('work', 'chat-w@s.whatsapp.net', 'q-other-chat'),
      /not found/i
    );
    assert.throws(
      () => resolveQuotedMessage('default', 'chat-a@s.whatsapp.net', 'missing'),
      /not found/i
    );
    assert.throws(
      () => resolveQuotedMessage('default', 'chat-a@s.whatsapp.net', 'q-bad-raw'),
      /invalid stored raw payload/i
    );
  });
});
