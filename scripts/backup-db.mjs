#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadEnv } from './env.mjs';

loadEnv();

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

function defaultDbPath() {
  return path.join(process.env.STORAGE_DIR || 'data', 'db', 'whatsapp.db');
}

function inspect(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check');
    const ok =
      Array.isArray(integrity) &&
      integrity.length === 1 &&
      Object.values(integrity[0])[0] === 'ok';
    const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
    return { ok, messages };
  } finally {
    db.close();
  }
}

const source = path.resolve(arg('--db') || process.env.DB_PATH || defaultDbPath());
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const output = path.resolve(
  arg('--out') ||
    path.join(path.dirname(path.dirname(source)), 'backups', `whatsapp-${stamp}.db`)
);

fs.mkdirSync(path.dirname(output), { recursive: true });
const db = new Database(source, { readonly: true, fileMustExist: true });
try {
  await db.backup(output);
} finally {
  db.close();
}
const result = inspect(output);
if (!result.ok) {
  console.error('Backup integrity check failed for', output);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, backup: output, ...result }, null, 2));
