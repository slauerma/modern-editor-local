const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { randomUUID, randomInt, randomBytes } = require('node:crypto');
const { hash, read, write } = require('./live-data.cjs');
const { phaseEnvironment } = require('./pilot-env.cjs');
const { startParallelProvider } = require('./parallel-provider.cjs');

const checks = ['twoDistinctWindows','distinctPaperOwners','parallelReviews','stopCancelledOnlyA',
  'continuedSameAConversation','closeCancelledOnlyA','bDeliveredOnlyToB','paperSourcesUnchanged'];
function requireResult(value, reason) {
  if (!value) throw Object.assign(new Error(reason), { check: reason });
}
function createPapers(work) {
  const fixture = {};
  const hashes = {};
  for (const [key, name] of [['a','Amber'], ['b','Blue']]) {
    const count = randomInt(120, 850), probe = 'PROBE-' + key.toUpperCase() + '-' + randomBytes(16).toString('hex');
    const original = name + ' contains ' + count + ' batches in total.';
    const source = ['\\documentclass{article}', '\\begin{document}', 'The archive key is ' + probe + '.',
      'The ' + name + ' register lists ' + count + ' batches plus one final batch.', original, '\\end{document}', ''].join('\n');
    fixture[key] = { source, original, replacement: name + ' contains ' + (count + 1) + ' batches in total.',
      title: 'Count the final batch in ' + name };
    const dir = path.join(work, 'paper-' + key);
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'manuscript.tex'), source, { mode: 0o600, flag: 'wx' });
    hashes[key] = hash(source);
  }
  write(path.join(work, 'parallel-fixtures.json'), fixture);
  return hashes;
}
async function exerciseWindows(engine, work, url, report, result) {
  const env = phaseEnvironment(work, 'loopback', 'review', url);
  env.ME_PARALLEL_WORK = work;
  const child = spawn(engine, [__dirname], { cwd: work, env, stdio: 'ignore', detached: process.platform !== 'win32' });
  let timedOut = false;
  const receipt = path.join(work, 'parallel-ui.json');
  const progress = setInterval(() => {
    try {
      const current = read(receipt);
      if (current.step !== report.step && /^[a-z][a-z0-9-]{0,60}$/.test(current.step)) {
        report.step = current.step; write(result, report); console.log('Editor: ' + report.step);
      }
    } catch { /* The process has not written its next receipt yet. */ }
  }, 350);
  const watchdog = setTimeout(() => {
    timedOut = true;
    if (!child.pid) return;
    if (process.platform === 'win32') {
      execFile(path.join(env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 10000 }, error => { if (error && child.exitCode === null) child.kill(); });
    } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Child already exited. */ } }
  }, 240000);
  let code;
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
  finally { clearInterval(progress); clearTimeout(watchdog); }
  report.exitCode = code; report.timedOut = timedOut;
  requireResult(!timedOut, 'editor-watchdog');
  requireResult(fs.existsSync(receipt), 'missing-editor-receipt');
  const ui = read(receipt);
  requireResult(ui.phase === 'parallel' && ui.pid === child.pid && ui.platform === process.platform &&
    ui.architecture === process.arch, 'editor-process-mismatch');
  report.step = ui.step; report.ui = { pid: child.pid, checks: {}, normalQuit: ui.quitObserved === true && code === 0 };
  for (const key of checks) report.ui.checks[key] = ui.checks?.[key] === true;
  if (ui.failure && /^[a-z][a-z0-9-]{0,80}$/.test(ui.failure)) requireResult(false, ui.failure);
  requireResult(code === 0 && ui.complete === true && ui.quitObserved === true && ui.cliVersion === report.cliVersion &&
    ui.completedRequests === 2 && ui.stoppedRequests === 2 && Object.values(report.ui.checks).every(Boolean),
    'incomplete-editor-checks');
}
async function main(engine, work) {
  requireResult(typeof engine === 'string' && path.isAbsolute(engine) && typeof work === 'string' && path.isAbsolute(work) &&
    ['win32', 'darwin'].includes(process.platform), 'unsupported-launch-arguments');
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  requireResult(fs.readdirSync(work).length === 0, 'use-empty-work-directory');
  const result = path.join(work, 'result.json'), buildBytes = fs.readFileSync(path.join(__dirname, 'build.json'));
  const build = JSON.parse(buildBytes);
  const report = { schemaVersion: 1, test: 'Multi-paper Review Stop, Continue, and Close',
    mode: 'loopback', os: process.platform, osRelease: os.release(), arch: process.arch, runId: randomUUID(),
    started: new Date().toISOString(), sourceCommit: build.sourceCommit, buildSha256: hash(buildBytes), electron: build.electron,
    cliVersion: build.codex, status: 'INCOMPLETE', step: 'setup' };
  write(result, report);
  let provider;
  try {
    requireResult(['codex-text', 'windows-pilot'].includes(build.kitKind) && read(path.join(__dirname, 'package.json')).main === 'parallel-main.cjs',
      'unexpected-application-package');
    const expected = createPapers(work);
    report.sourceSha256 = expected;
    await require('./dist/pilot-backend.cjs').prepareRuntimeStorage({ directory: path.join(work, 'runtime'), isolated: true });
    provider = await startParallelProvider(work, expected);
    await exerciseWindows(engine, work, provider.url, report, result);
    report.provider = provider.verify();
    for (const [key, digest] of Object.entries(expected)) {
      requireResult(hash(fs.readFileSync(path.join(work, 'paper-' + key, 'manuscript.tex'))) === digest, 'source-modified-after-close');
    }
    report.status = 'PARALLEL_PASS'; report.step = 'complete';
  } catch (error) {
    report.status = 'FAIL'; report.failure = error.check || 'parallel-controller-' + report.step;
  } finally {
    if (provider) {
      report.provider = provider.evidence();
      if (report.provider.failure) { report.status = 'FAIL'; report.failure = report.provider.failure; }
      await provider.close();
    }
    report.finished = new Date().toISOString(); write(result, report); console.log(report.status);
  }
  return report.status === 'PARALLEL_PASS';
}
module.exports = { run: main };
if (require.main === module) main(...process.argv.slice(2)).then(ok => { process.exitCode = ok ? 0 : 1; }, () => {
  console.error('Start the parallel test in a fresh, empty, local folder with the matching editor package.'); process.exitCode = 2;
});
