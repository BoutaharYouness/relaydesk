#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadEnv } from './env.mjs';

loadEnv();

function runningPidFromFile(pidPath) {
  try {
    const raw = fs.readFileSync(pidPath, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

function assertServiceStopped() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = new Set([
    path.join(process.cwd(), '.relaydesk.pid'),
    path.resolve(scriptDir, '..', '.relaydesk.pid'),
  ]);
  for (const pidPath of candidates) {
    const pid = runningPidFromFile(pidPath);
    if (pid) {
      console.error(
        `RelayDesk appears to be running (pid ${pid} from ${pidPath}). ` +
          'Stop relaydesk.service or the background process before restoring the database.'
      );
      process.exit(1);
    }
  }
}

function arg(name) {
  const eqPrefix = `${name}=`;
  for (let i = 2; i < process.argv.length; i += 1) {
    const token = process.argv[i];
    if (token === name) {
      const value = process.argv[i + 1];
      if (!value || value.startsWith('--')) {
        console.error(`Missing value for ${name}.`);
        process.exit(1);
      }
      return value;
    }
    if (token.startsWith(eqPrefix)) {
      const value = token.slice(eqPrefix.length);
      if (!value) {
        console.error(`Missing value for ${name}.`);
        process.exit(1);
      }
      return value;
    }
  }
  return undefined;
}

const args = process.argv.slice(2);
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--db') {
    i += 1;
  } else if (args[i].startsWith('--db=')) {
    // handled by arg()
  } else if (!args[i].startsWith('--')) {
    positional.push(args[i]);
  }
}
const backupArg = positional[0];
const confirmed = args.includes('--confirm');

if (!backupArg || !confirmed) {
  console.error(
    'Usage: node scripts/restore-db.mjs <backup.db> --confirm [--db <target.db>]\n' +
      'Stop relaydesk.service before restoring a live database.'
  );
  process.exit(1);
}

const backupPath = path.resolve(backupArg);
if (!fs.existsSync(backupPath)) {
  console.error(`Backup not found: ${backupPath}`);
  process.exit(1);
}

assertServiceStopped();

const target =
  path.resolve(arg('--db') || process.env.DB_PATH ||
    path.join(process.env.STORAGE_DIR || 'data', 'db', 'whatsapp.db'));

if (backupPath === target) {
  console.error('Backup path and target database path are the same; refusing to restore in place.');
  process.exit(1);
}

const check = new Database(backupPath, { readonly: true, fileMustExist: true });
let integrity;
let backupMessages;
try {
  integrity = check.pragma('integrity_check');
  backupMessages = check.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
  if (!Array.isArray(integrity) || Object.values(integrity[0])[0] !== 'ok') {
    console.error('Backup failed integrity_check; refusing to restore.');
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const safety = target.replace(/\.db$/i, '') + `.pre-restore-${stamp}.db`;
    const current = new Database(target);
    try {
      await current.backup(safety);
    } finally {
      current.close();
    }
    console.error(`Current database saved as ${safety}`);
  }

  // Replace the target from a clean slate. A stopped WAL-mode database can
  // leave -wal/-shm/-journal files behind; if they survive, SQLite may replay
  // them over the restored database. The safety copy above is already complete.
  fs.rmSync(target, { force: true });
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fs.rmSync(`${target}${suffix}`, { force: true });
  }

  await check.backup(target);
  console.log(JSON.stringify({ ok: true, restored: target, messages: backupMessages }, null, 2));
} finally {
  check.close();
}
