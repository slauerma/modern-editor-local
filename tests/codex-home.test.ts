import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { codexHome, codexEnvironment, codexStorageArgs, loginRuntime, prepareCodexHome, checkedLoginUrl } from '../src/main/codex-home.ts';

test('ME home ignores the launching app store, trace destination and injected credentials', () => {
  const inherited = { PATH: '/bin', CODEX_HOME: '/another-app', CODEX_SQLITE_HOME: '/another-db', CODEX_SESSION_ID: 'parent', CODEX_ROLLOUT_TRACE_ROOT: '/trace', OPENAI_API_KEY: 'synthetic', CODEX_ACCESS_TOKEN: 'synthetic', HTTPS_PROXY: 'http://localhost:1234' };
  const home = codexHome('/me-runtime'), env = codexEnvironment(home, inherited);
  assert.equal(env.CODEX_HOME, home); assert.equal(env.CODEX_SQLITE_HOME, home);
  for (const key of ['CODEX_SESSION_ID', 'CODEX_ROLLOUT_TRACE_ROOT', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN']) assert.equal(env[key], undefined);
  assert.equal(inherited.CODEX_HOME, '/another-app'); assert.equal(inherited.OPENAI_API_KEY, 'synthetic');
  assert.equal(env.HTTPS_PROXY, inherited.HTTPS_PROXY);
  assert.deepEqual(codexStorageArgs(home), ['-c', `sqlite_home=${JSON.stringify(home)}`]);
});

test('login helper and Electron resolve the same normal runtime on each platform', () => {
  assert.equal(loginRuntime({}, 'darwin', '/user'), '/user/Library/Application Support/Modern Codex Editor/editor-data');
  assert.equal(loginRuntime({ APPDATA: '/roaming' }, 'win32', '/user'), '/roaming/Modern Codex Editor/editor-data');
  assert.equal(loginRuntime({ XDG_CONFIG_HOME: '/config' }, 'linux', '/user'), '/config/Modern Codex Editor/editor-data');
  assert.equal(loginRuntime({ MODERN_EDITOR_RUNTIME_DIR: '/test-runtime', CODEX_HOME: '/ignore' }, 'darwin', '/user'), '/test-runtime');
});

test('ME home refuses a symlink and does not alter the target', async t => {
  const root = path.resolve('.test-runs', 'codex-home-' + randomUUID());
  await fs.mkdir(root, { recursive: true }); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const other = path.join(root, 'other'); await fs.mkdir(other);
  await fs.writeFile(path.join(other, 'history'), 'preserved');
  const linked = path.join(root, 'linked'); await fs.symlink(other, linked);
  await assert.rejects(prepareCodexHome(linked), /regular directory/);
  assert.equal(await fs.readFile(path.join(other, 'history'), 'utf8'), 'preserved');
  const own = path.join(root, 'own'); await prepareCodexHome(own); await prepareCodexHome(own);
  assert.deepEqual(await fs.readdir(own), []);
});

test('only official HTTPS login destinations can open outside ME', () => {
  for (const value of ['file:///private', 'http://auth.openai.com', 'https://auth.openai.com.evil.test', 'https://user@chatgpt.com', 'https://chatgpt.com:1234', 'javascript:alert(1)']) assert.throws(() => checkedLoginUrl(value));
  assert.equal(checkedLoginUrl('https://auth.openai.com/authorize'), 'https://auth.openai.com/authorize');
  assert.equal(checkedLoginUrl('https://chatgpt.com/auth/login'), 'https://chatgpt.com/auth/login');
});
