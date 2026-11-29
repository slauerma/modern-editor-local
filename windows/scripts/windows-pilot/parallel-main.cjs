// Run two real editor windows in the controller's disposable loopback profile.
// Only ordinary UI actions send requests. The IPC observers retain per-paper
// request identities and check what the shipping renderer actually received.
const { app, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { channel } = require('node:diagnostics_channel');
const { setTimeout: delay } = require('node:timers/promises');
const { hash, read, write } = require('./live-data.cjs');

const work = process.env.ME_PARALLEL_WORK;
if (!work || !path.isAbsolute(work) || process.env.ME_LIVE_MODE !== 'loopback' ||
    process.env.ME_LIVE_WORK !== work || process.env.MODERN_EDITOR_RUNTIME_DIR !== path.join(work, 'runtime') ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(process.env.ME_LIVE_LOOPBACK_URL || ''))
  throw new Error('Use the offline parallel review launcher.');
const receipt = path.join(work, 'parallel-ui.json');
if (fs.existsSync(receipt)) throw new Error('Use a fresh parallel test folder.');
const report = { phase: 'parallel', platform: process.platform, architecture: process.arch, pid: process.pid,
  started: new Date().toISOString(), complete: false, quitObserved: false, checks: {}, step: 'setup' };
const record = () => write(receipt, report);
function check(v, reason) { if (!v) throw Object.assign(new Error(reason), { check: reason }); }
function step(name) { report.step = name; record(); }
function mark(name) { report.checks[name] = true; record(); }
let failed = false, quitting = false;
function stop(error) {
  if (failed) return;
  failed = true; report.failure = error?.check || report.step + '-failed';
  report.finished = new Date().toISOString(); record(); app.exit(1);
}
const files = { a: path.join(work, 'paper-a', 'manuscript.tex'), b: path.join(work, 'paper-b', 'manuscript.tex') };
let picked, closingA = false, spec, build;
const states = new Map(), windows = [], requests = new Map(), completions = new Map();
function state(id) { if (!states.has(id)) states.set(id, {}); return states.get(id); }
function diskMatches(key) { return fs.readFileSync(files[key]).equals(Buffer.from(spec[key].source)); }
const instructions = tag => 'Read the complete current-draft resource using references_read. Review the marked count sentence. ' + tag;
channel('modern-editor.codex-pilot').subscribe(e => {
  if (e?.event === 'complete') {
    if (completions.has(e.requestId)) return stop({check: 'duplicate-transport-completion'});
    completions.set(e.requestId, e);
  }
});
function proposal(key, c) {
  const f = spec[key];
  return c && c.title === f.title && c.original === f.original && c.replacement === f.replacement &&
    c.reviewedSourceHash === hash(f.source) && c.decision === 'open' && c.validity === 'current' &&
    Number.isInteger(c.from) && Number.isInteger(c.to) && c.from >= 0 && c.to > c.from && c.to <= f.source.length &&
    f.source.slice(c.from, c.to) === f.original;
}
function checkTransport(key, tag) {
  const r = requests.get(tag), done = completions.get(r.id);
  check(done?.provider === 'loopback' && done.authenticated === false && done.matchedFinal && done.policyVerified &&
    done.draftRead && done.draftHash === hash(spec[key].source) && done.purpose === 'review' && done.cliVersion === build.codex &&
    typeof done.threadId === 'string' && done.threadId.length && typeof done.turnId === 'string' && done.turnId.length,
    'uncorrelated-cli-completion');
  return done;
}

const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (name, handler) => {
  if (['setup:sign-in','codex:chat','build:compile','project:save'].includes(name))
    return register(name, () => stop({check:'unexpected-pilot-action'}));
  if (!['project:open','project:resume','codex:review','codex:cancel','window:close-ready'].includes(name))
    return register(name, handler);
  return register(name, async (event, ...args) => {
    const d = state(event.sender.id), p = args[0];
    let req;
    try {
      if (name === 'codex:review') {
        const tag = d.armed, key = d.key;
        check(tag && key && !requests.has(tag) && p?.projectId === d.project.id &&
          (tag === 'B_HOLD') === (key === 'b') && p.text === spec[key].source && p.from === 0 && p.to === p.text.length &&
          p.instructions === instructions(tag) && p.autoAddComments === true &&
          (!['A_STOP','A_CLOSE'].includes(tag) || p.conversationMode === 'continue') &&
          typeof p.requestId === 'string' && ![...requests.values()].some(other => other.id === p.requestId),
          'unexpected-review-request');
        req = { id:p.requestId, key, tag, pending:true }; requests.set(tag, req); d.armed = null;
      }
      if (name === 'codex:cancel' && d.key === 'a' && requests.get('A_STOP')?.pending && !closingA)
        d.stopIpc = true;
      if (name === 'window:close-ready' && closingA && d.key === 'a') d.closeAcknowledged = true;
      const result = await handler(event, ...args);
      if (name === 'project:resume') d.resumed = true;
      if ((name === 'project:open' || name === 'project:resume') && result?.id) {
        d.key = Object.keys(files).find(key => files[key] === result.path);
        check(d.key && result.text === spec[d.key].source, 'unexpected-opened-paper'); d.project = result;
      }
      if (req) {
        check(['A_SEED','B_HOLD'].includes(req.tag) && Array.isArray(result) && result.length === 1 &&
          proposal(req.key, result[0]), 'unexpected-paper-proposal');
        req.commentId = result[0].id; req.completed = true;
      }
      return result;
    } catch (e) {
      if (req && ['A_STOP','A_CLOSE'].includes(req.tag) && !e?.check) { req.rejected = true; throw e; }
      stop(e); throw e;
    } finally { if (req) req.pending = false; }
  });
};
async function until(test, ms = 90000) {
  const end = Date.now() + ms;
  while (!failed && Date.now() < end) {
    check(!marker('provider-failed'), 'local-provider-rejected');
    const answer = await test(); if (answer) return answer; await delay(80);
  }
  check(false, report.step + '-timeout');
}
const marker = name => fs.existsSync(path.join(work, name));
function view(w) {
  const evaluate = (fn, ...args) => w.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const click = (label, scope = 'body') => until(() => evaluate((label, scope) => {
    const target = [...document.querySelectorAll(scope + ' button, ' + scope + ' summary')].find(el =>
      el.getClientRects().length && !el.disabled && !el.closest('[inert]') &&
      [el.textContent.trim(), el.title, el.getAttribute('aria-label')].includes(label));
    if (target) target.click(); return !!target;
  }, label, scope));
  return { w, d: state(w.webContents.id), evaluate, click };
}
async function open(ui, key) {
  picked = files[key]; ui.w.webContents.send('menu:command', 'open');
  const w = await until(() => windows.find(w => !w.isDestroyed() && state(w.webContents.id).ready && state(w.webContents.id).key === key));
  const target = view(w); await until(() => target.evaluate(source => window.pilotSource() === source, spec[key].source)); return target;
}
async function start(ui, tag) {
  await ui.click('Review with Codex');
  await until(() => ui.evaluate(text => {
    const field = document.querySelector('textarea[aria-label="Instructions for this review"]');
    if (!field || !field.getClientRects().length || field.disabled) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field,text);
    field.dispatchEvent(new Event('input', {bubbles:true})); return true;
  }, instructions(tag)));
  await until(() => ui.evaluate(() => {
    const box = document.querySelector('.review-request .project-folder-access input');
    if (!box || box.disabled) return false;
    if (box.checked) { box.click(); return false; } return true;
  }));
  ui.d.armed = tag;
  await ui.click(['A_STOP','A_CLOSE'].includes(tag) ? 'Continue review' : 'Start review', '.review-request');
  await until(() => requests.has(tag));
}
async function showsOnly(ui, key) {
  const other = key === 'a' ? 'b' : 'a';
  await until(() => ui.evaluate((title, otherTitle) => {
    const headings = [...document.querySelectorAll('.comment-card h1')].map(el => el.textContent);
    return headings.includes(title) && !headings.includes(otherTitle);
  }, spec[key].title, spec[other].title));
}
function owners() {
  const base = path.join(work, 'runtime', 'review-conversations');
  return fs.readdirSync(base).filter(s => /^[a-f0-9]{64}$/.test(s)).map(owner => {
    const dir = path.join(base, owner), id = read(path.join(dir, 'active.json')).id;
    check(/^[a-f0-9-]{36}$/.test(id), 'invalid-conversation-id');
    const folder = path.join(dir,id), meta = read(path.join(folder,'conversation.json'));
    check(meta.id === id && hash(meta.owner) === owner, 'invalid-conversation-owner');
    const turns = fs.readdirSync(folder).filter(file => /^turn-[a-f0-9-]{36}\.json$/.test(file)).map(file => read(path.join(folder,file)));
    return {owner, meta, turns};
  });
}
function ownerFor(tag) {
  const matched = owners().filter(o => o.turns.some(t => t.originRequestId === requests.get(tag).id));
  check(matched.length === 1, 'missing-or-duplicate-conversation-owner'); return matched[0];
}
function requireTurns(key, list) {
  const record = ownerFor(list[0][0]);
  check(record.turns.length === list.length && list.every(([tag,status], index) => record.turns.some(t =>
    t.kind === 'review' && t.originRequestId === requests.get(tag).id && t.sourceHash === hash(spec[key].source) &&
    t.status === status && t.sequence === index)), 'paper-conversation-turns-mismatch');
  return record;
}
function checkBatch(key, tag) {
  const dir = path.join(path.dirname(files[key]), '.modern-editor','documents',hash('manuscript.tex'),'reviews');
  const batches = fs.readdirSync(dir).filter(f => /^codex-batch-[a-f0-9-]{36}\.json$/.test(f)).map(f => read(path.join(dir,f)));
  const r = requests.get(tag);
  check(batches.length === 1 && batches[0].originRequestId === r.id && batches[0].sourceHash === hash(spec[key].source) &&
    batches[0].comments.length === 1 && batches[0].comments[0].id === r.commentId && proposal(key,batches[0].comments[0]),
    'proposal-archived-under-wrong-paper');
}

async function run(first) {
  const initial = view(first);
  await until(() => initial.d.resumed); check(!initial.d.project, 'profile-not-empty');
  step('open-two-papers'); const a = await open(initial, 'a'), b = await open(a, 'b');
  check(a.w !== b.w && a.d.project.id !== b.d.project.id, 'shared-window-or-project'); mark('twoDistinctWindows');
  step('seed-review-a'); await start(a, 'A_SEED'); await until(() => requests.get('A_SEED').completed); await showsOnly(a,'a');
  const seed = checkTransport('a','A_SEED'), originalOwner = ownerFor('A_SEED');
  check(originalOwner.meta.threadId === seed.threadId, 'seed-thread-not-persisted'); checkBatch('a','A_SEED');
  step('hold-review-b'); await start(b,'B_HOLD'); await until(() => marker('provider-ready-B'));
  step('continue-and-stop-a'); await start(a,'A_STOP'); await until(() => marker('provider-ready-A_STOP'));
  check(requests.get('B_HOLD').pending && requests.get('A_STOP').pending, 'reviews-did-not-overlap'); mark('parallelReviews');
  const sameThread = tag => {
    const actual = ownerFor(tag);
    check(actual.owner === originalOwner.owner && actual.meta.id === originalOwner.meta.id &&
      actual.meta.threadId === seed.threadId, 'continue-used-different-thread');
  };
  sameThread('A_STOP'); await a.click('Review progress and controls'); await a.click('Stop review','.review-progress-menu');
  await until(() => a.d.stopIpc && requests.get('A_STOP').rejected && marker('provider-aborted-A_STOP'));
  check(requests.get('B_HOLD').pending && !b.w.isDestroyed(), 'stop-cancelled-paper-b'); mark('stopCancelledOnlyA');
  step('continue-a-after-stop'); await start(a,'A_CLOSE'); await until(() => marker('provider-ready-A_CLOSE'));
  sameThread('A_CLOSE'); mark('continuedSameAConversation');
  check(requests.get('B_HOLD').pending && requests.get('A_CLOSE').pending, 'close-without-two-active-requests');
  step('close-paper-a'); closingA = true;
  let closed = false;
  a.w.once('closed', () => { closed = true; }); a.w.close();
  await until(() => closed);
  await until(() => a.d.closeAcknowledged && requests.get('A_CLOSE').rejected && marker('provider-aborted-A_CLOSE'));
  check(!b.w.isDestroyed() && requests.get('B_HOLD').pending, 'paper-b-not-active-after-close'); mark('closeCancelledOnlyA');
  fs.writeFileSync(path.join(work,'ui-closed-A'), 'closed', {flag:'wx',mode:0o600});
  step('verify-paper-b'); await until(() => requests.get('B_HOLD').completed); await showsOnly(b,'b');
  const second = checkTransport('b','B_HOLD');
  const endA = requireTurns('a', [['A_SEED','complete'],['A_STOP','stopped'],['A_CLOSE','stopped']]);
  const endB = requireTurns('b', [['B_HOLD','complete']]);
  check(owners().length === 2 && endA.owner !== endB.owner && endA.meta.id !== endB.meta.id &&
    seed.threadId !== second.threadId && endB.meta.threadId === second.threadId && endA.meta.threadId === seed.threadId,
    'paper-owner-or-cli-thread-crossed'); mark('distinctPaperOwners');
  checkBatch('a','A_SEED'); checkBatch('b','B_HOLD');
  check(completions.size === 2 && requests.size === 4 && requests.get('A_SEED').commentId !== requests.get('B_HOLD').commentId,
    'unexpected-result-delivery'); mark('bDeliveredOnlyToB');
  check(diskMatches('a') && diskMatches('b'), 'source-changed'); mark('paperSourcesUnchanged');
  report.cliVersion = build.codex; report.completedRequests = 2; report.stoppedRequests = 2;
  step('normal-quit'); quitting = true;
  app.once('will-quit', () => { report.complete = true; report.quitObserved = true; report.finished = new Date().toISOString(); record(); });
  app.quit();
}
try {
  record(); spec = read(path.join(work,'parallel-fixtures.json')); build = read(path.join(__dirname,'build.json'));
  check(['a','b'].every(key => diskMatches(key) && spec[key].source.includes(spec[key].original)) &&
    spec.a.source !== spec.b.source && spec.a.title !== spec.b.title, 'invalid-fixtures');
  check(process.versions.electron === build.electron && (process.platform !== 'win32' || build.target === process.arch), 'unsupported-engine');
  dialog.showOpenDialog = async (_win,opt) => {
    check(picked && opt?.title === 'Open a LaTeX or text document', 'unexpected-dialog'); const file=picked; picked=null;
    return {canceled:false,filePaths:[file]};
  };
  dialog.showErrorBox = () => stop({check:'editor-error-dialog'});
  if (process.platform === 'darwin') { app.once('ready', () => app.setActivationPolicy('prohibited')); app.focus = () => {}; }
  app.on('browser-window-created', (_e,w) => {
    if (process.platform === 'darwin') {
      w.setFocusable(false); w.hide(); w.show=()=>{}; w.focus=()=>{}; w.webContents.setBackgroundThrottling(false);
    }
    windows.push(w);
    w.webContents.once('render-process-gone', () => { if (!quitting) stop({check:'renderer-exited'}); });
    w.webContents.once('did-finish-load', async () => {
      try {
        await w.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname,'read-editor.js'),'utf8'));
        state(w.webContents.id).ready = true; if (windows[0] === w) await run(w);
      } catch(e) { stop(e); }
    });
  });
  step('editor-startup'); require('./dist/main.cjs');
} catch (e) { stop(e); }
