import { editorWindowProbe } from './editor-window-probe.mjs';
// Real Electron IPC and child processes; synthetic tools, picker results and sign-in.
// No user documents, account credentials, network requests or production settings.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(repo, 'package.json')), args = process.argv.slice(2);
assert(args.length === 2 && args[0] === '--playwright-package');
const { _electron } = createRequire(path.resolve(args[1]))('playwright');
const root = path.join(repo, '.test-runs', 'executable-authority-' + Date.now());
const copy = path.join(root, 'desktop'), runtime = path.join(root, 'runtime'), bin = path.join(root, 'synthetic tools');
const evidence = process.env.ME_TEST_EVIDENCE || path.join(root, 'evidence');
await fs.mkdir(copy, { recursive: true }); await fs.mkdir(bin); await fs.mkdir(evidence, { recursive: true });
await fs.cp(path.join(repo, 'dist'), path.join(copy, 'dist'), { recursive: true });
await fs.symlink(path.join(repo, 'node_modules'), path.join(copy, 'node_modules'), 'dir');
await fs.copyFile(path.join(repo, 'package.json'), path.join(copy, 'package.json'));
const marker = path.join(root, 'launches.jsonl'), codexFile = path.join(bin, 'codex.mjs'), texFile = path.join(bin, 'latexmk');
const record = "import markerFs from 'node:fs';markerFs.appendFileSync(" + JSON.stringify(marker) +
  ",JSON.stringify({file:process.argv[1],args:process.argv.slice(2),pid:process.pid})+'\\n');\n";
const fixture = (await fs.readFile(path.join(repo, 'tests/fixtures/fake-codex.mjs'), 'utf8')).replace(/^#![^\n]*\n/, '');
await fs.writeFile(codexFile, '#!' + process.execPath + '\n' + record +
  "if(process.argv.includes('--version')){console.log('codex-cli 0.163.0');process.exit(0);}\n" + fixture, { mode: 0o700 });
for (const name of ['latexmk', 'pdflatex', 'lualatex', 'xelatex', 'kpsewhich', 'synctex']) {
  await fs.writeFile(path.join(bin, name), '#!' + process.execPath + '\n' + record + "console.log('Synthetic version 1.2.3');\n", { mode: 0o700 });
}
const injection = [
  'const probe={file:null,hold:false,waiting:false,finish:null,opened:[]};',
  'clipboard.writeText=text=>{probe.copied=text;};',
  'dialog.showOpenDialog=async()=>{if(probe.hold){probe.waiting=true;await new Promise(resolve=>{probe.finish=resolve;});probe.waiting=false;}return {canceled:!probe.file,filePaths:probe.file?[probe.file]:[]};};',
  "shell.openExternal=async url=>{if(!url.startsWith('https://auth.openai.com/authorize?synthetic=1'))throw Error('Unexpected external navigation');probe.opened.push(url);};",
  'probe.active=()=>({codex:codex.client.binary,latexmk:compiler.latexmk});',
  'probe.authorized=input=>tools.authorize(input).then(()=>true,()=>false);',
  'globalThis.__toolAuthority=probe;'
].join('\n');
await build({ entryPoints: [path.join(repo, 'src/main/index.ts')], outfile: path.join(copy, 'dist/main.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'],
  plugins: [editorWindowProbe('\n' + injection)] });
const result = { passed: false, liveCodex: false, checks: [], rendererErrors: [], processes: [], runDirectory: root };
let application, page;
async function poll(fn, label, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { if (await fn()) return; await new Promise(r => setTimeout(r, 60)); }
  throw Error('Timed out: ' + label);
}
const exists = file => fs.stat(file).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
const launches = async () => await exists(marker) ? (await fs.readFile(marker, 'utf8')).trim().split('\n').map(JSON.parse) : [];
const ipc = (method, input) => page.evaluate(async ({ method, input }) => {
  try { return { value: await window.editor[method](input) }; } catch (error) { return { error: String(error) }; }
}, { method, input });
const pick = file => application.evaluate((_, file) => { globalThis.__toolAuthority.file = file; }, file);
async function shot(name) { await page.screenshot({ path: path.join(evidence, name + '.png') }); }
async function openSettings() {
  await application.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === 'Settings…');
    item.click(item, BrowserWindow.getAllWindows()[0], {});
  });
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await poll(() => panel.getByLabel('Codex installation', { exact: true }).isEnabled(), 'Settings ready');
  return panel;
}
try {
  application = await _electron.launch({ executablePath: require('electron'), args: [copy], cwd: repo,
    env: { ...process.env, MODERN_EDITOR_RUNTIME_DIR: runtime }, chromiumSandbox: true, timeout: 25000 });
  const child = application.process(); result.processes.push({ pid: child.pid, exited: false }); console.log('Owned Electron PID', child.pid);
  page = await application.firstWindow(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => result.rendererErrors.push(String(error)));
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1450, 1050));
  await page.getByRole('button', { name: 'Open a LaTeX or text file', exact: true }).waitFor();
  const original = (await ipc('getSetup')).value.settings;
  const candidate = { ...original, codexSource: 'custom', codexPath: codexFile, latexmkPath: texFile };
  const activeBefore = await application.evaluate(() => globalThis.__toolAuthority.active());
  for (const payload of [{ ...original, codexSource: 'custom', codexPath: codexFile }, { ...original, latexmkPath: texFile }]) {
    for (const method of ['saveSetup', 'checkSetup', 'listCodexModels', 'signInCodex', 'copySetupDetails']) {
      assert.match((await ipc(method, payload)).error ?? '', /Use Choose/, method);
      assert.deepEqual((await ipc('getSetup')).value.settings, original);
    }
  }
  assert.deepEqual(await launches(), []);
  assert.equal(await exists(path.join(runtime, 'tool-settings.json')), false);
  assert.deepEqual(await application.evaluate(() => globalThis.__toolAuthority.active()), activeBefore);
  result.checks.push('Ten forged IPC requests rejected: Codex and TeX paths through Save, Check, Models, Sign-in and Copy details. No marker, persisted settings or active-client change.');

  let panel = await openSettings();
  await panel.getByLabel('Codex installation', { exact: true }).selectOption('custom');
  for (const label of ['Codex executable', 'LaTeX compiler (latexmk)']) assert(await panel.getByLabel(label, { exact: true }).evaluate(el => el.readOnly));
  await pick(codexFile); await panel.getByRole('button', { name: 'Choose Codex executable', exact: true }).click();
  await poll(() => panel.getByRole('button', { name: 'Choose LaTeX compiler (latexmk)', exact: true }).isEnabled(), 'Codex chosen');
  await pick(texFile); await panel.getByRole('button', { name: 'Choose LaTeX compiler (latexmk)', exact: true }).click();
  await poll(() => panel.getByRole('button', { name: 'Check setup', exact: true }).isEnabled(), 'TeX chosen');
  await panel.getByRole('button', { name: 'Check setup', exact: true }).click();
  await panel.getByText('Required executable version checks passed.', { exact: true }).waitFor();
  assert.equal((await launches()).length, 7);
  await panel.getByRole('button', { name: 'Load models', exact: true }).click();
  await panel.getByText('Model catalog loaded. Choose a model and save settings.', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Sign in for ME…', exact: true }).click();
  await panel.getByText('Signed in for ME. You can now review or refresh models.', { exact: true }).waitFor();
  assert.equal((await application.evaluate(() => globalThis.__toolAuthority.opened)).length, 1);
  await panel.getByRole('button', { name: 'Copy setup details', exact: true }).click();
  await panel.getByText('Setup details copied.', { exact: true }).waitFor();
  assert.doesNotMatch(await application.evaluate(() => globalThis.__toolAuthority.copied), /synthetic tools|launches|authorize/);
  assert.deepEqual((await ipc('getSetup')).value.settings, original);
  await shot('01-selected-tools');
  await panel.getByRole('button', { name: 'Discard setup changes', exact: true }).click();
  await poll(() => panel.getByLabel('Codex installation', { exact: true }).isEnabled(), 'discard complete');
  assert.match((await ipc('listCodexModels', candidate)).error ?? '', /Use Choose/);
  result.checks.push('Read-only paths and native picker route work. Actual synthetic child processes pass checks, model catalog and sign-in; Copy details excludes paths. Discard revokes both choices without saving.');

  await pick(codexFile); assert.equal((await ipc('chooseTool', 'codex')).value, codexFile);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await poll(async () => /Use Choose/.test((await ipc('listCodexModels', { ...original, codexSource: 'custom', codexPath: codexFile })).error ?? ''), 'close revokes selection');
  await pick(codexFile); await ipc('chooseTool', 'codex');
  await page.reload(); await page.getByRole('button', { name: 'Open a LaTeX or text file', exact: true }).waitFor();
  assert.match((await ipc('listCodexModels', { ...original, codexSource: 'custom', codexPath: codexFile })).error ?? '', /Use Choose/);
  result.checks.push('Closing Settings and reloading the renderer revoke unsaved executable selections.');

  await application.evaluate(() => { globalThis.__toolAuthority.hold = true; });
  const waiting = ipc('chooseTool', 'codex');
  await poll(() => application.evaluate(() => globalThis.__toolAuthority.waiting), 'picker waiting');
  await ipc('discardToolSelections');
  await application.evaluate(() => { const p = globalThis.__toolAuthority; p.hold = false; p.finish(); });
  assert.equal((await waiting).value, null);
  assert.match((await ipc('saveSetup', { ...original, codexSource: 'custom', codexPath: codexFile })).error ?? '', /Use Choose/);
  result.checks.push('A delayed picker result after discard cannot restore authority or persist a path.');

  await pick(codexFile); await ipc('chooseTool', 'codex'); await pick(texFile); await ipc('chooseTool', 'latexmk');
  assert.deepEqual((await ipc('saveSetup', candidate)).value.settings, candidate);
  await ipc('discardToolSelections'); await page.reload();
  await page.getByRole('button', { name: 'Open a LaTeX or text file', exact: true }).waitFor();
  assert.deepEqual((await ipc('getSetup')).value.settings, candidate);
  assert((await ipc('checkSetup', candidate)).value.ready);
  panel = await openSettings(); await shot('02-saved-tools');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  result.checks.push('Save updates both active tools; saved custom choices remain authorized after discard/reload.');
  assert.deepEqual(await application.evaluate(() => globalThis.__toolAuthority.active()), { codex: codexFile, latexmk: texFile });
  const alternate = path.join(bin, 'another-codex.mjs'); await fs.copyFile(codexFile, alternate);
  await pick(alternate); await ipc('chooseTool', 'codex');
  const unsaved = { ...candidate, codexPath: alternate };
  assert(await application.evaluate((_, input) => globalThis.__toolAuthority.authorized(input), unsaved));
  const crashed = page.waitForEvent('crash');
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await crashed;
  // A crashed Playwright Page is no longer usable. Inspect main's actual guard
  // after the real renderer-loss event instead of pretending a new page is it.
  await poll(async () => !(await application.evaluate((_, input) => globalThis.__toolAuthority.authorized(input), unsaved)), 'renderer loss revokes authority');
  assert(await application.evaluate((_, input) => globalThis.__toolAuthority.authorized(input), candidate));
  result.checks.push('Actual renderer loss revokes an unsaved choice while retaining saved executable authority.');
  assert.deepEqual(result.rendererErrors, []);
  result.passed = true;
} catch (error) {
  result.failure = String(error.stack ?? error); try { await shot('failure'); } catch {} throw error;
} finally {
  if (application) {
    const child = application.process(); await application.close();
    await poll(() => child.exitCode !== null || child.signalCode !== null, 'Electron exited');
    Object.assign(result.processes[0], { exited: true, exitCode: child.exitCode, signal: child.signalCode });
  }
  const launched = await launches();
  for (const { pid } of launched) {
    let running = true; try { process.kill(pid, 0); } catch (error) { if (error.code !== 'ESRCH') throw error; running = false; }
    result.processes.push({ pid, exited: !running }); assert.equal(running, false, 'Owned tool process must have exited');
  }
  result.launchCount = launched.length;
  await fs.writeFile(path.join(evidence, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  console.log('Evidence', evidence);
  if (result.passed && !evidence.startsWith(root + path.sep)) await fs.rm(root, { recursive: true, force: true });
}
