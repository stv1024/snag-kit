import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiBase, configuredApi, dataDir, normalizeApi, token } from '../lib/node.mjs';
import { snag } from '../vite/index.js';

const home = mkdtempSync(join(tmpdir(), 'snag-'));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = home;
assert.equal(homedir(), home);
delete process.env.SNAG_API;
delete process.env.SNAG_TOKEN;
const build = () => snag().config({}, { command: 'build' }).define;

test('no implicit trusted API and no token in the browser bundle', () => {
  mkdirSync(join(home, '.snag'));
  writeFileSync(join(home, '.snag/token'), 'file-secret');
  assert.equal(configuredApi(), null);
  assert.throws(() => apiBase(), /SNAG_API/);
  assert.equal(token(), null);
  assert.deepEqual(build(), { __SNAG_PUBLIC_API__: '"/snag/api/v1"' });

  writeFileSync(join(home, '.snag/api'), 'https://one.example/snag/api/v1/\n');
  assert.equal(apiBase(), 'https://one.example/snag/api/v1');
  assert.equal(token(), 'file-secret');
  const queue = dataDir('queues');

  process.env.SNAG_API = 'http://127.0.0.1:8787/snag/api/v1';
  assert.equal(token(), null);
  assert.notEqual(dataDir('queues'), queue);
  process.env.SNAG_TOKEN = 'env-secret';
  assert.equal(token(), 'env-secret');
  assert.deepEqual(build(), { __SNAG_PUBLIC_API__: JSON.stringify(process.env.SNAG_API) });
});

test('reject insecure or credential-bearing deployment URLs', () => {
  for (const url of ['http://remote.example', 'https://user:pass@localhost', 'https://example.com/?key=x',
    'https://example.com/#secret', 'file:///tmp', '/relative']) assert.throws(() => normalizeApi(url));
});
