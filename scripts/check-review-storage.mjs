// Opt-in pinned-CLI storage/auth check. No account sign-in or model turn.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CodexClient } from '../src/main/codex-client.ts';
import { managedCodexVersion, verifyManagedCodex } from '../src/main/managed-codex.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = await fs.mkdtemp(path.join(repo, '.test-runs/review-storage-'));
const evidence = process.env.ME_TEST_EVIDENCE || path.join(root, 'evidence');
await fs.mkdir(evidence, { recursive: true });
const binary = await verifyManagedCodex(repo), clients = [], pids = [];
const foreign = path.join(root, 'other-app'), redirected = path.join(root, 'wrong-sqlite');
await fs.mkdir(foreign); await fs.mkdir(redirected);
await fs.writeFile(path.join(foreign, 'config.toml'), '# Synthetic other-app configuration; must stay untouched.\n');
const inherited = { CODEX_HOME: process.env.CODEX_HOME, CODEX_SQLITE_HOME: process.env.CODEX_SQLITE_HOME };
Object.assign(process.env, { CODEX_HOME: foreign, CODEX_SQLITE_HOME: redirected });
const config = `sqlite_home = ${JSON.stringify(redirected)}\nmodel = "gpt-6.1-sol"\nmodel_provider = "synthetic_storage"\n[model_providers.synthetic_storage]\nname = "Synthetic storage check"\nbase_url = "http://127.0.0.1:1/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`;
const result = { passed: false, modelTurnStarted: false, accountSignedIn: false, checks: [], processes: [] };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function poll(check, label) { for (let n = 0; n < 100; n++) { if (await check()) return; await pause(50); } throw Error('Timed out: ' + label); }
async function client(name, home, localProvider = true) {
  await fs.mkdir(home, { recursive: true });
  if (localProvider) await fs.writeFile(path.join(home, 'config.toml'), config);
  const c = new CodexClient(path.join(root, name), binary, managedCodexVersion, repo, home);
  clients.push(c); return c;
}
function own(c) { const pid = c.child?.pid; assert(pid); pids.push(pid); console.log('Owned Codex PID', pid); return pid; }
const conversation = threadId => ({ threadId, mode: threadId ? 'continue' : 'fresh', onThread: async () => {}, onUsage: () => {} });
try {
  const home = path.join(root, 'me-store'), a = await client('review', home);
  await a.connect(); const aPid = own(a);
  const effective = await a.request('config/read', { cwd: a.directory, includeLayers: false });
  assert.equal(effective.config.sqlite_home, home);
  const started = await a.startReviewThread(false, undefined, undefined, 'gpt-6.1-sol', conversation(null));
  assert.equal(started.started.thread.ephemeral, false);
  assert(started.started.thread.path.startsWith(home + path.sep));
  result.checks.push('Persistent review rollout destination and effective sqlite_home use ME storage despite conflicting inherited environment and local config.');

  const separate = await client('other-review', path.join(root, 'second-me-store'));
  await separate.connect(); own(separate);
  assert.equal((await separate.request('config/read', { cwd: separate.directory, includeLayers: false })).config.sqlite_home, separate.home);
  await separate.stop();
  result.checks.push('A second client with a separate home uses its own effective SQLite location.');

  const login = await client('sign-in', path.join(root, 'sign-in-store'), false);
  let opened = false, loginOutcome;
  const pending = login.signIn(async () => { opened = true; }).then(() => 'completed', error => String(error)).then(value => { loginOutcome = value; return value; });
  await poll(() => opened || loginOutcome !== undefined, 'official sign-in link');
  assert(opened, loginOutcome); const loginPid = own(login);
  await login.cancel(); assert.match(await pending, /cancelled/);
  assert(!alive(loginPid)); assert(alive(aPid));
  assert.deepEqual((await fs.readdir(login.home)).filter(name => name === 'auth.json'), []);
  result.checks.push('Real CLI sign-in produces a validated official link; cancellation reaps only that owned child, leaves the independent review alive and stores no sign-in.');

  await a.stop(); assert(!alive(aPid));
  assert((await fs.readdir(home)).some(name => /^state_.*\.sqlite$/.test(name)));
  assert.deepEqual(await fs.readdir(redirected), []);
  assert.deepEqual(await fs.readdir(foreign), ['config.toml']);
  assert.equal(await fs.readFile(path.join(foreign, 'config.toml'), 'utf8'), '# Synthetic other-app configuration; must stay untouched.\n');
  result.checks.push('Actual SQLite files stay in ME storage and the synthetic other-app store remains byte-for-byte unchanged. Persistent continuation is covered by check-reference-protocol.mjs with a local synthetic provider.');
  result.passed = true;
} catch (error) { result.failure = String(error.stack ?? error); process.exitCode = 1; }
finally {
  await Promise.all(clients.map(c => c.stop()));
  for (const [key, value] of Object.entries(inherited)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  result.processes = pids.map(pid => ({ pid, exited: !alive(pid) }));
  if (result.processes.some(p => !p.exited)) { result.passed = false; process.exitCode = 1; }
  await fs.writeFile(path.join(evidence, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  if (result.passed && !evidence.startsWith(root + path.sep)) await fs.rm(root, { recursive: true, force: true });
}
