// Test entry point only. Load the shipping main process with its normal sandbox,
// preload, window, single-instance lock, quit handler and paper storage.
const { app, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const work = process.env.ME_PILOT_RUN;
const phase = process.env.ME_PILOT_PHASE;
const runtime = path.join(work, 'paper data');
if (!['save', 'reopen'].includes(phase) || process.env.MODERN_EDITOR_RUNTIME_DIR !== runtime)
  throw new Error('Start the pilot with its test launcher.');
const reportFile = path.join(work, phase + '.json');
const report = { phase, pid: process.pid, platform: process.platform, architecture: process.arch,
  electron: process.versions.electron, steps: [], complete: false };
const record = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
const mark = step => { report.steps.push(step); record(); };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = path.join(__dirname, 'dist', 'fixtures', 'sample');
const seed = read(path.join(fixture, 'review.json'));
const original = fs.readFileSync(path.join(fixture, seed.rootFile));
const comment = seed.comments.find(c => c.id === 'c1');
assert.equal(comment.decision, 'open');
const source = original.toString('utf8');
assert.equal(source.slice(comment.from, comment.to), comment.original);
const edited = Buffer.from(source.slice(0, comment.from) + comment.replacement + source.slice(comment.to), 'utf8');
assert.notEqual(hash(original), hash(edited));
assert.equal(hash(original), seed.sourceHash);
const expectedDecisions = seed.comments.map(c => [c.id, c.id === comment.id ? 'applied' : c.decision]);
let currentStep = 'launch the editor';
let started = false;
let resumeFinished = false;
// The welcome screen is already painted while the first-run resume check holds
// the project lock. Observe completion of the real handler before the first click.
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => register(channel, channel !== 'project:resume' ? handler : async (...args) => {
  const result = await handler(...args);
  resumeFinished = true;
  return result;
});

function fail(error) {
  report.complete = false;
  report.failedStep = currentStep;
  report.error = String(error.message || error).replaceAll(work, '<test folder>').slice(0, 1000);
  record();
  app.exit(1);
}

// Popup errors during startup would otherwise leave an unattended test waiting.
dialog.showErrorBox = (title, message) => fail(new Error(title + ' - ' + message));

async function until(label, probe, win) {
  currentStep = label;
  report.currentStep = label;
  record();
  const end = Date.now() + 35000;
  while (Date.now() < end) {
    if (await probe()) return;
    await delay(120);
  }
  const visible = await win.webContents.executeJavaScript(
    "Array.from(document.querySelectorAll('.welcome h1,.comment-card h1,.routine-status,[role=alert],.error')).filter(e=>e.getClientRects().length).map(e=>e.innerText).filter(Boolean).join(' / ').slice(0,600)");
  throw new Error(label + ' timed out.' + (visible ? ' Editor showed: ' + visible : ''));
}

function paper() {
  const parent = path.join(runtime, 'papers');
  const entries = fs.readdirSync(parent);
  assert.equal(entries.length, 1, 'Expected one disposable sample paper');
  assert.match(entries[0], /^sample-[0-9a-f]{8}$/);
  const dir = path.join(parent, entries[0]);
  const state = path.join(dir, '.modern-editor', 'documents', hash(seed.rootFile));
  return { id: entries[0], file: path.join(dir, seed.rootFile), review: path.join(state, 'review.json'),
    journal: path.join(state, 'recovery', 'save.json') };
}

function saved(paper) {
  if (!fs.readFileSync(paper.file).equals(edited) || !fs.existsSync(paper.review) || fs.existsSync(paper.journal)) return false;
  const review = read(paper.review);
  return review.rootFile === seed.rootFile && review.sourceHash === hash(edited) &&
    JSON.stringify(review.comments.map(c => [c.id, c.decision])) === JSON.stringify(expectedDecisions) &&
    review.comments.every((c, i) => ['category', 'title', 'explanation', 'original', 'replacement', 'packages', 'messages', 'replyDraft']
      .every(key => JSON.stringify(c[key]) === JSON.stringify(seed.comments[i][key]))) &&
    review.comments[0].appliedText === comment.replacement;
}

async function testWindow(win) {
  const js = code => win.webContents.executeJavaScript(code);
  const wait = (label, test) => until(label, test, win);
  // Use the same public CodeMirror accessor as the editor's other desktop tests.
  await js(fs.readFileSync(path.join(__dirname, 'read-editor.js'), 'utf8'));
  const editorShows = text => js('window.pilotSource() === ' + JSON.stringify(text));
  const heading = title => js("document.querySelector('.comment-card h1')?.textContent === " + JSON.stringify(title));
  async function click(label, scope = 'body') {
    await wait('click ' + label, () => js(
      "((scope,label)=>{const b=Array.from(document.querySelectorAll(scope+' button')).find(e=>e.getClientRects().length && !e.disabled && !e.closest('[inert],[aria-busy=true]') && e.textContent.trim()===label); if (!b) return false; b.click(); return true;})(" +
      JSON.stringify(scope) + ',' + JSON.stringify(label) + ')'));
  }

  if (phase === 'save') {
    await wait('finish the empty-profile startup check', () => resumeFinished);
    await click('Try the working sample');
    await wait('load the original sample and its prepared comment', async () => await editorShows(source) && await heading(comment.title));
    const p = paper();
    report.paper = p.id;
    assert(fs.readFileSync(p.file).equals(original), 'New sample differs from its original bytes');
    mark('Opened the original sample and its prepared comment from a fresh profile');
    await click('Accept', '.review-decisions');
    await wait('apply the comment to the draft', async () => await editorShows(edited.toString('utf8')) &&
      await js("document.querySelector('.comment-card h1')?.textContent === " + JSON.stringify(seed.comments[1].title)));
    assert(fs.readFileSync(p.file).equals(original), 'Accept wrote to the source before Save');
    mark('Accepted the comment in the editor and verified the disk source was still byte-for-byte original');
    await click('Save');
    await wait('finish saving source, review and recovery journal', async () => saved(p) &&
      await js("document.querySelector('.routine-status')?.textContent === 'Saved'"));
    mark('Saved the exact edited bytes and all comment decisions');
  } else {
    await wait('automatically reopen the saved editor text', () => editorShows(edited.toString('utf8')));
    const p = paper();
    const first = read(path.join(work, 'save.json'));
    assert.equal(p.id, first.paper, 'Reopened a different sample');
    assert.equal(report.reviewAtStartupSha256, first.reviewAtQuitSha256, 'The saved review bytes changed between processes');
    assert.equal(read(path.join(runtime, 'last-project.json')).path, fs.realpathSync.native(p.file));
    assert(saved(p), 'Saved source or review differs after relaunch');
    mark('Reopened the same paper with its exact edited text and saved review');
    await wait('restore the pending selection and applied count', async () => await heading(seed.comments[1].title) &&
      await js("document.querySelector('footer')?.textContent.includes('4 open · 1 applied')"));
    await click('Details', '.review-nav');
    await click('History', '.review-nav');
    await wait('open comment History', () => js("document.querySelector('.review-nav .pane-title')?.textContent === 'History'"));
    // History includes pending comments. It preserves the selection, which
    // moved to the second comment when the first one was accepted.
    await click('‹', '.review-nav');
    await wait('show the accepted comment in History', async () => await heading(comment.title) &&
      await js("document.querySelector('.review-decisions button[aria-label=Accept]')?.disabled === true"));
    mark('Found the accepted comment in the reopened editor’s History');
    report.paper = p.id;
  }
  report.originalSha256 = hash(original);
  report.editedSha256 = hash(edited);
  report.decisions = expectedDecisions;
  currentStep = 'quit through the normal application close handler';
  app.once('will-quit', () => {
    report.reviewAtQuitSha256 = hash(fs.readFileSync(paper().review));
    report.complete = true;
    delete report.currentStep;
    mark('Normal application quit');
  });
  app.quit();
}

app.on('browser-window-created', (_event, win) => {
  if (started) return;
  started = true;
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, callback) => callback({ cancel: true }));
  win.webContents.once('render-process-gone', (_e, details) => fail(new Error('Renderer exited: ' + details.reason)));
  win.webContents.once('did-finish-load', () => { testWindow(win).catch(fail); });
});
try {
  const build = read(path.join(__dirname, 'build.json'));
  assert.equal(process.versions.electron, build.electron, 'Unexpected Electron runtime version');
  if (process.platform === 'win32') {
    assert.equal(process.arch, build.target, 'The runtime and pilot architectures differ');
    assert.equal(hash(fs.readFileSync(path.join(__dirname, 'dist', 'windows-storage', process.arch + '.exe'))),
      build.storageHelperSha256, 'The installed Windows storage helper differs from the build');
  }
  if (phase === 'reopen') {
    currentStep = 'read the saved review before the second launch';
    report.reviewAtStartupSha256 = hash(fs.readFileSync(paper().review));
  }
  record();
  require('./dist/main.cjs');
} catch (error) { fail(error); }
