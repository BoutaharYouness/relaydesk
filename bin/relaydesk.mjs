#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const binDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(binDir, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const [command = 'help', ...rest] = process.argv.slice(2);

function runNodeScript(relPath, args = []) {
  const scriptPath = path.join(rootDir, relPath);
  if (!fs.existsSync(scriptPath)) {
    console.error(`Error: ${relPath} not found. Run "npm run build" first.`);
    process.exit(1);
  }
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  });
  process.exit(result.status ?? 1);
}

function printHelp() {
  console.log(`RelayDesk v${pkg.version} — Self-hosted WhatsApp MCP gateway & CRM

Usage:
  relaydesk <command> [options]

Commands:
  start              Start the RelayDesk server (requires built dist/)
  demo               Start read-only showcase mode with seeded sample data
  install [opts]     Run the guided installer (Docker Compose or Node.js)
  health [opts]      Run the end-to-end smoke/health probe against a server
  backup [opts]      Create an online integrity-checked SQLite backup
  restore <file>     Restore a backup (requires --confirm)
  version            Print the RelayDesk version
  help               Show this help message

Docs: README.md, ARCHITECTURE.md, docs/INSTALL.md`);
}

switch (command) {
  case 'start':
  case 'serve':
    runNodeScript('dist/index.js', rest);
    break;
  case 'demo':
    runNodeScript('scripts/demo.mjs', rest);
    break;
  case 'install':
    runNodeScript('scripts/install.mjs', rest);
    break;
  case 'health':
  case 'smoke':
    runNodeScript('scripts/smoke.mjs', rest);
    break;
  case 'backup':
    runNodeScript('scripts/backup-db.mjs', rest);
    break;
  case 'restore':
    runNodeScript('scripts/restore-db.mjs', rest);
    break;
  case 'version':
  case '--version':
  case '-v':
    console.log(pkg.version);
    break;
  case 'help':
  case '--help':
  case '-h':
    printHelp();
    break;
  default:
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
}
