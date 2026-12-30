import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
const ci = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');

describe('Docker deployment configuration', () => {
  it('persists /data in the Docker-managed named volume, not a host bind mount', () => {
    assert.match(compose, /^\s*-\s*relaydesk_data:\/data\s*$/m);
    assert.doesNotMatch(compose, /-\s*\.\/data:\/data/);
    assert.match(compose, /^volumes:\s*$/m);
    assert.match(compose, /^\s{2}relaydesk_data:\s*$/m);
    assert.match(compose, /^\s{4}name:\s*relaydesk_data\s*$/m);
  });

  it('runs as the non-root node user with persistent storage and health checks', () => {
    assert.match(dockerfile, /^ENV STORAGE_DIR=\/data$/m);
    assert.match(dockerfile, /^USER node$/m);
    assert.match(dockerfile, /^VOLUME \["\/data"\]$/m);
    assert.match(dockerfile, /^HEALTHCHECK /m);
    assert.match(compose, /^\s{4}healthcheck:\s*$/m);
    assert.match(compose, /\/ready/);
  });

  it('CI smoke workflow checks readiness, runs the MCP probe, and verifies SQLite persistence across restart', () => {
    assert.match(ci, /curl -fsS http:\/\/127\.0\.0\.1:8080\/ready/);
    assert.match(ci, /scripts\/smoke\.mjs --base-url/);
    assert.match(ci, /docker compose restart relaydesk/);
    assert.match(ci, /CI Persistence Probe/);
    assert.match(ci, /docker compose down -v/);
  });
});
