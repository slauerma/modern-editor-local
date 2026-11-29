// Launcher for a fresh, verified extraction. Each test starts its own editor
// profile and synthetic papers. The normal editor keeps its own local profile.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { write, read } = require('./live-data.cjs');
const { personalEnvironment, minimalEnvironment } = require('./pilot-env.cjs');

const [mode, engine, work, selection] = process.argv.slice(2);
const { ME_PERSONAL_DIR: personal, ME_SHARED_FOLDER: share, ME_SELECTED_LATEXMK: latexmk } = process.env;
const testModes = ['checks', 'install-tex', 'install-check', 'miktex', 'miktex-headless'];
if (![...testModes, 'editor', 'install', 'uninstall'].includes(mode) || ![engine,work].every(p => p && path.isAbsolute(p))) throw new Error('Use the Windows launcher.');
if (process.argv.length > 6 || (selection !== undefined && (selection !== 'lua-only' || mode !== 'miktex-headless'))) throw new Error('Unknown test selection.');
if (selection === 'lua-only' && process.platform === 'win32' && !latexmk) throw new Error('Select the disposable MiKTeX installation for the Lua check.');
const pkgPath = path.join(__dirname,'package.json');
const original = fs.readFileSync(pkgPath);
const build = read(path.join(__dirname,'build.json'));
function mainEntry(name) {
  fs.writeFileSync(pkgPath,JSON.stringify({ ...JSON.parse(original), main: name }));
}
function run(args, env, cwd = work) {
  const child = spawnSync(engine,args,{ env, cwd, stdio: 'inherit', windowsHide: true });
  if (child.error) throw child.error;
  return child.status;
}

function normalEditor() {
  if (process.platform !== 'win32' || !personal || !path.isAbsolute(personal)) throw new Error('Choose a local Windows data folder.');
  const env = personalEnvironment(personal);
  mainEntry('dist/main.cjs');
  console.log('Modern Editor opens with its own persistent profile. Start with Try the working sample or open a local copy of your paper.');
  return run([__dirname],env,personal);
}

function checks() {
  const guest = process.platform === 'win32';
  const output = path.join(work,'result.json');
  if (fs.existsSync(output)) throw new Error('Use a fresh work folder.');
  const fullSuite = mode === 'checks';
  const titles = {'checks':'Modern Editor Windows port acceptance', 'install-tex':'Modern Editor Windows installation and TeX',
    'install-check':'Modern Editor Windows installer and registered TeX tool inventory',
    'miktex':'Modern Editor MiKTeX compilation and PDF workflows',
    'miktex-headless':'Modern Editor headless MiKTeX compilation and PDF checks'};
  const report = { test: titles[mode],
    scope: mode, ...(selection && {selection}), platform: process.platform, architecture: process.arch,
    osRelease: os.release(), build, archiveSha256: process.env.ME_ARCHIVE_SHA, started: new Date().toISOString(),
    status:'INCOMPLETE', stages: {} };
  const store = () => write(output,report);
  store();
  function stage(id, entry, script, firstArgs, expected, extraEnv = {}) {
    const dir = path.join(work,id);
    fs.mkdirSync(dir);
    const started = Date.now();
    console.log('\n' + id);
    try {
      // Package integrity and install checks use the exact original package.json.
      if (id === 'offline' || id === 'install') fs.writeFileSync(pkgPath,original);
      else mainEntry(entry);
      const env = { ...minimalEnvironment(path.join(work,'controllers',id),process.platform,process.env),
        ELECTRON_RUN_AS_NODE:'1', ME_LOCAL_FILESYSTEM:'NTFS', ME_ARCHIVE_SHA: report.archiveSha256, ...extraEnv };
      for (const key of ['HOME','TEMP','APPDATA','LOCALAPPDATA']) if (env[key]) fs.mkdirSync(env[key],{recursive:true});
      const code = run([path.join(__dirname,script), ...firstArgs(dir)],env);
      const result = read(path.join(dir,'result.json'));
      const ok = code === 0 && result.status === expected;
      report.stages[id] = { status: ok ? 'PASS' : result.status === 'MISSING_TEX' ? 'MISSING_TEX' : 'FAIL', exitCode:code, result };
    } catch (error) {
      report.stages[id] = { status:'FAIL', reason: error.code || 'missing-or-invalid-stage-receipt' };
    }
    report.stages[id].elapsedMs = Date.now() - started;
    store();
  }
  if (fullSuite) {
    if (guest) stage('offline','pilot-main.cjs','codex-kit.cjs',dir => [engine,dir,'offline'],'LOOPBACK_PASS');
    stage('draft','draft-recovery-main.cjs','draft-recovery.cjs',dir => [engine,dir],guest ? 'PASS' : 'MAC_REHEARSAL_PASS');
    stage('review-recovery','review-recovery-main.cjs','review-recovery.cjs',dir => [engine,dir],guest ? 'PASS' : 'MAC_REHEARSAL_PASS');
    stage('parallel','parallel-main.cjs','parallel-run.cjs',dir => [engine,dir],'PARALLEL_PASS');
    if (guest && share) stage('share','pilot-main.cjs','run.cjs',dir => [engine,dir],'PASS',{ ME_PILOT_MODE:'shared',ME_PILOT_SHARE:share });
    else report.stages.share = { status: 'NOT_RUN', reason: guest ? 'kit-opened-from-local-disk' : 'requires-windows-share' };
  }
  const compileOnly = mode === 'miktex' || mode === 'miktex-headless';
  if (mode === 'miktex-headless' && !selection) {
    stage('paper-services','dist/main.cjs','service-check.cjs',dir => [path.join(dir,'result.json')],'PASS');
  }
  if (!compileOnly) stage('install','dist/main.cjs','install-run.cjs',dir => [engine,dir],
    guest ? 'INSTALL_PASS' : 'MAC_REHEARSAL_PASS');
  if (compileOnly) {
    stage('miktex',mode === 'miktex-headless' ? 'dist/main.cjs' : 'tex-ui-main.cjs',
      'dist/tex-acceptance.cjs',dir => ['--' + mode,...(selection ? ['--' + selection] : []),dir,...(latexmk ? [latexmk] : [])],
      guest ? 'PASS' : 'MAC_REHEARSAL_PASS');
    const details = report.stages.miktex.result;
    if (details?.failure) console.log([details.failureStage, details.failure, details.failureDetail?.diagnostic].filter(Boolean).join(' | '));
    for (const item of details?.cases ?? []) {
      const detail = item.missing?.length ? item.missing.join(', ') : item.reason;
      console.log(item.status + '  ' + item.name + (detail ? ' (' + detail + ')' : ''));
    }
  } else if (mode === 'install-check') {
    if (guest) stage('tex-inventory','tex-ui-main.cjs','dist/tex-acceptance.cjs',dir => ['--inventory',dir],'INVENTORY_READ');
    else report.stages['tex-inventory'] = { status:'NOT_RUN', reason:'requires-windows-registry' };
  } else {
    stage('tex','tex-ui-main.cjs','dist/tex-acceptance.cjs',dir => latexmk ? [dir,latexmk] : [dir],
      guest ? 'PASS' : 'MAC_REHEARSAL_PASS', guest && !fullSuite ? { ME_OFFER_REGISTERED_TEX:'1' } : {});
  }
  const statuses = Object.values(report.stages).map(s => s.status);
  report.status = statuses.includes('FAIL') ? 'FAIL' : statuses.includes('MISSING_TEX') ? 'MISSING_TEX' :
    guest ? statuses.includes('NOT_RUN') ? 'PASS_LOCAL_ONLY' : 'PASS' : 'MAC_REHEARSAL_PASS';
  report.finished = new Date().toISOString(); store();
  console.log('\n' + report.status);
  return ['PASS','PASS_LOCAL_ONLY','MAC_REHEARSAL_PASS'].includes(report.status) ? 0 : 1;
}
try {
  if (testModes.includes(mode)) process.exitCode = checks();
  else if (mode === 'editor') process.exitCode = normalEditor();
  else process.exitCode = run([path.join(__dirname,'install-run.cjs'), '--' + mode, ...(mode === 'install' ? [engine] : [])],
    { ...process.env, ELECTRON_RUN_AS_NODE: '1' });
}
finally { fs.writeFileSync(pkgPath,original); }
