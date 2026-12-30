import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { ensureDirectories } from '../src/config.js';
import { closeDatabase, saveMessage } from '../src/db/index.js';
import type { ChatMessage } from '../src/types.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function seedMessage(): ChatMessage {
  return {
    id: 'backup-message-1',
    account_id: 'default',
    chat_jid: 'backup@s.whatsapp.net',
    sender_jid: 'backup@s.whatsapp.net',
    sender_name: 'Backup Test',
    phone_number: null,
    text: 'survives backup and restore',
    timestamp: Date.now(),
    from_me: 0,
    is_read: 0,
    raw_json: null,
  };
}

describe('database backup and restore drill', () => {
  let tmpDir: string;
  let dbPath: string;
  let backupPath: string;
  let restoredPath: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-backup-drill-'));
    process.env.STORAGE_DIR = tmpDir;
    closeDatabase();
    ensureDirectories();
    saveMessage(seedMessage());
    closeDatabase();
    dbPath = path.join(tmpDir, 'db', 'whatsapp.db');
    backupPath = path.join(tmpDir, 'backups', 'snapshot.db');
    restoredPath = path.join(tmpDir, 'restored.db');
  });

  after(() => {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it('makes an integrity-checked backup', () => {
    const output = JSON.parse(
      execFileSync(
        process.execPath,
        [path.join(root, 'scripts', 'backup-db.mjs'), '--db', dbPath, '--out', backupPath],
        { encoding: 'utf8' }
      )
    );
    assert.equal(output.ok, true);
    assert.equal(output.messages, 1);
    assert.equal(fs.existsSync(backupPath), true);
  });

  it('restores to a new database and preserves the message', () => {
    const output = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(root, 'scripts', 'restore-db.mjs'),
          backupPath,
          '--confirm',
          '--db',
          restoredPath,
        ],
        { encoding: 'utf8' }
      )
    );
    assert.equal(output.ok, true);
    assert.equal(output.messages, 1);
    assert.equal(fs.existsSync(restoredPath), true);
  });

  it('replaces a live WAL database cleanly and keeps a pre-restore safety copy', () => {
    const liveDir = path.join(tmpDir, 'live');
    fs.mkdirSync(liveDir, { recursive: true });
    const livePath = path.join(liveDir, 'whatsapp.db');
    const live = new Database(livePath);
    live.pragma('journal_mode = WAL');
    live.exec('CREATE TABLE marker (value TEXT)');
    live.prepare('INSERT INTO marker VALUES (?)').run('current');
    live.close();
    fs.writeFileSync(`${livePath}-wal`, Buffer.from('stale wal bytes'));
    fs.writeFileSync(`${livePath}-shm`, Buffer.from('stale shm bytes'));

    const output = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(root, 'scripts', 'restore-db.mjs'),
          backupPath,
          '--confirm',
          '--db',
          livePath,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
    );
    assert.equal(output.ok, true);
    assert.equal(fs.existsSync(`${livePath}-wal`), false);
    assert.equal(fs.existsSync(`${livePath}-shm`), false);

    const restored = new Database(livePath, { readonly: true });
    try {
      const integrity = restored.pragma('integrity_check');
      assert.equal(Object.values(integrity[0])[0], 'ok');
      const row = restored.prepare('SELECT COUNT(*) AS count FROM messages').get() as {
        count: number;
      };
      assert.equal(row.count, 1);
      const marker = restored
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'marker'")
        .get();
      assert.equal(marker, undefined);
    } finally {
      restored.close();
    }
    const files = fs.readdirSync(liveDir);
    assert.equal(
      files.filter((name) => name.includes('.pre-restore-')).length,
      1,
      files.join(', ')
    );
  });
});
