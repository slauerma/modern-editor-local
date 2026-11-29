'use strict';

const { app, dialog, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { seedMissingSource } = require('./manuscript-cases.cjs');

const work = process.env.ME_PILOT_RUN;
if (!work || !path.isAbsolute(work) || process.env.ME_PILOT_PHASE !== 'inspect' ||
    process.env.MODERN_EDITOR_RUNTIME_DIR !== path.join(work, 'paper data'))
  throw new Error('Start the recovery UI test with its test launcher.');

const directory = path.join(work, 'Recovery UI manuscript');
const occupied = path.join(directory, 'Existing copy.tex');
const exported = path.join(directory, 'Recovered paper.tex');
const occupiedBytes = Buffer.from('Keep this file.\r\n');
const reportFile = path.join(work, 'inspect.json');
const report = { phase: 'inspect', pid: process.pid, platform: process.platform, architecture: process.arch,
  electron: process.versions.electron, steps: [], complete: false, currentStep: 'launch editor' };
const record = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
const mark = step => { report.steps.push(step); record(); };
let fixture;
let openCount = 0;
let saveCount = 0;
let resumeFinished = false;
let failing = false;

function fail(error) {
  if (failing) return;
  failing = true;
  report.error = String(error.message || error).replaceAll(work, '<test folder>').slice(0, 1000);
  report.failedStep = report.currentStep;
  report.complete = false;
  record();
  app.exit(1);
}

// Wait for the shipping resume handler to release the initial project lock.
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => register(channel, channel !== 'project:resume' ? handler : async (...args) => {
  const result = await handler(...args);
  resumeFinished = true;
  return result;
});

// Supply the three test paths at the operating-system picker boundary. The
// renderer, preload, IPC sender checks, storage and error handling run normally.
dialog.showErrorBox = (title, message) => fail(new Error(title + ' - ' + message));
dialog.showOpenDialog = async (...args) => {
  const options = args.at(-1);
  assert.equal(++openCount, 1);
  assert.match(options.title, /recover/i);
  assert(options.properties.includes('openFile') && options.filters.some(f => f.extensions.includes('json')));
  return { canceled: false, filePaths: [fixture.marker] };
};
dialog.showSaveDialog = async (...args) => {
  const options = args.at(-1);
  assert.equal(options.title, 'Export source to a new file');
  assert.equal(path.basename(options.defaultPath), 'Paper-copy.tex');
  assert(++saveCount <= 2);
  return { canceled: false, filePath: saveCount === 1 ? occupied : exported };
};

async function testWindow(win) {
  const dom = (fn, arg) => win.webContents.executeJavaScript('(' + fn.toString() + ')(' + (JSON.stringify(arg) || '') + ')');
  async function wait(step, probe) {
    report.currentStep = step;
    record();
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (await probe()) return;
      await delay(100);
    }
    const visibleError = await dom(() => document.querySelector('[role=alert]')?.textContent || '');
    throw new Error(step + ' timed out. ' + visibleError);
  }
  const click = label => wait('click ' + label, () => dom(name => {
    const button = Array.from(document.querySelectorAll('button')).find(b =>
      b.getClientRects().length && !b.disabled && !b.closest('[inert],[aria-busy=true]') && b.textContent.trim() === name);
    if (!button) return false;
    button.click();
    return true;
  }, label));

  fs.mkdirSync(directory);
  fixture = await seedMissingSource(directory);
  fs.writeFileSync(occupied, occupiedBytes, { flag: 'wx' });
  assert(!fs.existsSync(exported));
  mark('Prepared a simulated partial replacement with two divergent staged files and a missing paper');

  await wait('show Home after startup', async () => resumeFinished && await dom(() => !!document.querySelector('.welcome h1')));
  await click('Actions ▾');
  await click('Recover source…');
  await wait('display the selected paper’s recovery options', () => dom(() =>
    document.querySelector('.recovery-heading strong')?.textContent === 'Recover source · Paper.tex' &&
    !!document.querySelector('[aria-label="Recovery source version"]')));
  assert.equal(openCount, 1);
  const labels = await dom(() => Array.from(document.querySelector('[aria-label="Recovery source version"]').options, o => o.text));
  assert(labels.some(s => s.startsWith('Staged edit')));
  assert(labels.some(s => s.startsWith('Displaced source')));
  assert(labels.some(s => s.includes('interrupted save')));
  assert(!labels.includes('Source currently on disk'));
  assert.match(await dom(() => document.querySelector('.source-recovery .error')?.textContent || ''), /ENOENT|missing|not found/i);
  mark('Opened Recover source from Home and found the missing-paper notice and conflicting versions');

  await dom(() => {
    const select = document.querySelector('[aria-label="Recovery source version"]');
    select.value = Array.from(select.options).find(o => o.text.startsWith('Displaced source')).value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const expectedPreview = fixture.displacedBytes.replace(/\r\n/g, '\n');
  await wait('display the selected divergent source in preview', () => dom(expected =>
    document.querySelector('[aria-label="Recovered source preview"]')?.value === expected, expectedPreview));
  await click('Export selected source…');
  await wait('show the existing filename refusal', () => dom(() =>
    document.querySelector('.welcome [role=alert]')?.textContent.includes('That file already exists')));
  assert.deepEqual(fs.readFileSync(occupied), occupiedBytes);
  mark('Selected the displaced source and verified the editor refused to overwrite an existing copy');

  await click('Export selected source…');
  await wait('confirm export in the editor', () => dom(() =>
    document.querySelector('.welcome [role=status]')?.textContent.includes('Exported a source copy')));
  assert.equal(saveCount, 2);
  assert.deepEqual(fs.readFileSync(exported), Buffer.from(fixture.displacedBytes));
  assert.deepEqual(fs.readFileSync(occupied), occupiedBytes);
  assert(!fs.existsSync(fixture.file), 'Export recreated the missing original');
  assert.deepEqual(fs.readFileSync(fixture.journalFile), fixture.savedJournal);
  assert.deepEqual(fs.readFileSync(fixture.displaced), Buffer.from(fixture.displacedBytes));
  assert.deepEqual(fs.readFileSync(fixture.candidate), Buffer.from(fixture.revisedBytes));
  report.exportedSha256 = createHash('sha256').update(fs.readFileSync(exported)).digest('hex');
  mark('Exported exactly the selected bytes to a new file, preserving the recovery records and both staged files');
  report.currentStep = 'quit the application';
  record();
  app.once('will-quit', () => {
    if (failing) return;
    report.complete = true;
    delete report.currentStep;
    mark('Normal application quit');
  });
  app.quit();
}

app.once('browser-window-created', (_event, win) => {
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, callback) => callback({ cancel: true }));
  win.webContents.once('render-process-gone', (_e, details) => fail(new Error('Renderer exited: ' + details.reason)));
  win.webContents.once('did-finish-load', () => { testWindow(win).catch(fail); });
});
record();
try { require('./dist/main.cjs'); } catch (error) { fail(error); }
