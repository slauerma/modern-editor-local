// Drive the packaged source editor. The test never calls project:persist,
// flush, or the Save service itself. The edit's normal debounce owns recovery.
'use strict';
const { app, dialog, ipcMain, shell } = require('electron');
const { ChildProcess } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { check, fixture, verifySession } = require('./draft-recovery.cjs');
const { hash, read, write } = require('./live-data.cjs');

const { ME_DRAFT_WORK: work, ME_DRAFT_ID: runId, ME_DRAFT_PHASE: phase } = process.env;
check(typeof work === 'string' && path.isAbsolute(work) && ['edit', 'recover', 'reopen'].includes(phase) &&
  process.env.MODERN_EDITOR_RUNTIME_DIR === path.join(work, 'runtime') &&
  read(path.join(work, 'result.json')).runId === runId, 'use-offline-test-launcher');
const f = fixture(work, runId), receipt = path.join(work, phase + '.json');
check(!fs.existsSync(receipt), 'phase-receipt-exists');
const r = { runId, phase, pid: process.pid, stage: 'startup', explicitSaves: 0, normalQuit: false,
  complete: false, blockedExternalOperations: 0 };
const record = () => write(receipt, r);
const step = s => { r.stage = s; record(); };
const disk = () => hash(fs.readFileSync(f.file));
let failed = false, ending = false, resumed = false, project, saveArmed = false, picked = false;
function fail(error) {
  if (failed) return;
  failed = true; r.failure = error?.check || r.stage + '-failed'; record(); app.exit(1);
}
function deny() {
  ++r.blockedExternalOperations; fail({ check: 'unexpected-external-operation' });
  throw new Error('unexpected-external-operation');
}
// Shipping source replacement uses ditto on macOS or an architecture-specific
// storage helper on Windows. No other subprocess, including Codex, is needed.
const storageTool = process.platform === 'win32' ? path.join(__dirname, 'dist', 'windows-storage', process.arch + '.exe') : '/usr/bin/ditto';
const spawnChild = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function(options) {
  if (options?.file !== storageTool) deny();
  return spawnChild.call(this, options);
};
shell.openExternal = deny;

const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => {
  if (channel === 'setup:models') return register(channel, () => []);
  if (!['project:open', 'project:resume', 'project:persist', 'project:save'].includes(channel)) return register(channel, handler);
  return register(channel, async (...args) => {
    const input = args[1];
    try {
      if (channel === 'project:save') {
        check(phase === 'recover' && saveArmed && input?.projectId === project.id && input.text === f.edited &&
          disk() === (r.explicitSaves ? f.h1 : f.h0), 'unexpected-source-save');
      }
      const result = await handler(...args);
      if (channel === 'project:resume') resumed = true;
      if (channel === 'project:open' || channel === 'project:resume') {
        if (result) { check(result.path === f.file, 'wrong-document'); project = result; }
      } else if (channel === 'project:persist' && phase === 'edit' && input.text === f.edited) {
        check(input.projectId === project.id && disk() === f.h0 && r.explicitSaves === 0, 'source-changed-before-recovery');
        r.recoverySessionSha256 = verifySession(f, false);
        r.recoveryAcknowledged = true;
      } else if (channel === 'project:save') {
        check(disk() === f.h1, 'explicit-save-mismatch'); verifySession(f, true); ++r.explicitSaves;
      }
      return result;
    } catch (error) { fail(error); throw error; }
  });
};
dialog.showOpenDialog = async (...args) => {
  check(phase === 'edit' && !picked && args.at(-1)?.title === 'Open a LaTeX or text document', 'unexpected-open-dialog');
  picked = true; return { canceled: false, filePaths: [f.file] };
};
dialog.showSaveDialog = () => fail({ check: 'unexpected-save-dialog' });
dialog.showErrorBox = () => fail({ check: 'editor-error-dialog' });
async function until(probe) {
  const end = Date.now() + 25000;
  while (!failed && Date.now() < end) { if (await probe()) return; await delay(50); }
  check(false, r.stage + '-timeout');
}
async function drive(win) {
  const wc = win.webContents;
  await wc.executeJavaScript(fs.readFileSync(path.join(__dirname, 'read-editor.js'), 'utf8'));
  const editor = () => wc.executeJavaScript('window.pilotSource()');
  step('resume'); await until(() => resumed);
  if (phase === 'edit') {
    check(!project, 'unexpected-startup-paper');
    step('open-disposable-manuscript'); wc.send('menu:command', 'open');
    await until(async () => project?.path === f.file && await editor() === f.original);
    check(!project.recovered && project.diskHash === f.h0 && disk() === f.h0, 'unexpected-initial-source');
    step('type-in-source-editor');
    await until(() => wc.executeJavaScript(`(() => {
      const source=document.querySelector('.source-pane .cm-content');
      if (!source || !source.getClientRects().length || !source.isContentEditable) return false;
      source.focus();
      return document.activeElement === source;
    })()`));
    // The new paper opens with the cursor at the start. Use Chromium's native
    // text-input route, then observe the source through the original read probe.
    await wc.insertText(f.insertion);
    await until(async () => await editor() === f.edited);
    step('wait-for-automatic-recovery');
    await until(() => r.recoveryAcknowledged);
    r.editorSha256 = hash(await editor()); r.sourceOnDiskSha256 = disk();
    check(r.editorSha256 === f.h1 && r.sourceOnDiskSha256 === f.h0 &&
      r.recoverySessionSha256 === verifySession(f, false), 'unexpected-state-before-forced-exit');
    step('ready-for-forced-exit');
    // The controller now kills this process tree. No close/quit or explicit Save.
    return;
  }
  step('observe-automatic-reopen');
  check(project?.path === f.file && project.text === f.edited && project.diskHash === (phase === 'recover' ? f.h0 : f.h1) &&
    Boolean(project.recovered) === (phase === 'recover'), 'automatic-reopen-state-mismatch');
  await until(async () => await editor() === f.edited);
  r.automaticRecovery = Boolean(project.recovered);
  r.editorSha256 = hash(await editor()); r.sourceOnOpenSha256 = disk();
  if (phase === 'recover') {
    check(r.sourceOnOpenSha256 === f.h0, 'recovery-overwrote-source'); verifySession(f, false);
    step('click-editor-save'); saveArmed = true;
    await until(() => wc.executeJavaScript(`(() => {
      const b = [...document.querySelectorAll('.toolbar-actions button')].find(x =>
        x.textContent.trim() === 'Save' && x.getClientRects().length && !x.disabled && !x.closest('[inert]'));
      if (b) b.click();
      return !!b;
    })()`));
    await until(async () => r.explicitSaves > 0 && await wc.executeJavaScript("document.querySelector('.routine-status')?.textContent === 'Saved'"));
  }
  verifySession(f, true); r.sourceOnDiskSha256 = disk(); check(r.sourceOnDiskSha256 === f.h1, 'final-source-mismatch');
  step('normal-quit'); ending = true;
  app.once('will-quit', () => { r.normalQuit = true; r.complete = true; record(); }); app.quit();
}
try {
  check(process.versions.electron === read(path.join(__dirname, 'build.json')).electron, 'unexpected-electron-version');
  if (process.platform === 'darwin') {
    app.once('ready', () => app.setActivationPolicy('prohibited')); app.focus = () => {};
  }
  app.once('browser-window-created', (_event, win) => {
    if (process.platform === 'darwin') {
      win.setFocusable(false); win.hide(); win.show = () => {}; win.focus = () => {}; win.webContents.setBackgroundThrottling(false);
    }
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, done) => { done({ cancel: true }); fail({ check: 'unexpected-network-request' }); });
    win.webContents.once('render-process-gone', () => {
      if (ending) return;
      // On Windows taskkill /T /F can terminate the renderer before the main
      // process. Accept that order only after the controller armed this PID.
      const marker = path.join(work, 'force-request.json');
      if (phase === 'edit' && r.stage === 'ready-for-forced-exit' && fs.existsSync(marker)) {
        const command = read(marker);
        if (command.runId === runId && command.pid === process.pid) return;
      }
      fail({ check: 'renderer-exited' });
    });
    win.webContents.once('did-finish-load', () => drive(win).catch(fail));
  });
  app.once('before-quit', () => { if (!ending && !failed) fail({ check: 'premature-normal-quit' }); });
  record(); require('./dist/main.cjs');
} catch (error) { fail(error); }
