// The launcher extracts the signed vendor runtime and this private pilot into
// a fresh guest-local folder. Each case gets a separate worker and paper.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const build = require('./build.json');
const windows = process.platform === 'win32';
const modules = ['./manuscript-cases.cjs', './conflict-cases.cjs', './recovery-cases.cjs'].map(name => require(name));
const cases = Object.assign({}, ...modules.map(m => m.cases));
const windowsOnly = new Set(modules.flatMap(m => m.windowsOnly || []));
const onShare = ['new-manuscript', 'existing-crlf-bom', 'mixed-line-endings', 'review-only-save',
  'legacy-paper-history', 'external-replacement-before-save', 'interrupt-before', 'interrupt-after'];
const write = (target, value) => fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const read = target => JSON.parse(fs.readFileSync(target, 'utf8'));

async function runChild(exe, args, env) {
  const child = spawn(exe, args, { cwd: __dirname, env, detached: !windows, stdio: 'inherit', windowsHide: env.ELECTRON_RUN_AS_NODE === '1' });
  let timedOut = false;
  const limit = setTimeout(() => {
    timedOut = true;
    if (!child.pid) return;
    if (windows) {
      const taskkill = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
      void execute(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 10000 })
        .catch(() => child.kill('SIGKILL'));
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
    }
  }, 180000);
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    return { code, timedOut, pid: child.pid };
  } finally { clearTimeout(limit); }
}

async function runCase(id, paper, local, engine) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', ME_PILOT_LOCAL_CASE: local };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_NO_SANDBOX;
  let args, receipt;
  if (id === 'desktop-save-reopen') {
    args = [path.join(__dirname, 'ui-run.cjs'), engine, local];
    receipt = path.join(local, 'result.json');
  } else if (id === 'desktop-recover-copy') {
    delete env.ELECTRON_RUN_AS_NODE;
    env.ME_PILOT_RUN = local;
    env.ME_PILOT_PHASE = 'inspect';
    env.MODERN_EDITOR_RUNTIME_DIR = path.join(local, 'paper data');
    args = [__dirname];
    receipt = path.join(local, 'inspect.json');
  } else {
    receipt = path.join(local, 'case.json');
    args = [__filename, '--case', id, paper, receipt];
  }
  const child = await runChild(engine, args, env);
  if (child.timedOut) throw new Error('Test process timed out');
  if (!fs.existsSync(receipt)) throw new Error('Worker exited without a receipt (exit ' + child.code + ')');
  const result = read(receipt);
  if (child.code !== 0 || !(result.status === 'PASS' || (id === 'desktop-recover-copy' && result.complete && result.pid === child.pid)))
    throw new Error(result.error || 'Case failed or did not quit normally');
  return result;
}

async function main() {
  if (process.argv[2] === '--case') {
    const [, , , id, work, receipt] = process.argv;
    assert(Object.hasOwn(cases, id) && path.isAbsolute(work) && path.isAbsolute(receipt));
    try { write(receipt, { status: 'PASS', evidence: await cases[id](work) }); }
    catch (error) { write(receipt, { status: 'FAIL', error: String(error.message || error) }); process.exitCode = 1; }
    return;
  }
  const [engine, work] = process.argv.slice(2);
  assert(path.isAbsolute(engine) && path.isAbsolute(work));
  fs.mkdirSync(work, { recursive: true });
  const localRoot = path.join(work, 'cases');
  fs.mkdirSync(localRoot);
  const shared = process.env.ME_PILOT_MODE === 'shared';
  const report = { test: 'Modern Editor manuscript save and recovery', milestone: 2, build, platform: process.platform,
    architecture: process.arch, osVersion: os.release(), storage: shared ? 'Windows network share' :
      windows ? 'guest-local NTFS' : 'Mac rehearsal', started: new Date().toISOString(), status: 'FAIL', cases: [] };
  let sharedRoot;
  const redact = value => {
    let message = String(value);
    for (const [dir, label] of [[sharedRoot, '<share test>'], [work, '<test>'], [os.homedir(), '<user>']])
      if (dir) message = message.replaceAll(dir, label);
    return message.slice(0, 1800);
  };
  try {
    assert.equal(build.milestone, 2);
    assert.equal(process.versions.electron, build.electron);
    if (windows) {
      assert.equal(build.target, process.arch);
      assert.equal(process.env.ME_LOCAL_FILESYSTEM, 'NTFS');
      assert.equal(createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'dist', 'windows-storage', build.target + '.exe'))).digest('hex'), build.storageHelperSha256);
    }
    if (shared) {
      assert(windows && process.env.ME_PILOT_SHARE, 'Start the shared-folder test from a Windows network share.');
      sharedRoot = fs.mkdtempSync(path.join(process.env.ME_PILOT_SHARE, 'dropignore-manuscript-test-'));
    }
    const ids = shared ? onShare : ['desktop-save-reopen', 'desktop-recover-copy', ...Object.keys(cases)];
    for (const id of ids) {
      assert(id.startsWith('desktop-') || Object.hasOwn(cases, id), 'Unknown test ' + id);
      if (!windows && windowsOnly.has(id)) { report.cases.push({ id, status: 'WINDOWS REQUIRED' }); continue; }
      const start = Date.now();
      const local = path.join(localRoot, id);
      fs.mkdirSync(local);
      const paper = path.join(sharedRoot || local, sharedRoot ? id : 'paper');
      fs.mkdirSync(paper);
      console.log('Running ' + id + ' ...');
      try {
        const evidence = await runCase(id, fs.realpathSync.native(paper), local, engine);
        report.cases.push({ id, status: 'PASS', elapsedMs: Date.now() - start, evidence });
      } catch (error) {
        report.cases.push({ id, status: 'FAIL', elapsedMs: Date.now() - start, error: redact(error.message) });
        console.error('FAIL - ' + id + ' - ' + redact(error.message));
      }
    }
    if (!report.cases.some(c => c.status === 'FAIL')) report.status = windows ? 'PASS' : 'REHEARSED';
  } catch (error) { report.error = redact(error.message); }
  report.finished = new Date().toISOString();
  write(path.join(work, 'result.json'), report);
  if (report.status === 'FAIL') process.exitCode = 1;
  else if (sharedRoot) {
    try { fs.rmSync(sharedRoot, { recursive: true }); } catch { console.log('Disposable papers retained in ' + sharedRoot); }
  }
  console.log(report.status + ' - ' + report.storage + ' - ' + report.cases.filter(c => c.status === 'PASS').length + ' passed.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
