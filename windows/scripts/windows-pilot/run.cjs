// Executed with bundled Electron in Node mode on Windows, or node on the Mac.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

async function main() {
  const [engine, work] = process.argv.slice(2);
  if (!engine || !work || !path.isAbsolute(engine) || !path.isAbsolute(work))
    throw new Error('The pilot needs an absolute Electron executable and a new test folder.');
  const runtime = path.join(work, 'paper data');
  const report = { test: 'Modern Editor save and reopen', build: require('./build.json'), platform: process.platform,
    architecture: process.arch, osVersion: os.release(), started: new Date().toISOString(), phases: [], status: 'FAIL' };
  fs.mkdirSync(work, { recursive: true });
  // A second run must never pass by reusing the previous paper or phase reports.
  for (const name of ['paper data', 'paper data-electron', 'save.json', 'reopen.json', 'result.json']) {
    if (fs.existsSync(path.join(work, name))) throw new Error('Launch the test in a new folder.');
  }
  try {
    for (const phase of ['save', 'reopen']) {
      console.log(phase === 'save' ? 'Opening the sample, accepting its first comment and saving...' : 'Relaunching the editor and checking the paper and History...');
      const env = { ...process.env, ME_PILOT_RUN: work, ME_PILOT_PHASE: phase, MODERN_EDITOR_RUNTIME_DIR: runtime };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.NODE_OPTIONS;
      delete env.ELECTRON_NO_SANDBOX;
      const child = spawn(engine, [__dirname], { cwd: __dirname, env, stdio: 'inherit' });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 120000);
      let exit;
      try {
        exit = await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code, signal) => resolve({ code, signal }));
        });
      } finally { clearTimeout(timer); }
      const receipt = path.join(work, phase + '.json');
      const observed = fs.existsSync(receipt) ? JSON.parse(fs.readFileSync(receipt, 'utf8')) : { phase, complete: false };
      report.phases.push({ ...observed, exit });
      if (timedOut || exit.code !== 0 || !observed.complete || observed.pid !== child.pid)
        throw new Error((observed.failedStep || observed.currentStep || phase) + ' - ' + (observed.error || (timedOut ? 'process timed out' : 'editor did not quit normally')));
    }
    const [first, second] = report.phases;
    if (first.paper !== second.paper || first.editedSha256 !== second.editedSha256) throw new Error('The two launches did not verify the same edit.');
    report.status = 'PASS';
  } catch (error) {
    report.error = String(error.message || error).replaceAll(work, '<test folder>').slice(0, 1200);
    process.exitCode = 1;
  }
  report.finished = new Date().toISOString();
  fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report.status + (report.error ? ' - ' + report.error : ' - save and reopen'));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
