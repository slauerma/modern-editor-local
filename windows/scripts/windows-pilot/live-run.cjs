const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { hash, read, write, createFixtures } = require('./live-data.cjs');

function runPhase(exe, work, mode, phase, loopbackUrl, appendProgress) {
  const env = require('./pilot-env.cjs').phaseEnvironment(work, mode, phase, loopbackUrl);
  const child = spawn(exe, [__dirname], { cwd: work, env, stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: false });
  const receipt = path.join(work, phase + '.json');
  const timeout = mode === 'hosted' ? 35 * 60_000 : 5 * 60_000;
  return new Promise(resolve => {
    let last = '', timedOut = false;
    const poll = () => {
      if (!fs.existsSync(receipt)) return;
      try {
        const current = read(receipt);
        if (current.step && current.step !== last) { last = current.step; appendProgress(last); }
      } catch { /* The next poll will see the atomic replacement. */ }
    };
    const progress = setInterval(poll, 350);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') {
        const terminate = spawn(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        terminate.once('error', () => { if (child.exitCode === null) child.kill(); });
      } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ } }
    }, timeout);
    let done = false;
    const settle = code => {
      if (done) return;
      done = true; clearInterval(progress); clearTimeout(timer); poll();
      let report;
      try { report = read(receipt); } catch { report = {}; }
      const ok = code === 0 && report.complete === true && report.quitObserved === true && child.pid > 0 &&
        report.pid === child.pid && report.phase === phase && report.mode === mode;
      resolve({ ...report, phase, exitCode: code, timedOut, ok, failure: ok ? undefined :
        timedOut ? 'phase-watchdog' : report.failure || 'unexpected-process-exit' });
    };
    child.once('error', () => settle(null)); child.once('close', settle);
  });
}

async function run(exe, work, mode) {
  if (!path.isAbsolute(exe) || !path.isAbsolute(work) || !['hosted', 'loopback'].includes(mode)) throw new Error('Invalid launch arguments');
  if (mode === 'hosted' && process.platform !== 'win32') throw new Error('Hosted test requires Windows');
  fs.mkdirSync(work, { recursive: true });
  const result = path.join(work, 'result.json');
  for (const name of ['fixture.json', 'review.json', 'chat.json', 'verify.json', 'result.json', 'paper-a', 'paper-b']) {
    if (fs.existsSync(path.join(work, name))) throw new Error('Start a new pilot work folder');
  }
  const runtime = path.join(work, 'runtime');
  if (mode === 'hosted' && fs.existsSync(runtime) && fs.readdirSync(runtime).length) throw new Error('Hosted run requires a fresh private runtime');
  fs.mkdirSync(runtime, { recursive: true });
  const f = createFixtures(work);
  const build = read(path.join(__dirname, 'build.json'));
  const report = { schemaVersion: 1, runId: randomUUID(), mode, liveHosted: mode === 'hosted', os: process.platform, osRelease: os.release(), arch: process.arch,
    started: new Date().toISOString(), buildSha256: hash(fs.readFileSync(path.join(__dirname, 'build.json'))),
    electron: build.electron, sourceBeforeSha256: hash(f.original), expectedSaveSha256: hash(f.corrected), unsavedDraftSha256: hash(f.unsaved),
    status: 'INCOMPLETE', review: 'NOT_RUN', sideChat: 'NOT_RUN', phases: [] };
  write(result, report);
  let server, environmentOk = true;
  try {
    await require('./dist/pilot-backend.cjs').prepareRuntimeStorage({ directory: runtime, isolated: true });
    if (mode === 'loopback') server = await require('./loopback.cjs').startLoopback(work);
    for (const phase of ['review', 'chat', 'verify']) {
      const receipt = await runPhase(exe, work, mode, phase, server?.url, text => process.stdout.write('[' + phase + '] ' + text + '\n'));
      report.phases.push(receipt);
      if (phase === 'review') report.review = receipt.ok ? 'SAVED_AWAITING_REOPEN' : 'FAILED';
      if (phase === 'chat') {
        if (receipt.reopenedReview) report.review = 'PASS';
        else if (!receipt.ok) report.review = 'FAILED_REOPEN';
        report.sideChat = receipt.ok ? 'ANSWERED_AWAITING_REOPEN' : receipt.reopenedReview ? 'FAILED' : 'NOT_RUN';
      }
      if (phase === 'verify') report.sideChat = receipt.ok ? 'PASS' : 'FAILED_REOPEN';
      write(result, report);
      if (!receipt.ok) break;
    }
    if (server && report.phases.length === 3 && report.phases.every(x => x.ok)) report.loopback = await server.verify();
  } catch {
    environmentOk = false;
    report.failure = mode === 'loopback' ? 'loopback-initialization-or-verification' : 'pilot-controller';
  } finally {
    if (server) {
      try { await server.close(); } catch { environmentOk = false; report.failure = 'loopback-shutdown'; }
    }
  }
  const succeeded = environmentOk && report.phases.length === 3 && report.phases.every(x => x.ok) &&
    new Set(report.phases.map(x => x.pid)).size === 3 && report.review === 'PASS' && report.sideChat === 'PASS';
  report.status = succeeded ? (mode === 'hosted' ? 'PASS' : 'LOOPBACK_PASS') : 'FAIL';
  report.finished = new Date().toISOString(); write(result, report);
  return succeeded;
}
module.exports = { run };
if (require.main === module) run(...process.argv.slice(2)).then(ok => { process.exitCode = ok ? 0 : 1; },
  () => { console.error('Pilot setup failed. Check the executable, kit and fresh local work directory.'); process.exitCode = 2; });
