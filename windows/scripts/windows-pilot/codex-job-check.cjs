const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const samples = ['', 'two words', '既約 α β', 'a"b', 'trail\\', 'slash followed by\\"quote'];
const input = 'pilot stdio α\n';
const acknowledgedStop = 0x4d450002;
const deadlineMs = 5000;
const since = start => Math.ceil(performance.now() - start);
function elapsed(start, stage) {
  const ms = since(start);
  assert.ok(ms <= deadlineMs, stage + ' exceeded the five-second cleanup deadline');
  return ms;
}
const environment = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1' });
const file = (dir, name) => path.join(dir, name + '.json');
function put(dir, name, data) {
  const nameOnDisk = file(dir, name);
  fs.writeFileSync(nameOnDisk + '.tmp', JSON.stringify(data), { flag: 'wx' });
  fs.renameSync(nameOnDisk + '.tmp', nameOnDisk);
}
function get(dir, name) {
  try { return JSON.parse(fs.readFileSync(file(dir, name), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return undefined; }
}
function alive(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'invalid fixture process id');
  try { process.kill(pid, 0); return true; }
  catch (e) { if (e.code === 'ESRCH') return false; throw e; }
}
async function until(description, inspect, ms = 5000) {
  const deadline = Date.now() + ms;
  do {
    const observed = inspect();
    if (observed) return observed;
    await delay(30);
  } while (Date.now() < deadline);
  throw new Error(description + ' timed out');
}
function watch(child) {
  const state = { stdout: '', stderr: '', closed: false, code: null, signal: null, failed: false };
  child.stdout?.setEncoding('utf8').on('data', part => { state.stdout = (state.stdout + part).slice(-3000); });
  child.stderr?.setEncoding('utf8').on('data', part => { state.stderr = (state.stderr + part).slice(-3000); });
  child.stdin?.on('error', () => {});
  child.once('error', () => { state.failed = true; });
  child.once('close', (code, signal) => { state.code = code; state.signal = signal; state.closed = true; });
  return state;
}
function startTree(api, engine, dir) {
  const child = api.startCodexProcess(engine, [__filename, 'root', dir, ...samples], dir, environment());
  return { child, state: watch(child), dir };
}
async function ready(tree) {
  return until('synthetic root and pipe-holding descendant startup', () => {
    const { state, dir } = tree;
    if (state.failed || state.closed) {
      const stage = state.stderr.match(/Modern Editor Windows process owner: [a-z ]+ \(\d+\)/)?.[0];
      throw new Error(stage || 'synthetic process failed before startup');
    }
    const root = get(dir, 'root'), leaf = get(dir, 'leaf');
    if (!root || !leaf) return false;
    assert.deepEqual(root.args, samples, 'native argument round-trip');
    assert.ok(root.pid !== leaf.pid && alive(root.pid) && alive(leaf.pid));
    return [root.pid, leaf.pid];
  }, 8000);
}
async function gone(pids) {
  await until('all owned fixture processes exited', () => pids.every(pid => !alive(pid)));
}
function runFixture([mode, dir, ...args]) {
  // All fixture processes have finite lifetimes, including when an assertion fails.
  setTimeout(() => process.exit(98), 24000);
  if (mode === 'leaf') {
    put(dir, 'leaf', { pid: process.pid });
    return;
  }
  if (mode === 'owner') {
    const [bundle, engine] = args;
    const tree = startTree(require(bundle), engine, dir);
    put(dir, 'owner', { supervisor: tree.child.pid });
    return;
  }
  if (mode !== 'root') throw new Error('Unknown process fixture mode');
  // The leaf inherits output handles. A plain root kill would leave the reader open.
  spawn(process.execPath, [__filename, 'leaf', dir], { stdio: 'inherit', windowsHide: true, env: environment() })
    .once('error', () => process.exit(96));
  put(dir, 'root', { pid: process.pid, args });
  process.stdin.setEncoding('utf8');
  let bytes = '';
  process.stdin.on('data', part => {
    bytes += part;
    if (bytes === input) { process.stdout.write('stdout ' + input); process.stderr.write('stderr ' + input); }
  });
  // Ignore EOF so an explicit Stop must terminate the tree after the grace period.
  setInterval(() => { if (get(dir, 'release')) process.exit(37); }, 30);
}

async function runJobChecks({ engine, helper, work }) {
  if (process.platform !== 'win32') throw new Error('Windows Job Object checks require Windows');
  assert.ok([engine, helper, work].every(name => path.isAbsolute(name)), 'Test paths must be absolute');
  assert.equal(path.basename(helper), process.arch + '.exe', 'helper must match the running package');
  const bundle = path.join(path.dirname(path.dirname(helper)), 'pilot-job-api.cjs');
  assert.equal(fs.realpathSync(helper), fs.realpathSync(path.join(path.dirname(bundle), 'windows-codex-job', process.arch + '.exe')));
  const api = require(bundle);
  const base = fs.mkdtempSync(path.join(work, 'owned-process-'));
  const group = name => { const dir = path.join(base, name); fs.mkdirSync(dir); return dir; };
  const cases = [], evidence = {};
  let passed = false, stage = 'fixture-startup';
  const open = new Set();
  function launch(name) {
    const tree = startTree(api, engine, group(name));
    open.add(tree);
    return tree;
  }
  let owner, ownerState;
  try {
    const a = launch('operation A'), b = launch('unrelated operation B');
    const [aPids, bPids] = await Promise.all([ready(a), ready(b)]);
    stage = 'argument-and-pipe-forwarding';
    a.child.stdin.write(input);
    await until('forwarded standard streams', () => a.state.stdout.includes('stdout ' + input) && a.state.stderr.includes('stderr ' + input));
    cases.push('Unicode and quoted arguments, stdin, stdout and stderr reached the correct process');

    stage = 'active-stop';
    assert.ok(!a.state.closed && aPids.every(alive) && alive(a.child.pid), 'operation A ended before Stop');
    let started = performance.now();
    await api.stopCodexProcess(a.child);
    assert.ok(a.state.closed && !a.state.failed && !a.state.signal && a.state.code === acknowledgedStop, 'Stop returned before confirmed shutdown');
    await gone([a.child.pid, ...aPids]);
    evidence.activeStop = { elapsedMs: elapsed(started, 'active Stop'), exitStatus: a.state.code, supervisorAndPipesClosed: true,
      nativeJobEmpty: true, observedDescendantsExited: aPids.length };
    open.delete(a);
    stage = 'unrelated-operation-survival';
    assert.ok(bPids.every(alive) && alive(b.child.pid), 'unrelated operation was stopped');
    b.child.stdin.write(input);
    await until('unrelated operation responded after Stop', () => b.state.stdout.includes('stdout ' + input));
    cases.push('Stop closed the operation and its descendant while an unrelated operation stayed responsive');

    stage = 'root-exit-with-open-pipes';
    assert.ok(!b.state.closed && bPids.every(alive) && alive(b.child.pid), 'operation B ended before its release');
    started = performance.now();
    put(b.dir, 'release', true);
    await until('pipes closed after root exit', () => b.state.closed);
    assert.ok(!b.state.failed && b.state.code === 37 && !b.state.signal, 'root exit status was lost');
    await gone([b.child.pid, ...bPids]);
    evidence.rootExit = { elapsedMs: elapsed(started, 'root-exit cleanup'), exitStatus: b.state.code, supervisorAndPipesClosed: true,
      nativeJobEmpty: true, observedDescendantsExited: bPids.length, siblingRespondedAfterStop: true };
    open.delete(b);
    cases.push('Root exit propagated its status and terminated a descendant retaining its pipes');

    stage = 'startup-stop';
    const early = launch('early stop');
    started = performance.now();
    await api.stopCodexProcess(early.child);
    assert.ok(early.state.closed && !early.state.failed && early.state.code === acknowledgedStop && !early.state.signal);
    const earlyPids = [get(early.dir, 'root')?.pid, get(early.dir, 'leaf')?.pid].filter(Boolean);
    await gone([early.child.pid, ...earlyPids]);
    evidence.startupStop = { elapsedMs: elapsed(started, 'startup Stop'), exitStatus: early.state.code,
      nativeJobEmpty: true, supervisorAndPipesClosed: true, observedDescendantsExited: earlyPids.length };
    open.delete(early);
    cases.push('Stop requested immediately after launch finished with the owned job empty');

    stage = 'abrupt-owner-exit';
    const dir = group('abrupt owner exit');
    owner = spawn(engine, [__filename, 'owner', dir, bundle, engine], { env: environment(), windowsHide: true });
    ownerState = watch(owner);
    const abandoned = await ready({ state: ownerState, dir });
    const id = get(dir, 'owner')?.supervisor;
    assert.ok(alive(id), 'independent supervisor did not start');
    assert.ok(abandoned.every(alive), 'surrogate tree exited before owner termination');
    started = performance.now();
    assert.ok(owner.kill('SIGKILL'), 'could not terminate the disposable editor surrogate');
    await until('editor surrogate exit', () => ownerState.closed);
    await gone([owner.pid, id, ...abandoned]);
    cases.push('Abrupt editor-owner exit removed the supervisor, Codex surrogate and pipe-holding descendant');
    evidence.abruptOwnerExit = { elapsedMs: elapsed(started, 'abrupt owner cleanup'), recordedProcessesExited: 4 };
    stage = 'held-managed-cli-turns';
    evidence.managedCli = await require('./held-codex.cjs').runHeldCodex({ engine, bundle, app: path.dirname(path.dirname(bundle)),
      work: group('managed CLI turns') });
    cases.push('Pinned CLI cancellation settled one held turn while a concurrent held turn then completed');
    passed = true;
    return { passed, deadlineMs, checks: cases, evidence };
  } catch (error) {
    const detail = /^(?:Modern Editor Windows process owner: [a-z ]+ \(\d{1,10}\)|held CLI stage [a-z0-9-]+ failed|held CLI watchdog terminated the test)$/.test(error.message)
      ? error.message : undefined;
    return { passed: false, failedStage: stage, detail, deadlineMs, checks: cases, evidence };
  } finally {
    if (owner && !ownerState.closed) owner.kill('SIGKILL');
    await Promise.allSettled([...open].filter(tree => !tree.state.closed).map(tree => api.stopCodexProcess(tree.child)));
    // Retain failed fixtures inside disposable work for local diagnosis.
    if (passed) fs.rmSync(base, { recursive: true, force: true });
  }
}
module.exports = { runJobChecks };
if (require.main === module) runFixture(process.argv.slice(2));
