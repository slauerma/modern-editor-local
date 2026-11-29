const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { read, write } = require('./live-data.cjs');
const { run: runEditor } = require('./live-run.cjs');
const { minimalEnvironment } = require('./pilot-env.cjs');

async function digest(file) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}
async function worker(engine, script, args, cwd, limit) {
  const env = { ...minimalEnvironment(cwd, process.platform, process.env), ELECTRON_RUN_AS_NODE: '1', ME_LOCAL_FILESYSTEM: 'NTFS' };
  for (const dir of [env.HOME, env.APPDATA, env.LOCALAPPDATA, env.TEMP]) fs.mkdirSync(dir, { recursive: true });
  const child = spawn(engine, [path.join(__dirname, script), ...args], { cwd, env, stdio: 'inherit', windowsHide: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) {
      try { execFileSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000, stdio: 'ignore', windowsHide: true }); }
      catch { child.kill(); }
    }
  }, limit);
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    return !timedOut && code === 0;
  } finally { clearTimeout(timer); }
}
async function main() {
  const [engine, work, mode] = process.argv.slice(2);
  assert.ok(['offline', 'hosted'].includes(mode) && path.isAbsolute(work) && path.isAbsolute(engine));
  const build = read(path.join(__dirname, 'build.json'));
  const result = path.join(work, 'result.json');
  const archiveHash = process.env.ME_ARCHIVE_SHA?.toLowerCase();
  const report = { test: 'Modern Editor Windows Codex text pilot', mode, status: 'FAIL', build,
    platform: process.platform, architecture: process.arch, osVersion: os.release(), storage: process.env.ME_LOCAL_FILESYSTEM,
    archiveSha256: archiveHash, started: new Date().toISOString(), stage: 'package integrity', stages: [] };
  const mark = name => { report.stage = name; write(result, report); console.log(name); };
  const passed = name => report.stages.push(name);
  try {
    assert.equal(process.platform, 'win32'); assert.ok(['codex-text', 'windows-pilot'].includes(build.kitKind));
    assert.ok(['arm64', 'x64'].includes(process.arch)); assert.equal(build.target, process.arch); assert.equal(report.storage, 'NTFS');
    assert.equal(process.versions.electron, build.electron); assert.match(archiveHash, /^[a-f0-9]{64}$/);
    for (const [name, expected] of Object.entries(read(path.join(__dirname, 'inventory.json')))) {
      assert.equal(await digest(path.join(__dirname, name)), expected);
    }
    const cliPackage = path.join(__dirname, 'node_modules', '@openai', 'codex-win32-' + process.arch);
    assert.equal(read(path.join(cliPackage, 'package.json')).version, build.codex + '-win32-' + process.arch);
    assert.equal(read(path.join(__dirname, 'node_modules/@openai/codex/package.json')).version, build.codex);
    passed('package integrity'); mark('managed Codex setup and version');
    const { ToolSettingsService } = require('./dist/pilot-backend.cjs');
    const settings = new ToolSettingsService(path.join(work, 'setup'), 15000, __dirname);
    const setup = await settings.check((await settings.load()).settings, 'codex');
    assert.equal(setup.checks.length, 1);
    assert.ok(setup.checks[0].tool === 'codex' && setup.checks[0].ok && setup.checks[0].version === 'codex-cli ' + build.codex);
    report.codexSetupPassed = true; report.cliVersion = build.codex; passed(report.stage);
    const gateDir = path.join(process.env.LOCALAPPDATA, 'Modern Editor Pilot', 'verified');
    const gate = path.join(gateDir, archiveHash + '.json');
    if (mode === 'offline') {
      fs.mkdirSync(gateDir, { recursive: true });
      write(gate, { status: 'OFFLINE_PASS_REQUIRED', archiveSha256: archiveHash });
      const storage = path.join(work, 'storage');
      mark('17 guest-local manuscript save and recovery cases');
      const okStorage = await worker(engine, 'run.cjs', [engine, storage], work, 20 * 60000);
      report.storageResult = read(path.join(storage, 'result.json'));
      assert.ok(okStorage && report.storageResult.status === 'PASS' && report.storageResult.cases.length === 17 &&
        report.storageResult.cases.every(item => item.status === 'PASS')); passed(report.stage);
      mark('Windows Codex Stop and process ownership');
      report.jobs = await require('./codex-job-check.cjs').runJobChecks({ engine, work, helper: path.join(__dirname, 'dist', 'windows-codex-job', process.arch + '.exe') });
      assert.ok(report.jobs.passed); passed(report.stage);
      mark('paper identity, retained batches, Fresh review and chat-save failure');
      const services = path.join(work, 'services.json');
      const okServices = await worker(engine, 'service-check.cjs', [services], work, 3 * 60000);
      report.serviceResult = read(services);
      assert.ok(okServices && report.serviceResult.status === 'PASS'); passed(report.stage);
    } else {
      mark('offline pass for this exact package');
      assert.ok(fs.existsSync(gate), 'Run 1 - Run offline checks.cmd first.');
      const accepted = read(gate);
      assert.ok(accepted.status === 'LOOPBACK_PASS' && accepted.archiveSha256 === archiveHash && accepted.bundleSha256 === build.bundleSha256 &&
        accepted.architecture === process.arch && accepted.osVersion === os.release());
      passed(report.stage);
    }
    mark(mode === 'hosted' ? 'signed-in Review and Side Chat' : 'loopback Review and Side Chat');
    const live = path.join(work, 'interactive');
    const ok = await runEditor(engine, live, mode === 'hosted' ? 'hosted' : 'loopback');
    report.editor = read(path.join(live, 'result.json'));
    assert.ok(ok && report.editor.status === (mode === 'hosted' ? 'PASS' : 'LOOPBACK_PASS'));
    passed(report.stage); report.status = mode === 'hosted' ? 'PASS' : 'LOOPBACK_PASS';
    if (mode === 'offline') {
      write(gate, { status: report.status, archiveSha256: archiveHash, bundleSha256: build.bundleSha256,
        architecture: process.arch, osVersion: os.release() });
    }
    report.stage = 'complete';
  } catch (error) {
    report.status = 'FAIL';
    report.failedStage = report.stage;
    // Share stage identifiers and sanitized receipts. Keep local runtime logs private.
    console.error('Stopped at ' + report.stage + '. ' + (mode === 'hosted' && report.stage.startsWith('offline') ? 'Run the offline action first.' : 'See the result JSON.'));
    process.exitCode = 1;
  } finally {
    report.finished = new Date().toISOString(); write(result, report);
    console.log(report.status + ' | ' + report.stage);
  }
}
main().catch(() => { console.error('Pilot launcher arguments or result storage are invalid.'); process.exitCode = 1; });
