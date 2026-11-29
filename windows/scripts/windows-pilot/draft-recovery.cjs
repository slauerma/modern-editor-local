// Controller for the packaged editor. Only the disposable source is seeded.
// The production editor creates all recovery state and writes the final Save.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { minimalEnvironment } = require('./pilot-env.cjs');
const { read, write, hash } = require('./live-data.cjs');

const check = (value, code) => { if (!value) throw Object.assign(new Error(code), { check: code }); };
function fixture(work, runId) {
  check(/^[0-9a-f-]{36}$/.test(runId), 'invalid-run');
  const name = 'Ordinary draft.txt', file = path.join(work, 'manuscript', name);
  const original = 'The manuscript contains a saved sentence.\n';
  const insertion = 'Draft ' + runId.slice(0, 8) + '. ';
  const edited = insertion + original;
  const recovery = path.join(path.dirname(file), '.modern-editor', 'documents', hash(name), 'recovery');
  return { name, file, original, insertion, edited, h0: hash(original), h1: hash(edited),
    session: path.join(recovery, 'session.json'), journal: path.join(recovery, 'save.json') };
}
function verifySession(f, saved) {
  const bytes = fs.readFileSync(f.session), state = JSON.parse(bytes.toString('utf8'));
  check(state.schemaVersion === 1 && Number.isSafeInteger(state.revision) && state.revision > 0 &&
    state.text === f.edited && state.baseDiskHash === (saved ? f.h1 : f.h0) &&
    state.review?.rootFile === f.name && state.review.sourceHash === f.h1 &&
    !fs.existsSync(f.journal), 'draft-session-mismatch');
  return hash(bytes);
}
module.exports = { check, fixture, verifySession };

function environment(work, runId, phase) {
  const env = minimalEnvironment(work, process.platform, process.env);
  const codex = path.join(work, 'unused-codex-home');
  for (const dir of [env.HOME, env.TEMP, env.LOCALAPPDATA, env.APPDATA, codex].filter(Boolean))
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return Object.assign(env, { CODEX_HOME: codex, CODEX_SQLITE_HOME: codex, HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: '',
    MODERN_EDITOR_RUNTIME_DIR: path.join(work, 'runtime'), ME_DRAFT_WORK: work, ME_DRAFT_ID: runId, ME_DRAFT_PHASE: phase });
}

async function killTree(child, env) {
  if (process.platform === 'win32') {
    await promisify(execFile)(path.join(env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
      { timeout: 15000, windowsHide: true });
  } else {
    process.kill(-child.pid, 'SIGKILL');
  }
}
async function runPhase(engine, work, runId, phase, f) {
  const env = environment(work, runId, phase);
  const child = spawn(engine, [__dirname], { cwd: work, env, detached: process.platform !== 'win32', stdio: 'ignore' });
  let exited = null, spawnError;
  const closed = new Promise(resolve => {
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => { exited = { code, signal }; resolve(exited); });
  });
  const phaseFile = path.join(work, phase + '.json');
  const deadline = Date.now() + 90000;
  let forced = false, sessionAtKill;
  try {
    while (!exited && Date.now() < deadline) {
      if (phase === 'edit' && !forced && fs.existsSync(phaseFile)) {
        const r = read(phaseFile);
        if (r.stage === 'ready-for-forced-exit') {
          check(r.runId === runId && r.pid === child.pid && r.recoveryAcknowledged === true && r.explicitSaves === 0 &&
            r.normalQuit === false && r.editorSha256 === f.h1 && r.sourceOnDiskSha256 === f.h0 &&
            hash(fs.readFileSync(f.file)) === f.h0, 'invalid-interruption-boundary');
          sessionAtKill = verifySession(f, false);
          check(sessionAtKill === r.recoverySessionSha256, 'session-changed-before-kill');
          write(path.join(work, 'force-request.json'), { runId, pid: child.pid });
          await killTree(child, env);
          forced = true;
        }
      }
      if (!exited) await delay(50);
    }
    check(exited, phase + '-timeout');
  } finally {
    if (!exited && child.pid) {
      try { await killTree(child, env); } catch { child.kill('SIGKILL'); }
      await closed;
    }
  }
  check(!spawnError && fs.existsSync(phaseFile), 'editor-launch-failed');
  const r = read(phaseFile);
  if (r.failure && /^[a-z][a-z0-9-]{0,85}$/.test(r.failure)) check(false, r.failure);
  check(r.phase === phase && r.runId === runId && r.pid === child.pid && r.blockedExternalOperations === 0, 'phase-receipt-mismatch');
  if (phase === 'edit') {
    check(forced && !r.normalQuit && (exited.signal === 'SIGKILL' || (process.platform === 'win32' && Number.isInteger(exited.code) && exited.code !== 0)),
      'forced-exit-unverified');
    check(hash(fs.readFileSync(f.file)) === f.h0 && verifySession(f, false) === sessionAtKill, 'post-interruption-state-mismatch');
    return { phase, pid: child.pid, recoveryAcknowledged: true, explicitSaves: 0, sourceBeforeAndAfterExitSha256: f.h0,
      editorSha256: f.h1, recoverySessionSha256: sessionAtKill, forcedExit: true, ...exited };
  }
  check(exited.code === 0 && !exited.signal && r.normalQuit === true && r.complete === true &&
    r.editorSha256 === f.h1 && hash(fs.readFileSync(f.file)) === f.h1 && r.sourceOnDiskSha256 === f.h1, 'normal-reopen-unverified');
  verifySession(f, true);
  check(r.automaticRecovery === (phase === 'recover') && r.sourceOnOpenSha256 === (phase === 'recover' ? f.h0 : f.h1) &&
    (phase === 'recover' ? r.explicitSaves >= 1 : r.explicitSaves === 0), 'recovery-save-sequence-mismatch');
  return { phase, pid: child.pid, automaticRecovery: r.automaticRecovery, sourceOnOpenSha256: r.sourceOnOpenSha256,
    editorSha256: f.h1, sourceAfterQuitSha256: f.h1, explicitSaves: r.explicitSaves, normalQuit: true };
}

async function main() {
  const [engine, work] = process.argv.slice(2);
  check([engine, work].every(x => typeof x === 'string' && path.isAbsolute(x)), 'absolute-paths-required');
  if (!fs.existsSync(work)) fs.mkdirSync(work, { mode: 0o700 });
  check(fs.lstatSync(work).isDirectory() && fs.readdirSync(work).length === 0, 'fresh-empty-run-directory-required');
  const runId = randomUUID(), f = fixture(work, runId), file = path.join(work, 'result.json');
  const report = { test: 'Ordinary unsaved manuscript edit after forced editor exit', status: 'INCOMPLETE',
    runId, started: new Date().toISOString(), platform: process.platform, architecture: process.arch, osRelease: os.release(),
    stage: 'validate-package', phases: [] };
  write(file, report);
  try {
    const build = read(path.join(__dirname, 'build.json'));
    check(['win32', 'darwin'].includes(process.platform) && /^[a-f0-9]{40}$/.test(build.sourceCommit) && ['codex-text', 'windows-pilot'].includes(build.kitKind) &&
      ['arm64', 'x64'].includes(build.target) && (process.platform !== 'win32' || process.arch === build.target) &&
      read(path.join(__dirname, 'package.json')).main === 'draft-recovery-main.cjs', 'unexpected-package');
    Object.assign(report, { sourceCommit: build.sourceCommit, editor: build.editor, electron: build.electron, originalSourceSha256: f.h0, editedSourceSha256: f.h1 });
    fs.mkdirSync(path.dirname(f.file));
    fs.writeFileSync(f.file, f.original, { flag: 'wx', mode: 0o600 });
    for (const phase of ['edit', 'recover', 'reopen']) {
      report.stage = phase; write(file, report);
      console.log({ edit: 'Editing the disposable manuscript and waiting for automatic recovery storage.',
        recover: 'Reopening after forced termination and saving the recovered text.',
        reopen: 'Checking the saved manuscript in a third editor process.' }[phase]);
      report.phases.push(await runPhase(engine, work, runId, phase, f));
    }
    check(new Set(report.phases.map(x => x.pid)).size === 3, 'independent-editor-processes-unverified');
    report.status = process.platform === 'win32' ? 'PASS' : 'MAC_REHEARSAL_PASS';
    report.stage = 'complete';
  } catch (error) {
    report.status = 'FAIL'; report.failure = error.check || report.stage + '-failed'; process.exitCode = 1;
  } finally {
    report.finished = new Date().toISOString(); write(file, report); console.log(report.status);
  }
}
if (require.main === module) main().catch(error => { console.error(error.check || 'Unable to create the test run.'); process.exitCode = 1; });
