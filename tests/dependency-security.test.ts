import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Lockfile {
  packages: Record<string, { version?: string } | undefined>;
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as Lockfile;

function versionAt(pkg: string): string {
  const version = lock.packages[`node_modules/${pkg}`]?.version;
  assert.ok(version, `expected ${pkg} to be installed in package-lock.json`);
  return version;
}

function versionParts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  assert.ok(match, `invalid semver version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function atLeast(version: string, minimum: string): void {
  const actual = versionParts(version);
  const required = versionParts(minimum);
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] > required[i]) return;
    if (actual[i] < required[i]) {
      assert.fail(`${version} is older than the patched minimum ${minimum}`);
    }
  }
}

describe('dependency security baseline', () => {
  it('does not install the vulnerable optional link-preview-js/cheerio dependency chain', () => {
    assert.equal(packageJson.dependencies?.['link-preview-js'], undefined);
    for (const pkg of [
      'link-preview-js',
      'cheerio',
      'cheerio-select',
      'css-select',
      'css-what',
      'domutils',
      'htmlparser2',
      'parse5',
      'parse5-htmlparser2-tree-adapter',
    ]) {
      assert.equal(lock.packages[`node_modules/${pkg}`], undefined, `${pkg} should not be installed`);
    }
  });

  it('keeps Baileys and transitive dependencies at or above patched versions', () => {
    atLeast(versionAt('@whiskeysockets/baileys'), '7.3.1');
    atLeast(versionAt('cross-spawn'), '7.1.1');
    atLeast(versionAt('ws'), '8.23.0');
    atLeast(versionAt('hono'), '4.13.26');
  });

  it('keeps better-sqlite3 within the Baileys peer range and Node 20/22 support', () => {
    // Baileys 7.3.x accepts ^11.0.0 || ^12.11.1, and better-sqlite3 13+
    // requires Node >=22, which would break the supported Node 20 runtime.
    const declared = packageJson.dependencies?.['better-sqlite3'] ?? '';
    assert.match(declared, /^\^12\./);
    const version = versionAt('better-sqlite3');
    assert.equal(versionParts(version)[0], 12);
    atLeast(version, '12.11.1');
  });
});
