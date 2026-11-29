import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { prepareRuntimeStorage } from '../src/main/runtime-storage.ts';
const env = createRequire(import.meta.url)('../scripts/windows-pilot/pilot-env.cjs');

test('the normal launcher allows production storage to initialize a new personal profile and reopen a used one', async t => {
  await fs.mkdir('.test-runs', { recursive: true });
  const profile = await fs.mkdtemp(path.resolve('.test-runs', 'personal-launch-'));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  const first = env.personalEnvironment(profile);
  assert.equal(first.ME_LIVE_PHASE, undefined);
  assert.equal(first.CODEX_HOME, path.join(profile, 'runtime', 'codex-home'));
  await assert.rejects(fs.lstat(first.MODERN_EDITOR_RUNTIME_DIR), { code: 'ENOENT' });
  await prepareRuntimeStorage({ directory: first.MODERN_EDITOR_RUNTIME_DIR, isolated: true });
  await fs.mkdir(first.CODEX_HOME, { recursive: true });
  const retained = path.join(first.CODEX_HOME, 'config.toml');
  await fs.writeFile(retained, '# retained personal settings\n');
  const reopened = env.personalEnvironment(profile);
  await prepareRuntimeStorage({ directory: reopened.MODERN_EDITOR_RUNTIME_DIR, isolated: true });
  assert.equal(await fs.readFile(retained, 'utf8'), '# retained personal settings\n');
});

const poisoned = { sysTEMroot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files',
  oPeNaI_Base_Url: 'https://unused.invalid', http_prOxy: 'https://unused.invalid', CodEx_ApI_KeY: 'sentinel',
  SSL_CERT_FILE: 'sentinel', NODE_EXTRA_CA_CERTS: 'sentinel', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: 'sentinel',
  PATH: 'sentinel', Home: 'sentinel', LOCALAPPDATA: 'sentinel', CODEX_HOME: 'sentinel', ME_LIVE_LOOPBACK_URL: 'sentinel' };

test('the Windows launcher derives writable homes inside the run and only inherits named OS values', () => {
  const work = 'D:\\Modern Editor\\pilot', actual = env.minimalEnvironment(work, 'win32', poisoned);
  for (const name of Object.keys(actual)) assert(!/sentinel|unused\.invalid/.test(actual[name]));
  assert.deepEqual([actual.SystemRoot, actual.ProgramFiles, actual.ComSpec],
    ['C:\\Windows', 'C:\\Program Files', 'C:\\Windows\\System32\\cmd.exe']);
  for (const name of ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP']) assert(actual[name].startsWith(work + '\\'));
  assert.equal(actual.HOMEDRIVE + actual.HOMEPATH, actual.USERPROFILE);
  assert.throws(() => env.minimalEnvironment(work, 'win32', { ...poisoned, SYSTEMROOT: 'Y:\\Windows' }), /Ambiguous/);
});
test('the Mac rehearsal strips the launching account’s Codex, TLS, proxy and shell settings', () => {
  const actual = env.minimalEnvironment('/isolated/fixture', 'darwin', poisoned);
  assert.equal(actual.HOME, '/isolated/fixture/profile');
  assert.equal(actual.XDG_CONFIG_HOME, '/isolated/fixture/profile/config');
  assert.deepEqual(Object.keys(actual).sort(), ['HOME','LANG','PATH','TEMP','TMP','TMPDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'].sort());
});
test('a previous loopback config cannot survive in a hosted Codex profile', async t => {
  await fs.mkdir('.test-runs', {recursive: true});
  const work = await fs.mkdtemp(path.resolve('.test-runs', 'pilot-env-'));
  t.after(() => fs.rm(work, {recursive: true, force: true}));
  env.checkHostedConfig(work);
  await fs.writeFile(path.join(work, 'config.toml'), 'model_provider = "modern_editor_loopback"');
  assert.throws(() => env.checkHostedConfig(work), /provider override/);
  await fs.writeFile(path.join(work, 'config.toml'), 'model = "gpt-6.2-sol"');
  env.checkHostedConfig(work);
  const live = env.phaseEnvironment(work, 'loopback', 'review', 'http://127.0.0.1:5555/v1');
  assert.equal(live.CODEX_HOME, path.join(work, 'runtime', 'codex-home'));
  assert.equal(live.CODEX_SQLITE_HOME, live.CODEX_HOME);
  assert.equal(live.NO_PROXY, '127.0.0.1,localhost');
  assert.throws(() => env.phaseEnvironment(work, 'loopback', 'chat', 'https://unused.invalid/'), /Invalid/);
});
