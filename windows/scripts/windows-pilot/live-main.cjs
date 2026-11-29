const { app, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const dc = require('node:diagnostics_channel');
const { setTimeout: delay } = require('node:timers/promises');
const { hash, read, write, fixtures, anchorMatches, answerMatches, reviewInstructions, chatQuestion, pilotSaveAttempt } = require('./live-data.cjs');

const work = process.env.ME_LIVE_WORK;
const phase = process.env.ME_LIVE_PHASE;
const mode = process.env.ME_LIVE_MODE;
if (!work || !path.isAbsolute(work) || !['review', 'chat', 'verify'].includes(phase) ||
    !['hosted', 'loopback'].includes(mode) || (mode === 'hosted' && process.platform !== 'win32') ||
    process.env.MODERN_EDITOR_RUNTIME_DIR !== path.join(work, 'runtime')) throw new Error('Start the pilot using its launcher.');

// The Mac rehearsal uses its own hidden windows. Preserve the production preload,
// sandbox, project ownership and renderer. Nothing targets an existing desktop window.
function hideMacRehearsal() {
  if (process.platform !== 'darwin' || mode !== 'loopback') return;
  app.once('ready', () => app.setActivationPolicy('prohibited'));
  app.focus = () => {};
  app.on('browser-window-created', (_event, win) => {
    win.setFocusable(false); win.hide();
    win.show = () => {}; win.focus = () => {};
    win.webContents.setBackgroundThrottling(false);
  });
}

const spec = read(path.join(work, 'fixture.json'));
const f = fixtures(work, spec);
const build = read(path.join(__dirname, 'build.json'));
const receipt = path.join(work, phase + '.json');
const report = { phase, mode, platform: process.platform, architecture: process.arch, pid: process.pid,
  electron: process.versions.electron, started: new Date().toISOString(), complete: false, quitObserved: false, checkpoints: [] };
let failure = false, expectedQuit = false;
let context = 'startup';
const record = () => write(receipt, report);
function check(value, reason) {
  if (!value) throw Object.assign(new Error(reason), { pilotCode: reason });
}
function fail(error) {
  if (failure) return;
  failure = true;
  report.failure = error?.pilotCode || context + '-error';
  if (mode === 'loopback' && process.platform === 'darwin' && !error?.pilotCode) {
    const frame = String(error?.stack || '').split('\n').map(line => line.match(/(live-main\.cjs|main\.cjs):(\d+):\d+/)).find(Boolean);
    if (frame) report.driverFrame = frame[1] + ':' + frame[2];
    if (error?.code === 'MODULE_NOT_FOUND') report.missingModule = true;
  }
  report.finished = new Date().toISOString(); record();
  app.exit(1);
}
function step(message, area) { context = area; report.step = message; record(); }
function mark(name) { report.checkpoints.push(name); record(); }
const checkDisk = (file, text) => fs.readFileSync(file).equals(Buffer.from(text));
const archives = () => fs.readdirSync(path.join(f.state, 'reviews')).filter(n => /^codex-batch-[a-f0-9-]{36}\.json$/.test(n))
  .map(n => read(path.join(f.state, 'reviews', n)));
function decisions() { return read(f.review).comments.map(c => [c.id, c.decision, c.appliedText]); }
function savedApplied(id, replacement) {
  if (!fs.existsSync(f.review) || !checkDisk(f.paper, f.corrected)) return false;
  const review = read(f.review);
  return review.sourceHash === hash(f.corrected) && review.rootFile === f.name &&
    review.comments.length === 1 && review.comments[0].id === id &&
    review.comments[0].decision === 'applied' && review.comments[0].appliedText === replacement &&
    !fs.existsSync(path.join(f.state, 'recovery', 'save.json'));
}
function savedExchange(id, ownerSha256) {
  const dir = path.join(work, 'runtime', 'help-chats');
  if (!/^[a-f0-9]{64}$/.test(ownerSha256)) return null;
  const file = path.join(dir, ownerSha256 + '.json');
  if (!fs.existsSync(file)) return null;
  const r = read(file);
  return typeof r.owner === 'string' && hash(r.owner) === ownerSha256 && r.turns?.length === 1 && r.turns[0].id === id ? r.turns[0] : null;
}
function recordReviewOwner(requestId) {
  const root = path.join(work, 'runtime', 'review-conversations');
  const owners = fs.readdirSync(root).filter(s => /^[a-f0-9]{64}$/.test(s));
  check(owners.length === 1, 'unknown-review-owner');
  const owner = owners[0], base = path.join(root, owner);
  const active = read(path.join(base, 'active.json')).id;
  check(typeof active === 'string' && /^[a-f0-9-]{36}$/.test(active), 'missing-fresh-review-conversation');
  const directory = path.join(base, active), meta = read(path.join(directory, 'conversation.json'));
  const turns = fs.readdirSync(directory).filter(n => /^turn-[a-f0-9-]{36}\.json$/.test(n)).map(n => read(path.join(directory, n)));
  check(hash(meta.owner) === owner && meta.id === active && hash(meta.threadId) === report.transport.threadSha256 &&
    turns.length === 1 && turns[0].kind === 'review' && turns[0].status === 'complete' &&
    turns[0].originRequestId === requestId && turns[0].sourceHash === hash(f.original), 'mismatched-review-owner-or-conversation');
  report.ownerSha256 = owner; report.conversationSha256 = hash(active);
}
const prior = name => read(path.join(work, name + '.json'));
const state = new Map();
function windowData(id) {
  if (!state.has(id)) state.set(id, {});
  return state.get(id);
}
const diag = [];
dc.channel('modern-editor.codex-pilot').subscribe(event => {
  if (event?.event === 'complete') diag.push(event);
  if (event?.event === 'stage' && typeof event.requestId === 'string' &&
      ['provider','account','policy','request','response'].includes(event.stage)) {
    report.transportStage = event.stage; record();
  }
});
function correlated(requestId, purpose, expectedText) {
  const matching = diag.filter(e => e.requestId === requestId && e.purpose === purpose);
  check(matching.length === 1, 'missing-correlated-final');
  const e = matching[0];
  check(e.provider === mode && (mode !== 'hosted' || e.authenticated === true), 'provider-or-account-unverified');
  check(e.policyVerified === true && e.matchedFinal === true && e.draftRead === true && e.draftHash === hash(expectedText),
    'policy-response-or-draft-read-unverified');
  check(typeof e.model === 'string' && /^[a-zA-Z0-9._:-]{1,100}$/.test(e.model) &&
    typeof e.cliVersion === 'string' && e.cliVersion === build.codex &&
    typeof e.turnId === 'string' && e.turnId.length && typeof e.threadId === 'string' && e.threadId.length, 'missing-request-identifiers');
  report.transport = { purpose, provider: e.provider, chatGptAccountVerified: e.authenticated === true,
    model: e.model, cliVersion: e.cliVersion, requestSha256: hash(requestId), threadSha256: hash(e.threadId),
    turnSha256: hash(e.turnId), policyVerified: true, matchedFinal: true, draftRead: true, draftSha256: e.draftHash };
  record();
}
const register = ipcMain.handle.bind(ipcMain);
const observed = new Set(['project:open','project:resume','setup:sign-in','codex:review','chat:preview','codex:chat','chat:state','project:save']);
ipcMain.handle = (channel, handler) => register(channel, !observed.has(channel) ? handler : async (event, ...args) => {
  const data = windowData(event.sender.id);
  const input = args[0];
  let save;
  try {
    if (channel === 'setup:sign-in') check(mode === 'hosted' && phase === 'review' && !data.signInAttempt &&
      input?.codexSource === 'managed', 'unexpected-sign-in');
    if (channel === 'setup:sign-in') data.signInAttempt = true;
    if (channel === 'codex:review') {
      check(phase === 'review' && data.project?.path === f.paper && !data.reviewInput &&
        (mode !== 'hosted' || data.signedIn) && data.project.id === input?.projectId &&
        input.text === f.original && input.instructions === reviewInstructions &&
        input.from === 0 && input.to === f.original.length && input.autoAddComments === true &&
        typeof input.requestId === 'string', 'unexpected-review-input');
      data.reviewInput = input;
    }
    if (channel === 'chat:preview') {
      check(phase === 'chat' && data.project?.path === f.paper && data.project.id === input?.projectId, 'unexpected-chat-paper');
      check(input.message === chatQuestion, 'unexpected-chat-question');
      check(input.paper === 'draft' && input.source === f.unsaved, 'unexpected-chat-draft');
      report.chatContext = { paper: true, currentComment: !!input.includeComment, diagnostics: !!input.includeDiagnostics,
        references: !!input.includeReferences, screenshotCount: input.images?.length || 0, suggestEdits: !!input.action }; record();
      check(!input.includeComment && !input.includeDiagnostics && input.includeReferences && !input.images?.length &&
        !input.action, 'unexpected-chat-context-options');
    }
    if (channel === 'codex:chat') {
      check(phase === 'chat' && !data.chatStarted && data.project?.id === input?.projectId &&
        input.previewId === data.previewId && checkDisk(f.paper, f.corrected), 'unexpected-paper-chat-request');
      data.chatStarted = true;
    }
    if (channel === 'project:save') {
      report.saves ??= { attempts: 0, acknowledged: 0, repeats: 0 };
      report.saves.attempts++; record();
      save = pilotSaveAttempt(phase, f, data, input, report, fs.readFileSync(f.paper));
      data.saving = true;
    }
    const result = await handler(event, ...args);
    if (channel === 'project:resume') data.resumed = true;
    if (channel === 'project:open' || channel === 'project:resume') {
      if (result?.id) {
        check([f.paper, f.second].includes(result.path), 'unexpected-document');
        data.project = result;
      }
    }
    if (channel === 'setup:sign-in') data.signedIn = true;
    if (channel === 'codex:review') data.comments = result;
    if (channel === 'chat:preview') data.previewId = result.id;
    if (channel === 'codex:chat') data.answer = result;
    if (save) {
      check(checkDisk(f.paper, input.text), 'save-acknowledgement-disk-mismatch');
      data.acknowledgedSave = save.key; data.saved = true;
      report.saves.acknowledged++; if (save.repeated) report.saves.repeats++; record();
    }
    if (channel === 'chat:state') data.chatState = { paperId: input.projectId, ...result };
    return result;
  } catch (error) {
    if (error?.pilotCode || ['setup:sign-in','codex:review','codex:chat','project:save','chat:preview'].includes(channel)) {
      // Only a fixed failure category enters the receipt. CLI errors can contain account details.
      const code = error?.pilotCode || (channel === 'setup:sign-in' ? 'sign-in-cancelled-or-failed' :
        channel === 'project:save' ? 'save-failed' : 'request-failed-at-' + (report.transportStage || 'editor'));
      fail({ pilotCode: code });
    }
    throw error;
  } finally { if (save) data.saving = false; }
});
let chosen = null;
dialog.showOpenDialog = async (_win, options) => {
  check(chosen && options?.title === 'Open a LaTeX or text document', 'unexpected-file-picker');
  const file = chosen; chosen = null;
  return { canceled: false, filePaths: [file] };
};
dialog.showErrorBox = () => fail({ pilotCode: 'editor-error-dialog' });
const windows = [];
app.on('browser-window-created', (_event, win) => {
  windows.push(win);
  win.webContents.once('render-process-gone', () => { if (!expectedQuit) fail({ pilotCode: 'renderer-exited' }); });
  win.webContents.once('did-finish-load', async () => {
    try {
      await win.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, 'read-editor.js'), 'utf8'));
      windowData(win.webContents.id).ready = true;
      if (win === windows[0]) await execute(win);
    } catch (err) { fail(err); }
  });
});
async function until(probe, duration = 30_000) {
  const end = Date.now() + duration;
  while (Date.now() < end) {
    if (failure) throw new Error('Phase ended');
    const value = await probe();
    if (value) return value;
    await delay(100);
  }
  check(false, context + '-timeout');
}
function view(win) {
  const js = code => win.webContents.executeJavaScript(code);
  const evaluate = (fn, ...args) => js('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const source = text => evaluate(expected => typeof window.pilotSource === 'function' && window.pilotSource() === expected, text);
  const button = (label, scope = 'body', click = false) => evaluate((label, scope, click) => {
    const b = [...document.querySelectorAll(scope + ' button')].find(e => e.getClientRects().length && !e.disabled &&
      !e.closest('[inert]') && [e.textContent.trim(), e.getAttribute('aria-label'), e.title].includes(label));
    if (b && click) b.click();
    return !!b;
  }, label, scope, click);
  const click = (label, scope) => until(() => button(label, scope, true));
  const fill = (selector, text) => until(() => evaluate((selector, text) => {
    const e = document.querySelector(selector);
    if (!e || !e.getClientRects().length || e.disabled) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, text);
    e.dispatchEvent(new Event('input', { bubbles: true })); return true;
  }, selector, text));
  const guide = async (message, area) => {
    step(message, area);
    await evaluate(message => {
      let banner = document.getElementById('pilot-instructions');
      if (!banner) {
        banner = document.createElement('aside'); banner.id = 'pilot-instructions';
        Object.assign(banner.style, { position: 'fixed', top: '0', left: '50%', transform: 'translateX(-50%)',
          zIndex: '2147483647', maxWidth: '78vw', padding: '4px 12px', borderRadius: '0 0 6px 6px',
          background: '#173d36', color: '#fff', font: 'bold 13px/1.4 system-ui', pointerEvents: 'none' });
        document.body.appendChild(banner);
      }
      banner.textContent = 'Windows Codex pilot · ' + message;
    }, message);
  };
  return { js, evaluate, source, button, click, fill, guide, data: windowData(win.webContents.id), menu: c => win.webContents.send('menu:command', c) };
}
const human = mode === 'hosted' ? 10 * 60_000 : 90_000;
const modelWait = mode === 'hosted' ? 14 * 60_000 : 150_000;
async function action(ui, label, scope, message, area) {
  await until(() => ui.button(label, scope));
  await ui.guide(message, area);
  if (mode === 'loopback') await ui.click(label, scope);
}
async function showChat(ui) {
  const open = () => ui.evaluate(() => !!document.querySelector('.help-chat-drawer:not([hidden])')?.getClientRects().length);
  if (!await open()) await ui.click('Codex Side Chat');
  await until(open);
}
async function reviewPhase(ui) {
  check(!ui.data.project && checkDisk(f.paper, f.original), 'nonempty-review-profile');
  chosen = f.paper; ui.menu('open');
  await until(async () => ui.data.project?.path === f.paper && await ui.source(f.original));
  mark('Opened fresh disposable manuscript');
  if (mode === 'hosted') {
    ui.menu('settings');
    await until(() => ui.button('Sign in for ME…'));
    await ui.guide('Click Sign in for ME… and finish ChatGPT sign-in in the Windows browser. Return to the editor.', 'sign-in');
    await until(() => ui.data.signedIn, human);
    await ui.click('Close', '[aria-labelledby="editor-settings-title"]');
    report.browserSignInCompleted = true; mark('Managed CLI browser sign-in completed');
  }
  await ui.click('Review with Codex');
  await ui.fill('textarea[aria-label="Instructions for this review"]', reviewInstructions);
  await until(() => ui.evaluate(() => {
    const b = document.querySelector('.review-request .project-folder-access input');
    if (!b || b.disabled) return false;
    if (b.checked) { b.click(); return false; }
    return true;
  }));
  check(await ui.evaluate(() => document.querySelector('[aria-label="Review scope"]')?.value === 'document'), 'unexpected-review-scope');
  await action(ui, 'Start review', '.review-request', 'Click Start review to send the prepared arithmetic check.', 'review-start');
  await until(() => ui.data.reviewInput, human);
  await ui.guide('Waiting for the review. Leave the suggestion open until prompted.', 'review-output');
  const comments = await until(() => ui.data.comments, modelWait);
  correlated(ui.data.reviewInput.requestId, 'review', f.original);
  recordReviewOwner(ui.data.reviewInput.requestId);
  check(comments.length === 1 && anchorMatches(f, comments[0]), 'review-did-not-correct-only-the-total');
  const c = comments[0];
  check(archives().some(batch => batch.originRequestId === ui.data.reviewInput.requestId && batch.rootFile === f.name &&
    batch.sourceHash === hash(f.original) && batch.comments.some(item => item.id === c.id && anchorMatches(f, item))), 'review-batch-not-correlated');
  await until(() => ui.evaluate(title => document.querySelector('.comment-card h1')?.textContent === title, c.title));
  check(checkDisk(f.paper, f.original), 'source-changed-before-accept');
  ui.data.proposal = true;
  report.proposalId = c.id;
  report.originalAnchorSha256 = hash(c.original); report.replacementSha256 = hash(c.replacement);
  mark('Validated the retained request, exact source anchor and displayed proposal');
  await action(ui, 'Accept', '.review-decisions', 'The proposed edit corrects only the total. Click Accept.', 'accept');
  await until(() => ui.source(f.corrected), human);
  check(ui.data.saved || checkDisk(f.paper, f.original), 'accept-wrote-the-source-before-save');
  await action(ui, 'Save', 'body', 'Click Save to write the accepted correction. The pilot will close and reopen the editor.', 'save');
  await until(() => ui.data.saved && savedApplied(c.id, c.replacement), human);
  report.savedSourceSha256 = hash(fs.readFileSync(f.paper));
  report.decisionsSha256 = hash(JSON.stringify(decisions()));
  mark('Saved the exact corrected source and the applied decision');
}
async function chatPhase(ui) {
  const before = prior('review');
  const p = ui.data.project;
  check(p?.path === f.paper && p.text === f.corrected && p.review.comments.length === 1 &&
    p.review.comments[0].id === before.proposalId && p.review.comments[0].decision === 'applied' &&
    hash(p.review.comments[0].appliedText) === before.replacementSha256 &&
    hash(JSON.stringify(decisions())) === before.decisionsSha256 && checkDisk(f.paper, f.corrected), 'applied-review-not-restored');
  await until(() => ui.source(f.corrected));
  await ui.click('Details', '.review-nav'); await ui.click('History', '.review-nav');
  await until(() => ui.evaluate(title => document.querySelector('.review-nav .pane-title')?.textContent === 'History' &&
    document.querySelector('.comment-card h1')?.textContent === title &&
    document.querySelector('.review-decisions button[aria-label="Accept"]')?.disabled === true, p.review.comments[0].title));
  report.reopenedReview = true; mark('Reopened the saved correction and its applied proposal in a fresh editor process');
  const offset = f.corrected.indexOf(spec.codeA);
  await ui.evaluate((offset, length, code) => window.pilotReplaceSource(offset, offset + length, code), offset, spec.codeA.length, spec.codeB);
  await until(() => ui.source(f.unsaved));
  check(checkDisk(f.paper, f.corrected), 'test-code-was-saved');
  await showChat(ui);
  await until(() => ui.data.chatState?.paperId === p.id);
  check(ui.data.chatState.turns.length === 0, 'unexpected-prior-chat');
  await until(() => ui.evaluate(() => {
    const options = document.querySelector('.help-chat-drawer:not([hidden]) .chat-context-options');
    if (!options) return false;
    let count = 0;
    for (const label of options.querySelectorAll('label')) {
      const cb = label.querySelector('input[type="checkbox"]');
      if (!cb) continue;
      const off = label.textContent.includes('Current comment') || label.textContent.includes('Latest error');
      const on = label.textContent.includes('Read full draft');
      if (!on && !off) continue;
      if (cb.disabled) return false;
      if (cb.checked !== on) { cb.click(); return false; }
      count++;
    }
    return count === 3;
  }));
  await ui.fill('.help-chat-drawer:not([hidden]) textarea[aria-label="Message to Codex Side Chat"]', chatQuestion);
  await action(ui, 'Ask Codex', '.help-chat-drawer:not([hidden])', 'Click Ask Codex. The new batch code is still unsaved.', 'chat-start');
  await until(() => ui.data.chatStarted, human);
  await ui.guide('Waiting for the answer about the unsaved manuscript. Leave the source unsaved.', 'chat-output');
  const turn = await until(() => ui.data.answer, modelWait);
  correlated(turn.id, 'help', f.unsaved);
  check(report.transport.requestSha256 !== before.transport.requestSha256 &&
    report.transport.turnSha256 !== before.transport.turnSha256, 'chat-reused-review-request-or-turn');
  check(turn.status === 'complete' && turn.sourceHash === hash(f.unsaved) && turn.message === chatQuestion &&
    answerMatches(spec, turn.reply), 'chat-did-not-answer-from-unsaved-draft');
  await until(() => ui.evaluate(code => document.querySelector('.chat-turn .chat-answer')?.innerText.includes(code), spec.codeB));
  const saved = savedExchange(turn.id, before.ownerSha256);
  check(saved?.status === 'complete' && saved.message === turn.message && saved.reply === turn.reply && saved.sourceHash === turn.sourceHash,
    'chat-not-saved');
  check(checkDisk(f.paper, f.corrected) && await ui.source(f.unsaved) &&
    hash(JSON.stringify(decisions())) === before.decisionsSha256, 'chat-altered-source-or-decisions');
  report.chatTurnId = turn.id; report.questionSha256 = hash(turn.message); report.replySha256 = hash(turn.reply);
  report.ownerSha256 = before.ownerSha256; report.unsavedDraftSha256 = hash(f.unsaved);
  mark('Verified the displayed and stored answer, unchanged disk bytes and decisions');
  ui.data.answerValidated = true;
  await ui.click('Close Codex Side Chat', '.help-chat-drawer:not([hidden])');
  await action(ui, 'Save', 'body', 'The answer matched the unsaved batch code. Click Save to keep that code, then the pilot will reopen the paper.', 'chat-save');
  await until(() => ui.data.saved && checkDisk(f.paper, f.unsaved) && read(f.review).sourceHash === hash(f.unsaved) &&
    hash(JSON.stringify(decisions())) === before.decisionsSha256 && !fs.existsSync(path.join(f.state, 'recovery', 'save.json')), human);
  report.savedSourceSha256 = hash(fs.readFileSync(f.paper)); mark('Explicit Save wrote the batch-code change after the answer');
}
async function verifyPhase(ui) {
  const review = prior('review'), chat = prior('chat');
  check(ui.data.project?.path === f.paper && ui.data.project.text === f.unsaved &&
    checkDisk(f.paper, f.unsaved) && chat.savedSourceSha256 === hash(f.unsaved) &&
    hash(JSON.stringify(decisions())) === review.decisionsSha256, 'review-persistence-after-chat');
  await until(() => ui.source(f.unsaved));
  await showChat(ui);
  const restored = await until(() => ui.data.chatState?.paperId === ui.data.project.id && ui.data.chatState);
  check(!restored.needsSave && restored.turns.length === 1, 'saved-chat-not-restored');
  const turn = restored.turns[0], disk = savedExchange(chat.chatTurnId, review.ownerSha256);
  check(turn.id === chat.chatTurnId && turn.status === 'complete' && turn.sourceHash === hash(f.unsaved) &&
    hash(turn.message) === chat.questionSha256 && hash(turn.reply) === chat.replySha256 &&
    disk?.id === turn.id && disk.reply === turn.reply && answerMatches(spec, turn.reply), 'restored-chat-mismatch');
  await until(() => ui.evaluate((question, code) => document.querySelector('.chat-turn .chat-question p')?.textContent === question &&
    document.querySelector('.chat-turn .chat-answer')?.innerText.includes(code), chatQuestion, spec.codeB));
  mark('Reopened the identical completed conversation from paper A in a third process');
  chosen = f.second; ui.menu('open');
  const secondWin = await until(() => windows.find(w => {
    if (w.isDestroyed()) return false;
    const d = windowData(w.webContents.id); return d.ready && d.project?.path === f.second;
  }));
  const other = view(secondWin);
  check(other.data.project.id !== ui.data.project.id && checkDisk(f.second, f.other), 'second-paper-identity-not-distinct');
  await until(() => other.source(f.other)); await showChat(other);
  const empty = await until(() => other.data.chatState?.paperId === other.data.project.id && other.data.chatState);
  check(!empty.needsSave && empty.turns.length === 0 && await other.evaluate(() => document.querySelectorAll('.chat-turn').length === 0), 'chat-leaked-to-second-paper');
  check(checkDisk(f.paper, f.unsaved) && savedExchange(turn.id, review.ownerSha256)?.reply === turn.reply, 'original-paper-altered');
  report.reopenedSourceSha256 = hash(fs.readFileSync(f.paper)); report.paperIsolation = true; mark('The same-named paper B displayed an empty paper chat');
}
async function execute(win) {
  const ui = view(win);
  await until(() => ui.data.resumed);
  const start = { review: reviewPhase, chat: chatPhase, verify: verifyPhase };
  step('Checking ' + phase + ' in a new editor process.', phase);
  await start[phase](ui);
  step('Closing through the normal editor quit handler.', 'shutdown'); expectedQuit = true;
  app.once('will-quit', () => {
    report.complete = true; report.quitObserved = true; report.finished = new Date().toISOString(); record();
  });
  app.quit();
}
try {
  check(process.versions.electron === build.electron && (process.platform !== 'win32' || process.arch === build.target), 'runtime-build-mismatch');
  record(); context = 'hidden-rehearsal'; hideMacRehearsal(); context = 'editor-startup'; require('./dist/main.cjs');
} catch (error) { fail(error); }
