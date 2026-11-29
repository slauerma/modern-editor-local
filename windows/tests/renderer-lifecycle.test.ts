import { defaultReviewSettings } from '../src/shared/codex-options.ts';
import { defaultEditPreferences } from '../src/shared/paper-guidance.ts';
import * as previewTools from '../src/shared/proposal-preview.ts';
import { documentMode, documentModeNotice } from '../src/shared/document-mode.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
import { EditorState, StateEffect, Transaction } from '@codemirror/state';
import { undo, redo, undoDepth, redoDepth, defaultKeymap, historyKeymap, isolateHistory } from '@codemirror/commands';
import { JSON_FILE_LIMIT } from '../src/shared/persistence.ts';
import { commentSchema, bufferSchema, defaultWorkspace, workspaceSchema } from '../src/shared/contracts.ts';
import * as reviewTools from '../src/shared/review.ts';
import * as stateTools from '../src/renderer/editor-state.ts';
import { RecoveryWriter } from '../src/renderer/recovery-writer.ts';
import { WorkGate } from '../src/renderer/work-gate.ts';
import { NavigationHistory } from '../src/renderer/navigation-history.ts';
import { LatestTask } from '../src/renderer/workspace-state.ts';
import { SectionReview } from '../src/shared/section-review.ts';
import * as contextTools from '../src/shared/codex-context.ts';
import { attachmentPromptContext } from '../src/shared/attachments.ts';
import * as acceptanceTools from '../src/shared/acceptance.ts';
import * as preambleTools from '../src/shared/fragment-preamble.ts';
import { pdfReviewPlan } from '../src/renderer/pdf-review-plan.ts';

// Exercise the actual App function bodies and its actual transaction filter with
// real CodeMirror/Zod, replacing only DOM painting and the narrow IPC boundary.
const source = await fs.readFile('src/renderer/App.tsx', 'utf8');
const syntax = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ['previewSuggestion', 'leavePreview', 'input', 'validateTransaction', 'dispatchTransactions', 'returnToSource', 'flush', 'captureWorkspace', 'flushWorkspace', 'patch', 'compile', 'applyDespiteWarnings', 'acceptAll', 'buildAssistance', 'cancelCompilation', 'acceptWithoutCompile', 'doHistory', 'discuss', 'appendReview', 'addAuthorComment', 'close', 'prepareProjectCleanup', 'cancelProjectCleanup', 'saveSource', 'save', 'open', 'load', 'addPreambleAndCompile', 'cancelPreamble', 'cancelPdfNavigation', 'stopPendingPdfNavigation', 'toggleComparison', 'showInPdf', 'navigatePdf', 'clearBuilds', 'decidePdfReview', 'savePdfSnapshot', 'openWorkspacePdf', 'showLatexFromPdf', 'saveRejectionReason'];
const extracted: string[] = []; let filter = '', bindings = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')) extracted.push(node.getText(syntax));
  if (ts.isCallExpression(node) && node.expression.getText(syntax) === 'EditorState.transactionFilter.of') filter = node.getText(syntax);
  if (ts.isCallExpression(node) && node.expression.getText(syntax) === 'keymap.of') bindings = node.arguments[0].getText(syntax);
  ts.forEachChild(node, visit);
}
visit(syntax); assert.equal(extracted.length, names.length); assert(filter);
const javascript = ts.transpileModule(extracted.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const install = new Function('scope', `with(scope){ ${javascript}; return {${names.join(',')}}; }`);
const makeFilter = new Function('scope', `with(scope){ return ${ts.transpileModule(filter, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; }`);
const makeBindings = new Function('scope', `with(scope){ return ${ts.transpileModule(bindings, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; }`);
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const turns = async () => { for (let n = 0; n < 16; n++) await Promise.resolve(); };
const quote = 'The allocation is monotone.';

function fixture(text = quote) {
  const c = reviewTools.adoptComment(text, commentSchema.parse({ id: 'c1', title: 'Clarity', explanation: 'Clarify.', original: quote, replacement: 'The allocation is increasing.', replyDraft: 'Please explain.' }));
  const review = { schemaVersion: 1, rootFile: 'main.tex', sourceHash: '', activeId: c.id, comments: [c], updatedAt: '2026-09-08' };
  const p = { id: 'p1', name: 'main.tex', text, review, recovered: false, notices: [], engine: 'pdflatex' };
  const states: Record<string, any> = { errors: [], writes: [], events: [], validations: [], build: null };
  const gate = new WorkGate();
  const editor = { state: stateTools.initialState(text, [c]), destroyed: false, destroy() { this.destroyed = true; },
    update(transactions: readonly Transaction[]) { for (const tr of transactions) { tr.state.field(stateTools.commentsField); editor.state = tr.state; } },
    dispatch(value: any) { const tr = value.startState ? value : editor.state.update(value); scope.dispatchTransactions([tr], editor); } };
  const api: any = {
    persist: async (value: any) => { bufferSchema.parse(value); states.writes.push(structuredClone(value)); },
    compile: async () => ({ id: 'build-1', engine: 'pdflatex', success: true, clean: true, diagnostics: [], log: '', elapsedMs: 1, sourceHash: '' }),
    validateBuild: async (value: any) => { states.validations.push(value); return true; },
    save: async (value: any) => { states.saved = structuredClone(value); },
    cancelBuild: async () => { states.events.push('cancel build'); }, cancelChat: async () => { states.events.push('cancel chat'); }, cancelAnchorRepair: async () => { states.events.push('cancel anchors'); }, cancelCodex: async () => { states.events.push('cancel codex'); },
    reserveCleanup: async () => {}, closeFailed: async () => {},
    finishClose: async () => { states.events.push('closed'); },
  };
  const scope: any = {
    traceInteraction: (action: string, fields: unknown) => { (states.interactions ??= []).push({ action, fields }); },
    defaultReviewSettings, defaultEditPreferences, EditorState, Transaction, isolateHistory, undo, redo, documentMode, documentModeNotice, attachmentPromptContext, defaultKeymap, historyKeymap, commentSchema, crypto, defaultWorkspace, workspaceSchema, ...reviewTools, ...stateTools, ...preambleTools, ...contextTools, ...acceptanceTools, ...previewTools,
    document: { body: {}, activeElement: {} }, HTMLElement: class {}, requestAnimationFrame: (callback: () => void) => { states.frame = callback; }, setCompareOpen: () => {},
    lastSource: { current: null }, lastReviewTop: { current: 0 }, revealPdf: () => {}, revealSource: () => {}, workspaceValues: { current: defaultWorkspace() }, restoredSource: { current: null }, laterRef: { current: false }, discussionLock: { current: false }, autoAddRef: { current: true }, followPending: { current: null }, followTasks: { current: new LatestTask() },
    comparisonRefresh: { current: 0 }, setComparisonVersions: (value: unknown) => { states.ComparisonVersions = value; },
    sourcePosition: () => defaultWorkspace().source,
    textImport: { current: { cancel: async () => {} } },
    setPasteRequest: () => {}, setAttachmentsOpen: () => {}, attachmentReturnReview: { current: false },
    snapshotView: { current: 'review-session-original' },
    navigationHistory: { current: new NavigationHistory() }, navigationBookmark: () => null, rememberNavigation: () => {}, setCanGoBack: () => {}, setOutlineOpen: () => {}, setSourcePeek: () => {},
    previewJob: { current: null }, previewCache: { current: null }, representation: 'pdf', pdfPosition: {page:1,zoom:1.25}, docMode: 'latex', build: null, candidateBuild: null, preambleRun: { current: null }, buildRun: { current: null }, sectionRun: { current: null }, comparisonPosition: { current: {} },
    warningAcceptance: null, laterOnly: false, pdfReviewBuilds: [], pdfReview: false, pdfReviewPlan,
    pdfSession: { id: 'pdf-session', original: text, comments: [c] },
    approvedBuildInputs: { current: undefined }, buildHelpEpoch: { current: 0 }, buildRetry: null,
    displayedBuild: { current: null }, pdfRequest: { current: 0 }, focusAfterCommit: { current: null },
    cleanupActive: { current: false }, setCloseProjectOpen: (value: boolean) => { states.CloseProjectOpen = value; }, gate: { current: gate }, window: { editor: api }, view: { current: editor }, projectRef: { current: p }, reviewRef: { current: review }, activeRef: { current: c.id }, historyRef: { current: false }, active: c,
    attachmentPreview: null, attachmentBusy: false, attachmentPending: false, codexCancelEpoch: { current: 0 }, viewCandidate: false, busy: false, aiBusy: false, effortBusy: false, engine: 'pdflatex', errorText: (e: Error) => e.message,
    setError: (e: string) => states.errors.push(e), setNotice: (v: string) => { states.notice = v; }, setStatus: (v: string) => { states.status = v; },
    choose: (v: string) => { scope.activeRef.current = v; }, move: () => {},
  };
  for (const setter of ['ReviewOutcome', 'WaitingScope', 'Preview', 'PreviewPosition', 'DocMode', 'Representation', 'SessionText', 'ComparisonBase', 'Layout', 'CompactTab', 'DisplayName', 'ChangesOpen', 'CommentsHidden', 'ReviewBusy', 'ReviewOpen', 'CandidatePosition', 'DiscussionBusy', 'LaterOnly', 'PaneSizes', 'ToolbarCollapsed', 'FollowComments', 'Busy', 'AiBusy', 'CodexTask', 'PreambleBusy', 'LastAttempt', 'Build', 'PdfText', 'DependencyStale', 'PdfOpen', 'PdfJump', 'PdfNavigation', 'PdfLocating', 'ViewCandidate', 'CandidateBuild', 'ShowHistory', 'NotesOpen', 'Project', 'CompareOpen', 'Baseline', 'Effort', 'FastMode', 'Engine', 'Text', 'SavedText', 'PdfPosition', 'FindOpen', 'FindNotice', 'ActiveId', 'PaperInstructions', 'SavedInstructions', 'SectionProgress', 'ContextOpen', 'OverviewOpen', 'InboxOpen', 'ContextText']) scope['set' + setter] = (value: any) => { states[setter] = value; };
  for (const setter of ['PdfReview', 'PdfSession', 'PdfReviewBuilds', 'PdfReviewExports', 'AutoAddComments', 'BuildRetry', 'ReferenceState', 'SourcesOpen', 'FilesOpen', 'ChangesExport', 'Inspection', 'GuidanceOpen', 'SavedPreferences', 'LocalEditsOnly', 'PreserveVoice', 'Classic', 'ClassicSurface', 'ClassicDetails', 'AnchorRepairStatus', 'AnchorRepairReport', 'ChatStatus']) scope['set' + setter] = (value: any) => { states[setter] = value; };
  states.changeEvents = { accepted: 0, saved: 0 };
  scope.setReviewMode = (value: string) => { states.ReviewMode = value; };
  for (const setter of ['ReviewHasConversation', 'ReviewNeedsReconnect', 'ReviewHistoryUnavailable', 'ReviewScope', 'ReviewSelection', 'ReviewOptionsOpen']) scope['set' + setter] = (value: any) => { states[setter] = value; };
  scope.setRejectionTarget = (value: string | null) => { states.RejectionTarget = value; };
  scope.setChangeEvents = (value: any) => { states.changeEvents = typeof value === 'function' ? value(states.changeEvents) : value; };
  scope.setWarningAcceptance = (value: any) => { states.WarningAcceptance = value; scope.warningAcceptance = value; };
  scope.workspaceWriter = { current: new RecoveryWriter<any>(async value => { states.workspace = value; }, () => {}) };
  scope.writer = { current: new RecoveryWriter<any>((value: any) => api.persist(value), (e: unknown) => { throw e; }) };
  editor.state = editor.state.update({ effects: StateEffect.appendConfig.of(makeFilter(scope)) }).state;
  Object.assign(scope, install(scope));
  return { scope, states, editor, gate, api, bindings: makeBindings(scope) };
}

// Exercise the real key bindings and final dispatch boundary, including history
// transactions marked filter:false. Each large synthetic case runs serially.
test('PDF-mode bulk acceptance checks a single suggestion and failed compilation keeps source, decisions and Undo unchanged', async () => {
  const f = fixture(); let calls = 0;
  f.scope.patch('c1', { draft: '\\undefinedCommand{broken}' });
  const before = f.editor.state;
  f.api.compile = async (request: any) => { calls++; assert.equal(request.text, '\\undefinedCommand{broken}'); return { id: 'failed', success: false, clean: false }; };
  assert.equal(await f.scope.decidePdfReview(['c1'], 'applied', 'bulk'), false);
  assert.equal(calls, 1); assert.equal(f.editor.state.doc.toString(), quote);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  assert.equal(undoDepth(f.editor.state), undoDepth(before));
  assert.match(f.states.errors.at(-1), /No suggestion was applied/); assert.equal(f.states.saved, undefined);
});
test('PDF-mode single-item bulk acceptance applies only after validation and is one Undo action', async () => {
  const f = fixture(), pending = deferred<boolean>(); let calls = 0;
  const compile = f.api.compile; f.api.compile = async () => { calls++; return compile(); };
  f.api.validateBuild = () => pending.promise;
  const operation = f.scope.decidePdfReview(['c1'], 'applied', 'bulk'); await turns();
  assert.equal(f.editor.state.doc.toString(), quote);
  pending.resolve(true);
  assert.equal(await operation, true); assert.equal(calls, 1);
  assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.');
  assert.equal(undoDepth(f.editor.state), 1); assert.equal(f.states.saved, undefined);
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
});
test('PDF-mode single-item bulk acceptance refuses stale input and ignores a result after cancellation', async () => {
  const f = fixture(); let calls = 0;
  f.scope.patch('c1', { validity: 'stale' });
  const compile = f.api.compile; f.api.compile = async () => { calls++; return compile(); };
  assert.equal(await f.scope.decidePdfReview(['c1'], 'applied', 'bulk'), false); assert.equal(calls, 0);
  f.scope.patch('c1', { validity: 'current' });
  const pending = deferred<any>(); f.api.compile = () => { calls++; return pending.promise; };
  const operation = f.scope.decidePdfReview(['c1'], 'applied', 'bulk'); await turns();
  await f.scope.cancelCompilation(); pending.resolve({ id: 'cancelled', success: true, clean: true });
  assert.equal(await operation, false); assert.equal(calls, 1);
  assert.equal(f.editor.state.doc.toString(), quote);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
});
test('PDF-mode individual Accept retains the intentional no-compile workflow', async () => {
  const f = fixture(); f.api.compile = async () => { assert.fail('Individual Accept must not compile'); };
  assert.equal(await f.scope.decidePdfReview(['c1'], 'applied', 'individual'), true);
  assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.');
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote);
});
test('PDF-mode export requires a named snapshot and never falls back to the hidden workspace PDF', async () => {
  const f = fixture(), exports: string[] = [];
  f.scope.pdfReview = true; f.scope.displayedBuild.current = { id: 'hidden-workspace' };
  f.api.exportPdf = async (projectId: string, id: string) => { assert.equal(projectId, 'p1'); exports.push(id); return null; };
  await f.scope.savePdfSnapshot(); assert.deepEqual(exports, []);
  assert.match(f.states.notice, /Choose Changes/);
  for (const id of ['changes', 'proposed', 'original']) await f.scope.savePdfSnapshot(id);
  assert.deepEqual(exports, ['changes', 'proposed', 'original']);
  f.scope.pdfReview = false; await f.scope.savePdfSnapshot();
  assert.equal(exports.at(-1), 'hidden-workspace');
  assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.states.saved, undefined);
});
test('Close project first offers keeping data; opening the choice neither cancels work nor clears anything', async () => {
  const f = fixture(); await f.scope.close(true);
  assert.equal(f.states.CloseProjectOpen, true); assert.equal(f.gate.locked, false);
  assert.deepEqual(f.states.events, []); assert.deepEqual(f.states.writes, []);
});
test('cleanup preview settles all lanes and recovery, locks editing until cancelled, and does not close the paper', async () => {
  const f = fixture(), done = f.gate.begin('codex')!;
  f.api.previewProjectCleanup = async () => { assert(f.states.writes.length); assert(f.states.workspace); return { id: 'preview' }; };
  f.api.cancelProjectCleanup = async () => { f.states.events.push('cancel cleanup'); };
  const pending = f.scope.prepareProjectCleanup(); await turns(); assert(f.gate.locked);
  done(); assert.deepEqual(await pending, { id: 'preview' });
  assert(f.gate.locked); assert.equal(f.scope.cleanupActive.current, true);
  assert.deepEqual(f.states.events, ['cancel build', 'cancel chat', 'cancel anchors', 'cancel codex']);
  await f.scope.cancelProjectCleanup(); assert.equal(f.gate.locked, false); assert.equal(f.scope.cleanupActive.current, false);
  assert.equal(f.states.CloseProjectOpen, false); assert.equal(f.scope.projectRef.current.id, 'p1');
});
test('another open window vetoes cleanup before anything is cancelled or written', async () => {
  const f = fixture();
  f.api.reserveCleanup = async () => { throw new Error('Close the other paper window'); };
  await assert.rejects(f.scope.prepareProjectCleanup(), /other paper window/);
  assert.deepEqual(f.states.events, []); assert.deepEqual(f.states.writes, []);
  assert.equal(f.gate.locked, false);
});
test('failed initial cleanup preview releases both barriers without losing the draft', async () => {
  const f = fixture(); let cancelled = false;
  f.api.previewProjectCleanup = async () => { throw new Error('Cannot verify owner'); };
  f.api.cancelProjectCleanup = async () => { cancelled = true; };
  await assert.rejects(f.scope.prepareProjectCleanup(), /Cannot verify owner/);
  assert(cancelled); assert.equal(f.gate.locked, false); assert.equal(f.editor.state.doc.toString(), quote);
});
test('Close project waits for cancelled work and final recovery before clearing the project and returning home', async () => {
  const f = fixture(), done = f.gate.begin('codex')!;
  f.editor.dispatch({ changes: { from: 0, insert: 'Unsaved introduction. ' } });
  const text = f.editor.state.doc.toString();
  f.api.closeProject = async (id: string) => {
    assert.equal(id, 'p1'); assert.equal(f.states.writes.at(-1).text, text);
    assert(f.states.workspace); f.states.events.push('project cleared');
  };
  f.scope.window.location = { reload: () => f.states.events.push('home') };
  const closing = f.scope.close(true, true); await turns();
  assert(f.gate.locked); assert.deepEqual(f.states.events, ['cancel build', 'cancel chat', 'cancel anchors', 'cancel codex']);
  done(); await closing;
  assert.deepEqual(f.states.events, ['cancel build', 'cancel chat', 'cancel anchors', 'cancel codex', 'project cleared', 'home']);
  assert.equal(f.states.saved, undefined); assert.equal(f.editor.state.doc.toString(), text);
});
test('Save file and close writes the final draft before closing the project', async () => {
  const f = fixture(), pending = f.gate.begin('codex')!;
  f.editor.dispatch({ changes: { from: 0, insert: 'Latest draft. ' } });
  const text = f.editor.state.doc.toString();
  f.api.closeProject = async () => { assert.equal(f.states.saved.text, text); f.states.events.push('project closed'); };
  f.scope.window.location = { reload: () => f.states.events.push('home') };
  const closing = f.scope.close(true, true, true); await turns();
  assert.equal(f.states.saved, undefined);
  pending(); await closing;
  assert.equal(f.states.writes.at(-1).text, text);
  assert.deepEqual(f.states.events.slice(-2), ['project closed', 'home']);
});
test('a failed Save file and close keeps the draft available for retry or recovery-only close', async () => {
  const f = fixture();
  f.api.save = async () => { throw new Error('Source changed on disk'); };
  f.api.closeProject = async () => { f.states.events.push('project closed'); };
  f.scope.window.location = { reload: () => f.states.events.push('home') };
  await assert.rejects(f.scope.close(true, true, true), /Source changed on disk/);
  assert(!f.states.events.includes('project closed')); assert(!f.states.events.includes('home'));
  assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.gate.locked, false);
  await f.scope.close(true, true);
  assert.deepEqual(f.states.events.slice(-2), ['project closed', 'home']);
});
test('Close project returns home with recovery intact when only the reading position cannot be saved', async () => {
  const f = fixture();
  f.scope.workspaceWriter.current = new RecoveryWriter(async () => { throw new Error('Read-only directory'); }, () => {});
  f.api.closeProject = async () => { assert.equal(f.states.writes.at(-1).text, quote); };
  f.scope.window.location = { reload: () => f.states.events.push('home') };
  await f.scope.close(true, true);
  assert.equal(f.states.events.at(-1), 'home'); assert.match(f.states.notice, /Reading position could not be saved/);
});
test('cleanup still requires the reading position write to finish before previewing removal', async () => {
  const f = fixture();
  f.scope.workspaceWriter.current = new RecoveryWriter(async () => { throw new Error('Read-only directory'); }, () => {});
  f.api.cancelProjectCleanup = async () => { f.states.events.push('cancel cleanup'); };
  f.api.previewProjectCleanup = async () => { assert.fail('Cleanup preview must wait for persistence'); };
  await assert.rejects(f.scope.prepareProjectCleanup(), /Read-only directory/);
  assert.equal(f.states.events.at(-1), 'cancel cleanup'); assert.equal(f.gate.locked, false);
});
for (const phase of ['recovery', 'close']) test(`Close project keeps the buffer available when ${phase} persistence fails`, async () => {
  const f = fixture(); let reloads = 0;
  f.scope.window.location = { reload: () => reloads++ };
  f.api.closeProject = async () => { if (phase === 'close') throw new Error('Storage unavailable'); };
  if (phase === 'recovery') f.api.persist = async () => { throw new Error('Storage unavailable'); };
  await assert.rejects(f.scope.close(true, true), /Storage unavailable/);
  assert.equal(reloads, 0); assert.equal(f.gate.locked, false);
  assert.equal(f.scope.projectRef.current.id, 'p1'); assert.equal(f.editor.state.doc.toString(), quote);
  assert(f.states.errors.at(-1).includes('project stayed open'));
});
for (const route of ['undo', 'redo', 'undo-selection', 'redo-selection'] as const) test(`${route} cannot restore an oversized draft or consume its history entry`, () => {
  const forward = route.startsWith('redo'), full = quote + 'x'.repeat(20000 - quote.length), short = full.slice(0, 10000), f = fixture(forward ? short : full);
  const c = { ...f.editor.state.field(stateTools.commentsField)[0], messages: Array.from({ length: 107 }, () => ({ role: 'assistant' as const, text: '', createdAt: '2026-01-01T00:00:00.000Z' })) };
  const review = { ...f.scope.input().review, sourceHash: '0'.repeat(64), updatedAt: '2026-01-01T00:00:00.000Z', comments: [c] };
  const record = { schemaVersion: 1, baseDiskHash: '0'.repeat(64), text: full, review, revision: Number.MAX_SAFE_INTEGER };
  let remaining = JSON_FILE_LIMIT - 500 - Buffer.byteLength(JSON.stringify(record, null, 2));
  for (const message of c.messages) {
    const bytes = Math.min(remaining, 300000), rest = bytes % 3;
    message.text = '界'.repeat(Math.floor(bytes / 3)) + (rest === 2 ? 'é' : rest === 1 ? 'x' : ''); remaining -= bytes;
  }
  assert.equal(remaining, 0);
  f.editor.dispatch({ effects: stateTools.loadComments.of([c]), annotations: Transaction.addToHistory.of(false) });
  f.scope.validateTransaction(f.editor.state.update({}));
  if (forward) {
    f.editor.dispatch({ changes: { from: short.length, insert: full.slice(short.length) }, annotations: isolateHistory.of('full') });
    assert.equal(f.scope.doHistory(), true);
  } else f.editor.dispatch({ changes: { from: short.length, to: full.length }, annotations: isolateHistory.of('full') });
  assert.equal(f.scope.patch(c.id, { replyDraft: 'y'.repeat(9000) }), true);
  const before = f.editor.state, depth = forward ? redoDepth(before) : undoDepth(before);
  assert(depth > 0); bufferSchema.parse(f.scope.input());
  const key = route === 'undo' ? 'Mod-z' : route === 'redo' ? 'Mod-y' : route === 'undo-selection' ? 'Mod-u' : 'Alt-u';
  const binding = f.bindings.find((item: any) => item.key === key);
  assert(binding, 'actual App history key exists');
  assert.equal(binding.run(f.editor), true, 'rejection consumes the shortcut without falling through');
  assert.equal(f.editor.state, before); assert.equal(forward ? redoDepth(f.editor.state) : undoDepth(f.editor.state), depth);
  assert.match(f.states.errors.at(-1), /32000000 UTF-8 bytes/);
  assert.equal(f.scope.patch(c.id, { replyDraft: '' }), true);
  assert.equal(binding.run(f.editor), true); assert.equal(f.editor.state.doc.length, full.length, 'the preserved history entry can be retried');
  assert.equal(forward ? redoDepth(f.editor.state) : undoDepth(f.editor.state), depth - 1);
});

test('selection-history shortcuts cannot bypass the editing barrier', async () => {
  const f = fixture(); f.editor.dispatch({ changes: { from: 0, insert: 'Prefix ' }, annotations: isolateHistory.of('full') });
  const before = f.editor.state;
  await f.gate.commit(async () => {
    assert.equal(f.bindings.find((binding: any) => binding.key === 'Mod-u').run(f.editor), true);
    assert.equal(f.editor.state, before);
  });
});

test('ordinary Compile validates its completed snapshot and exposes a stale PDF when dependencies changed', async () => {
  const f = fixture(); f.api.validateBuild = async (value: any) => { f.states.validations.push(value); return false; };
  await f.scope.compile();
  assert.equal(f.states.validations.length, 1); assert.equal(f.states.Build.id, 'build-1'); assert.equal(f.states.DependencyStale, true);
  assert.match(f.states.status, /inputs changed/); assert.equal(f.editor.state.doc.toString(), quote);
});

test('clearing old builds protects the displayed Changes PDF as well as draft and proposal PDFs', async () => {
  const f = fixture(), before = f.editor.state;
  f.scope.build = { id: 'draft' }; f.scope.candidateBuild = { id: 'candidate' };
  f.scope.preview = { build: { id: 'proposal' } };
  f.scope.changesExport = { id: 'older-cached-comparison', label: 'Revision markup' };
  f.scope.pdfReviewBuilds = ['review-original', 'review-proposed', 'review-changes'];
  const requests: string[][] = [];
  f.api.clearOldBuilds = async (ids: string[]) => { requests.push(ids); return { removed: 2 }; };
  await f.scope.clearBuilds();
  assert.deepEqual(new Set(requests[0]), new Set(['draft', 'candidate', 'proposal', 'older-cached-comparison', 'review-original', 'review-proposed', 'review-changes']));
  assert.equal(f.editor.state, before); assert.equal(f.gate.locked, false);
  f.scope.build = f.scope.candidateBuild = f.scope.preview = f.scope.changesExport = null;
  f.scope.pdfReviewBuilds = [];
  await f.scope.clearBuilds(); assert.deepEqual(requests[1], []);
});

test('dependency preparation never applies a checked suggestion; stale help and cancelled previews cannot continue', async () => {
  const f = fixture(), preparation = { status: 'needs-selection', reason: 'Computed input needs a choice', issues: ['Computed input'], requiredPaths: ['main.tex'], limits: { maxBytes: 50_000_000, maxFiles: 500 }, inventory: { paths: [], truncated: false, visitedEntries: 0 } };
  f.api.compile = async () => ({ id: 'preparation', success: false, clean: false, inputPreparation: preparation });
  await f.scope.compile('c1');
  assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  f.scope.buildRetry = f.states.BuildRetry; assert.equal(f.scope.buildRetry.acceptId, 'c1');
  let calls = 0;
  f.api.previewBuildHelp = async () => { calls++; return {}; };
  f.editor.dispatch({ changes: { from: 0, insert: 'Changed ' } });
  await assert.rejects(f.scope.buildAssistance(), /changed/); assert.equal(calls, 0);
  f.editor.dispatch({ changes: { from: 0, to: 8 } });
  const held = deferred<any>(); f.api.previewBuildHelp = () => held.promise;
  const pending = f.scope.buildAssistance(), rejected = assert.rejects(pending, /cancelled/);
  await turns(); await f.scope.cancelCompilation(); held.resolve({ id: 'late' }); await rejected;
  assert.equal(f.gate.locked, false); assert.equal(f.editor.state.doc.toString(), quote);
});

test('approved build paths persist for this paper session but a larger budget applies to one compilation only', async () => {
  const f = fixture(), requests: any[] = [], original = f.api.compile;
  f.api.compile = async (request: any) => { requests.push(request); return original(); };
  await f.scope.compile(undefined, undefined, { selectedPaths: ['main.tex', 'figure.pdf'], limits: { maxBytes: 80_000_000, maxFiles: 500 } });
  await f.scope.compile();
  assert.deepEqual(requests[1].selectedPaths, requests[0].selectedPaths); assert.equal(requests[0].limits.maxBytes, 80_000_000); assert.equal(requests[1].limits, undefined);
});

for (const phase of ['flush', 'build', 'validation']) test(`Cancel during ${phase} never applies a checked suggestion`, { timeout: 3000 }, async () => {
  const f = fixture(), entered = deferred<void>(), release = deferred<void>();
  let compileCalls = 0;
  const pause = async () => { entered.resolve(); await release.promise; };
  f.api.persist = async (value: any) => { f.states.writes.push(structuredClone(value)); if (phase === 'flush') await pause(); };
  f.api.compile = async () => {
    compileCalls++;
    if (phase === 'build') await pause();
    return { id: 'candidate', success: true, clean: true };
  };
  f.api.validateBuild = async () => { if (phase === 'validation') await pause(); return true; };
  const checking = f.scope.compile('c1');
  await entered.promise;
  await f.scope.cancelCompilation();
  release.resolve(); await checking;
  assert.equal(f.editor.state.doc.toString(), quote);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  assert.equal(undoDepth(f.editor.state), 0);
  assert(f.states.writes.every((record: any) => record.text === quote && record.review.comments[0].decision === 'open'));
  assert.equal(f.states.Build, undefined);
  assert.match(f.states.status, /cancelled/);
  assert.equal(f.scope.buildRun.current, null);
  if (phase === 'flush') assert.equal(compileCalls, 0);
  assert.equal(f.gate.locked, false);
});
test('source PDF requests use explicit comment bounds or cursor bounds and ignore late results after another jump or draft edit', async()=>{
  const f=fixture(), first=deferred<any>(); f.scope.displayedBuild.current={id:'old'};
  const requests:any[]=[];f.api.locatePdf=async(input:any)=>{requests.push(input);return requests.length===1?first.promise:{kind:'mapped',buildId:'old',page:2,x:1,y:2,width:30,height:10};};
  const pending=f.scope.navigatePdf({projectId:'p1',text:quote,from:0,to:5});await turns();
  await f.scope.navigatePdf({projectId:'p1',text:quote,from:5,to:8});assert.equal(f.states.PdfJump.page,2);
  first.resolve({kind:'mapped',buildId:'old',page:1});await pending;assert.equal(f.states.PdfJump.page,2);
  const later=deferred<any>();f.api.locatePdf=()=>later.promise;
  const old=f.scope.navigatePdf({projectId:'p1',text:quote,from:0,to:5});await turns();f.editor.dispatch({changes:{from:0,insert:'Edited '}});
  later.resolve({kind:'mapped',buildId:'old',page:3});await old;assert.equal(f.states.PdfJump,null);
  assert.deepEqual(requests.map(r=>[r.from,r.to]),[[0,5],[5,8]]);assert.equal(f.states.saved,undefined);
});
test('manual PDF navigation and opening Compare supersede a delayed comment-follow response', async () => {
  for (const action of ['page', 'scroll', 'compare']) {
    const f = fixture(), lookup = deferred<any>();
    f.scope.displayedBuild.current = { id: 'old' };
    f.api.locatePdf = () => lookup.promise;
    const pending = f.scope.navigatePdf({ projectId: 'p1', text: quote, from: 0, to: 5 }, false, true);
    await turns();
    f.scope.compareOpen = false; f.scope.setReviewOpen = () => {};
    if (action === 'compare') f.scope.toggleComparison();
    else {
      // PdfPane signals deliberate input separately from programmatic position updates.
      f.scope.cancelPdfNavigation();
      f.states.PdfPosition = action === 'page' ? { page: 9 } : { page: 3, scrollY: 0.7 };
    }
    const position = f.states.PdfPosition;
    lookup.resolve({ kind: 'mapped', buildId: 'old', page: 2 }); await pending;
    assert.equal(f.states.PdfPosition, position);
    assert.equal(f.states.PdfJump, null);
    assert.equal(f.states.PdfLocating, false);
    if (action === 'compare') assert.equal(f.states.CompareOpen, true);
    // A later explicit request still works; cancellation does not turn following off.
    f.api.locatePdf = async () => ({ kind: 'mapped', buildId: 'old', page: 4 });
    await f.scope.navigatePdf({ projectId: 'p1', text: quote, from: 0, to: 5 }, false, true);
    assert.equal((f.states.PdfJump as any)?.page, 4);
  }
});
test('Compile and show compiles only the current buffer, never accepts a proposal or Saves; failed compile retains old PDF',async()=>{
  for(const success of [true,false]){
    const f=fixture();f.scope.displayedBuild.current={id:'old'};f.states.Build={id:'old'};
    f.api.compile=async(input:any)=>{assert.equal(input.text,quote);return {id:'new',success,clean:success};};
    f.api.locatePdf=async(input:any)=>{assert.equal(input.buildId,'new');return {kind:'mapped',buildId:'new',page:2};};
    await f.scope.navigatePdf({projectId:'p1',text:quote,from:0,to:5},true);
    assert.equal(f.states.Build.id,success?'new':'old');assert.equal(f.editor.state.doc.toString(),quote);assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision,'open');assert.equal(f.states.saved,undefined);
    if(success)assert.equal(f.states.PdfJump.page,2);else assert.equal(f.states.PdfJump,null);
  }
});

test('accept publishes one undoable edit before persistence; a failed write cannot hide a candidate', async () => {
  const f = fixture(); let count = 0;
  f.api.persist = async (value: any) => {
    assert.equal(value.text, f.editor.state.doc.toString(), 'Recovery must never contain a candidate ahead of the editor');
    if (++count === 2) throw new Error('storage unavailable');
    f.states.writes.push(value);
  };
  await f.scope.compile('c1');
  assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.'); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'applied');
  assert.match(f.states.errors.at(-1), /suggestion is applied.*recovery could not be saved/i); assert.equal(f.gate.locked, false);
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
});

test('close during compile blocks source/review edits, ignores a late result, then persists the final visible buffer', async () => {
  const f = fixture(), result = deferred<any>();
  f.api.compile = () => result.promise;
  const compiling = f.scope.compile('c1'); await turns();
  const closing = f.scope.close(); await turns();
  f.editor.dispatch({ changes: { from: 0, insert: 'Late text' } });
  assert.equal(f.scope.patch('c1', { draft: 'Late draft' }), false); assert.equal(f.scope.doHistory(), false);
  assert.equal(f.editor.state.doc.toString(), quote); assert(!f.states.events.includes('closed'));
  result.resolve({ id: 'late-build', success: true, clean: true }); await Promise.all([compiling, closing]);
  assert.equal(f.states.writes.at(-1).text, quote); assert.equal(f.states.writes.at(-1).review.comments[0].decision, 'open');
  assert(f.states.events.includes('closed')); assert.equal(f.states.Build, undefined);
});

test('close during an accepted edit waits for its write and captures that visible edit', async () => {
  const f = fixture(), saved = deferred<void>(); let count = 0;
  f.api.persist = async (value: any) => { f.states.writes.push(structuredClone(value)); if (++count === 2) await saved.promise; };
  const applying = f.scope.compile('c1'); await turns();
  assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.'); assert(f.gate.locked);
  const closing = f.scope.close(); await turns(); assert(!f.states.events.includes('closed'));
  saved.resolve(); await Promise.all([applying, closing]);
  assert.equal(f.states.writes.at(-1).text, f.editor.state.doc.toString()); assert.equal(f.states.writes.at(-1).review.comments[0].decision, 'applied');
  assert(f.states.events.includes('closed'));
});

test('late Codex reply during close cannot replace a draft or mutate the final discussion', async () => {
  const f = fixture(), answer = deferred<any>(); f.api.replyToComment = () => answer.promise;
  const discussing = f.scope.discuss(); await turns();
  const closing = f.scope.close(); await turns();
  answer.resolve({ reply: 'Late answer', replacement: 'Unchosen model prose', packages: [] }); await Promise.all([discussing, closing]);
  const last = f.states.writes.at(-1).review.comments[0];
  assert.equal(last.messages.length, 1); assert.equal(last.messages[0].role, 'user'); assert.equal(last.replacement, 'The allocation is increasing.');
  assert.equal(f.editor.state.doc.toString(), quote); assert(f.states.events.includes('closed'));
});

test('failed close leaves the actual buffer editable and permits a later successful retry', async () => {
  const f = fixture(); f.api.persist = async () => { throw new Error('disk full'); };
  await f.scope.close(); assert.equal(f.gate.locked, false); assert(!f.states.events.includes('closed'));
  f.editor.dispatch({ changes: { from: 0, insert: 'Kept ' } }); assert.match(f.editor.state.doc.toString(), /^Kept /);
  f.api.persist = async (value: any) => { f.states.writes.push(value); };
  await f.scope.close(); assert.match(f.states.writes.at(-1).text, /^Kept /); assert(f.states.events.includes('closed'));
});

test('Save uses a brief editing barrier so later recovery cannot be overwritten by an older Save capture', async () => {
  const f = fixture(), saving = deferred<void>();
  f.api.save = async (value: any) => { f.states.saved = value; await saving.promise; };
  const operation = f.scope.save(); await turns(); assert(f.gate.locked);
  f.editor.dispatch({ changes: { from: 0, insert: 'While saving' } }); assert.equal(f.editor.state.doc.toString(), quote);
  const closing = f.scope.close(); await turns(); assert(!f.states.events.includes('closed'));
  saving.resolve(); await Promise.all([operation, closing]); assert.equal(f.states.saved.text, f.states.writes.at(-1).text);
});

test('first Save after recovery keeps the comparison label and actual reference aligned', async () => {
  const recovered = 'Recovered unsaved draft. ' + quote, f = fixture(recovered);
  f.scope.sessionText = recovered;
  const baseline = { name: 'Before first editor Save', text: 'Earlier source on disk.' };
  f.api.save = async () => ({ baseline });
  const before = f.editor.state;
  await f.scope.save();
  assert.equal(f.states.Baseline, baseline);
  assert.equal(f.states.ComparisonBase, 'pinned');
  assert.equal(f.scope.projectRef.current.baseline, baseline);
  assert.equal(f.editor.state.doc.toString(), recovered);
  assert.equal(undoDepth(f.editor.state), undoDepth(before));
  assert.deepEqual(f.states.errors.filter(Boolean), []);
});

test('Locate keeps the open draft when the ordinary recovery destination is unavailable', async () => {
  const f = fixture(), draft = f.editor.state.doc.toString();
  f.api.persist = async () => { throw new Error('Old location is unavailable'); };
  let selected = false;
  f.api.openProject = async (locate: boolean) => { selected = locate; return null; };
  await f.scope.open(false, false, false, undefined, true);
  assert(selected); assert.equal(f.scope.projectRef.current.id, 'p1');
  assert.equal(f.editor.state.doc.toString(), draft); assert.equal(f.states.writes.length, 0);
});
test('closing during project handoff cannot combine the new project id with the old source', async () => {
  const f = fixture(), opened = deferred<any>(); f.api.openProject = () => opened.promise;
  const opening = f.scope.open(); await turns(); assert(f.gate.locked);
  const closing = f.scope.close(); await turns();
  const next = { ...f.scope.projectRef.current, id: 'p2', name: 'other.tex', text: 'New paper', review: { ...f.scope.reviewRef.current, rootFile: 'other.tex', comments: [] } };
  opened.resolve(next); await Promise.all([opening, closing]);
  assert(f.editor.destroyed); assert.equal(f.states.writes.at(-1).projectId, 'p2'); assert.equal(f.states.writes.at(-1).text, 'New paper');
});

test('an author comment uses the selected repeated occurrence and keeps source unchanged', () => {
  const source = quote + '\n' + quote, f = fixture(source);
  const from = source.lastIndexOf(quote); f.editor.dispatch({ selection: { anchor: from, head: from + quote.length } });
  f.scope.addAuthorComment();
  const added = f.editor.state.field(stateTools.commentsField).at(-1)!;
  assert.equal(added.from, from); assert.equal(added.validity, 'current'); assert.equal(added.replacement, null); assert.equal(f.editor.state.doc.toString(), source);
  bufferSchema.parse(f.scope.input());
});

const generatedPreamble = { preamble: '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}', ending: '\\end{document}', explanation: 'AMS mathematics support.', needsInput: null };

test('explicit unchecked acceptance applies even invalid TeX with its packages, preserves the old PDF and undoes both', async () => {
  const source = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}', f = fixture(source);
  f.scope.patch('c1', { draft: '\\notARealCommand{sample}', packages: ['mathtools'] });
  const c = f.editor.state.field(stateTools.commentsField)[0];
  const expected = reviewTools.changedText(source, reviewTools.proposalChanges(source, c));
  let compilerCalls = 0; f.api.compile = f.api.validateBuild = async () => { compilerCalls++; throw new Error('Compiler unavailable'); };
  f.states.Build = { id: 'old-pdf' }; f.states.PdfText = source;
  await f.scope.acceptWithoutCompile('c1');
  assert.equal(compilerCalls, 0); assert.equal(f.editor.state.doc.toString(), expected);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'applied');
  assert.equal(f.states.writes[0].text, source); assert.equal(f.states.writes.at(-1).text, expected); assert.equal(f.states.saved, undefined);
  assert.equal(f.states.Build.id, 'old-pdf'); assert.equal(f.states.PdfText, source); assert.equal(f.states.ViewCandidate, false); assert.equal(f.states.CandidateBuild, null);
  assert.equal(f.states.status, 'Applied'); assert.equal(f.states.notice, undefined);
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), source); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open'); assert.equal(f.states.notice, '');
});

test('unchecked acceptance keeps source and placement limits, including questions and oversized edits', async () => {
  for (const validity of ['stale', 'missing', 'ambiguous', 'unconfirmed']) {
    const f = fixture(); f.scope.patch('c1', { validity });
    await f.scope.acceptWithoutCompile('c1');
    assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  }
  const question = fixture(); question.scope.patch('c1', { replacement: null });
  await question.scope.acceptWithoutCompile('c1'); assert.equal(question.editor.state.doc.toString(), quote);
  const source = quote + ' '.repeat(2000000 - quote.length), large = fixture(source);
  await large.scope.acceptWithoutCompile('c1');
  assert.equal(large.editor.state.doc.toString(), source); assert.equal(large.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  assert.match(large.states.errors.at(-1), /limits/);
});

test('unchecked acceptance rejects a newer source or proposal and yields to close while original recovery is pending', async () => {
  for (const action of ['source', 'proposal', 'close']) {
    const f = fixture(), recording = deferred<void>(); let closing: Promise<void> | undefined;
    f.api.persist = async (value: any) => { f.states.writes.push(structuredClone(value)); await recording.promise; };
    const applying = f.scope.acceptWithoutCompile('c1'); await turns();
    if (action === 'source') f.editor.dispatch({ changes: { from: 0, insert: 'Newer text. ' } });
    if (action === 'proposal') f.scope.patch('c1', { draft: 'Newer proposal.' });
    if (action === 'close') closing = f.scope.close();
    recording.resolve(); await applying; await closing;
    assert.equal(f.editor.state.doc.toString(), action === 'source' ? 'Newer text. ' + quote : quote);
    assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
    if (action === 'close') assert(f.states.events.includes('closed'));
  }
});

test('unchecked acceptance distinguishes failed recovery before application from a visible undoable edit afterwards', async () => {
  for (const failAt of [1, 2]) {
    const f = fixture(); let count = 0;
    f.api.persist = async (value: any) => {
      assert.equal(value.text, f.editor.state.doc.toString());
      if (++count === failAt) throw new Error('storage unavailable');
    };
    await f.scope.acceptWithoutCompile('c1');
    assert.equal(f.gate.locked, false);
    if (failAt === 1) assert.equal(f.editor.state.doc.toString(), quote);
    else {
      assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.');
      assert.match(f.states.errors.at(-1), /applied without compiling.*recovery could not be saved/);
      assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote);
    }
  }
});

test('close waits for unchecked acceptance recovery and preserves the visible accepted edit', async () => {
  const f = fixture(), recorded = deferred<void>(); let count = 0;
  f.api.persist = async (value: any) => { f.states.writes.push(structuredClone(value)); if (++count === 2) await recorded.promise; };
  const applying = f.scope.acceptWithoutCompile('c1'); await turns();
  assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.'); assert(f.gate.locked);
  const closing = f.scope.close(); await turns(); assert(!f.states.events.includes('closed'));
  recorded.resolve(); await Promise.all([applying, closing]);
  assert.equal(f.states.writes.at(-1).text, f.editor.state.doc.toString()); assert.equal(f.states.writes.at(-1).review.comments[0].decision, 'applied');
  assert(f.states.events.includes('closed'));
});

test('a Codex preamble is tested before application; source comments and one-step Undo survive', async () => {
  const f = fixture();
  f.api.generatePreamble = async () => generatedPreamble;
  f.api.compile = async (input: any) => {
    assert.equal(f.editor.state.doc.toString(), quote, 'No untested preamble may enter the editor');
    assert(input.text.includes(quote));
    return { id: 'preamble-pdf', success: true, clean: true };
  };
  await f.scope.addPreambleAndCompile();
  assert.equal(f.states.Build.id, 'preamble-pdf'); assert.equal(f.states.PdfOpen, true);
  const c = f.editor.state.field(stateTools.commentsField)[0];
  assert.equal(f.editor.state.doc.sliceString(c.from, c.to), quote); assert.equal(c.validity, 'current');
  assert.equal(f.states.writes.at(-1).text, f.editor.state.doc.toString());
  assert.equal(f.states.saved, undefined, 'The source file is not implicitly saved');
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote);
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].from, 0);
});

test('a failed preamble stops after one check without a repair request or source mutation', async () => {
  const f = fixture(); let calls = 0, builds = 0;
  f.api.generatePreamble = async () => { calls++; return generatedPreamble; };
  f.api.compile = async () => { builds++; return { id: 'bad', success: false, clean: false, log: 'missing package' }; };
  await f.scope.addPreambleAndCompile();
  assert.equal(calls, 1); assert.equal(builds, 1); assert.equal(f.states.Build, undefined);
  assert.equal(f.editor.state.doc.toString(), quote); assert.match(f.states.errors.at(-1), /one compilation check/);
});

test('a failed preamble check or an unknown definition leave source and comments intact', async () => {
  const f = fixture(); let calls = 0;
  f.api.generatePreamble = async () => { calls++; return generatedPreamble; };
  f.api.compile = async () => ({ id: 'bad', success: false, clean: false, log: 'Undefined control sequence' });
  await f.scope.addPreambleAndCompile(); assert.equal(calls, 1); assert.equal(f.editor.state.doc.toString(), quote);
  assert.match(f.states.errors.at(-1), /one compilation check/);
  f.api.generatePreamble = async () => ({ preamble: '', ending: '', explanation: '', needsInput: 'What is the original definition of \\payoff?' });
  f.api.compile = async () => { throw new Error('Must not compile an unanswered definition'); };
  await f.scope.addPreambleAndCompile(); assert.match(f.states.errors.at(-1), /original definition/); assert.equal(f.editor.state.doc.toString(), quote);
});

test('typing while Codex prepares a preamble prevents application to the changed source', async () => {
  const f = fixture(), reply = deferred<any>(); f.api.generatePreamble = () => reply.promise;
  const run = f.scope.addPreambleAndCompile(); await turns();
  f.editor.dispatch({ changes: { from: 0, insert: 'New typing. ' } });
  reply.resolve(generatedPreamble); await run;
  assert.equal(f.editor.state.doc.toString(), 'New typing. ' + quote); assert.equal(f.states.Build, undefined);
  assert.match(f.states.errors.at(-1), /source changed/i);
});

test('cancelling or closing during a preamble build cannot apply it or start another model attempt', async () => {
  for (const closing of [false, true]) {
    const f = fixture(), result = deferred<any>(); let calls = 0;
    f.api.generatePreamble = async () => { calls++; return generatedPreamble; };
    f.api.compile = () => result.promise;
    const run = f.scope.addPreambleAndCompile(); await turns();
    const stop = closing ? f.scope.close() : f.scope.cancelPreamble(); await turns();
    result.resolve({ id: 'late', success: true, clean: true }); await Promise.all([run, stop]);
    assert.equal(calls, 1); assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.states.Build, undefined);
    if (closing) assert(f.states.events.includes('closed'));
  }
});

test('recovery failure after a checked preamble leaves its visible changes undoable', async () => {
  const f = fixture(); let writes = 0;
  f.api.generatePreamble = async () => generatedPreamble;
  f.api.persist = async () => { if (++writes === 2) throw new Error('disk full'); };
  await f.scope.addPreambleAndCompile();
  assert.match(f.states.errors.at(-1), /preamble is applied and undoable/i);
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.gate.locked, false);
});

test('returning from comparison does not steal focus from a subsequently selected control', () => {
  const f = fixture(); let focused = false;
  Object.assign(f.editor, { requestMeasure() {}, focus() { focused = true; }, dom: { contains() { return false; } } });
  f.scope.returnToSource(); f.scope.document.activeElement = { label: 'PDF page input' }; f.states.frame(); assert.equal(focused, false);
  f.scope.returnToSource(); f.scope.document.activeElement = f.scope.document.body; f.states.frame(); assert.equal(focused, true);
});

test('outside-feedback import Undo/Redo affects only that import and preserves newer background advice', () => {
  const f = fixture();
  f.editor.dispatch({ changes: { from: 0, insert: 'Prefix ' }, annotations: isolateHistory.of('full') });
  const originalText = f.editor.state.doc.toString();
  const outside = commentSchema.parse({ id: 'outside', title: 'Outside advice', explanation: 'Check assumptions.', original: '', replacement: null });
  const background = commentSchema.parse({ ...outside, id: 'background', title: 'Later incoming advice' });
  f.scope.appendReview([outside], true);
  f.scope.appendReview([background]);
  f.scope.patch(outside.id, { messages: [{ role:'assistant', text:'A completed explanation.', createdAt:'2026-09-10T00:00:00Z' }] });
  f.scope.doHistory();
  assert.equal(f.editor.state.doc.toString(), originalText);
  assert.deepEqual(f.editor.state.field(stateTools.commentsField).map(c => c.id), ['c1', 'background']);
  f.scope.doHistory(true);
  assert.equal(f.editor.state.doc.toString(), originalText);
  const restored = f.editor.state.field(stateTools.commentsField);
  assert.equal(restored.find(c => c.id === 'outside')?.messages[0].text, 'A completed explanation.');
  assert(restored.some(c => c.id === 'background'));
});

const warningBuild = () => ({ id: 'warning-candidate', engine: 'pdflatex', success: true, clean: false, dependenciesVerified: true, sourceHash: '', diagnostics: [{ severity: 'warning', message: "LaTeX Warning: Citation missing on page 1 undefined." }], log: '', elapsedMs: 1 });
test('warning-only acceptance is explicit, revalidates the frozen candidate and stays one undoable unsaved change', async () => {
  const f = fixture(); f.api.compile = async () => warningBuild();
  await f.scope.compile('c1');
  assert.equal(f.editor.state.doc.toString(), quote); assert.match(f.states.status, /PDF generated.*undefined citations/); assert(f.scope.warningAcceptance);
  await f.scope.applyDespiteWarnings();
  assert.equal(f.states.validations.length, 1); assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing.'); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'applied');
  assert.equal(f.states.saved, undefined); assert.equal(f.scope.warningAcceptance, null); assert.equal(f.states.Build.id, 'warning-candidate');
  assert.equal(f.scope.doHistory(), true); assert.equal(f.editor.state.doc.toString(), quote); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
});
for (const failure of ['compile', 'unverified', 'source', 'proposal', 'dependency', 'cancel-validation']) test(`warning override preserves source for ${failure}`, async () => {
  const f = fixture(); f.api.compile = async () => ({ ...warningBuild(), ...(failure === 'compile' ? { success: false } : {}), ...(failure === 'unverified' ? { dependenciesVerified: false } : {}) });
  await f.scope.compile('c1');
  if (['compile', 'unverified'].includes(failure)) { assert.equal(f.scope.warningAcceptance, null); assert.equal(f.editor.state.doc.toString(), quote); return; }
  if (failure === 'source') f.editor.dispatch({ changes: { from: 0, insert: 'Changed ' } });
  if (failure === 'proposal') f.scope.patch('c1', { draft: 'A different proposal.' });
  if (failure === 'dependency') f.api.validateBuild = async () => false;
  const before = f.editor.state.doc.toString();
  if (failure === 'cancel-validation') {
    const waiting = deferred<boolean>(); f.api.validateBuild = () => waiting.promise;
    const applying = f.scope.applyDespiteWarnings(); await turns(); await f.scope.cancelCompilation(); waiting.resolve(true); await applying;
  } else await f.scope.applyDespiteWarnings();
  assert.equal(f.editor.state.doc.toString(), before); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open'); assert.equal(f.states.saved, undefined);
});
for (const warnings of [false, true]) test(`bulk acceptance compiles once, ${warnings ? 'waits for explicit warnings override' : 'applies clean candidates'}, and leaves later arrivals undoable independently`, async () => {
  const f = fixture(quote + ' The proof is short.');
  const c2 = reviewTools.adoptComment(f.editor.state.doc.toString(), commentSchema.parse({ id: 'c2', title:'Proof style', explanation:'Synthetic review.', original: 'The proof is short.', replacement: 'The proof is concise.' }));
  f.editor.dispatch({ effects: stateTools.loadComments.of([...f.editor.state.field(stateTools.commentsField), c2]), annotations: Transaction.addToHistory.of(false) });
  let calls = 0;
  f.api.compile = async (request: any) => {
    calls++; assert.equal(request.text, 'The allocation is increasing. The proof is concise.');
    const incoming = { ...c2, id: 'later-arrival' };
    f.editor.dispatch({ effects: stateTools.loadComments.of([...f.editor.state.field(stateTools.commentsField), incoming]), annotations: Transaction.addToHistory.of(false) });
    return { ...warningBuild(), clean: !warnings };
  };
  await f.scope.compile(undefined, undefined, { acceptIds: ['c1', 'c2'] });
  if (warnings) { assert.equal(f.editor.state.doc.toString(), quote + ' The proof is short.'); await f.scope.applyDespiteWarnings(); }
  assert.equal(calls, 1); assert.equal(f.editor.state.doc.toString(), 'The allocation is increasing. The proof is concise.');
  assert.deepEqual(f.editor.state.field(stateTools.commentsField).map(c => c.decision), ['applied', 'applied', 'open']);
  assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(), quote + ' The proof is short.'); assert.equal(f.editor.state.field(stateTools.commentsField).length, 3);
  assert.deepEqual(f.editor.state.field(stateTools.commentsField).map(c => c.decision), ['open', 'open', 'open']);
});

test('opening another paper clears the latest outgoing Codex context', () => {
  const f = fixture(); f.states.ContextText = 'Private context for paper A';
  const next = { ...f.scope.projectRef.current, id: 'paper-b', path: '/synthetic/paper-b.tex', name: 'paper-b.tex', notices: [], text: quote };
  f.scope.load(next);
  assert.equal(f.states.ContextText, ''); assert.equal(f.states.ContextOpen, false);
  assert.equal(f.states.ReviewMode, 'continue'); assert.equal(f.states.RejectionTarget, null);
  assert.equal(f.states.ReviewHasConversation, false); assert.equal(f.states.ReviewScope, 'document');
  assert.equal(f.states.ReviewNeedsReconnect, false); assert.equal(f.states.ReviewHistoryUnavailable, false);
  assert.equal(f.states.ReviewSelection, null); assert.equal(f.states.ReviewOptionsOpen, false);
  assert.equal(f.states.PdfReview, false); assert.equal(f.states.PdfSession, null); assert.deepEqual(f.states.PdfReviewBuilds, []);
});

const previewSource = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}';
function previewFixture() {
  const f = fixture(previewSource); f.scope.preview = null;
  f.scope.setPreview = (value: any) => { f.scope.preview = typeof value === 'function' ? value(f.scope.preview) : value; f.states.Preview = f.scope.preview; };
  f.api.compile = async (request: any) => { f.states.compileRequest = request; return { id: 'preview-pdf', purpose: request.purpose, success: true, clean: true, dependenciesVerified: true, diagnostics: [] }; };
  f.api.locatePdf = async (request: any) => { f.states.locationRequest = request; return { kind: 'mapped', buildId: request.buildId, page: 2, x: 70, y: 120, width: 300, height: 12 }; };
  return f;
}
test('proposal preview never changes source, review, Undo or ordinary PDF; repeated preview revalidates its cache', async () => {
  const f = previewFixture(), before = f.editor.state;
  await f.scope.previewSuggestion();
  assert.equal(f.editor.state, before); assert.equal(f.states.Build, undefined); assert.equal(f.states.PdfText, undefined);
  assert.equal(f.states.compileRequest.purpose, 'proposal'); assert.equal(f.states.Preview.state, 'ready'); assert.equal(f.states.Preview.jump.buildId, 'preview-pdf');
  assert.equal(f.states.locationRequest.text, previewSource.replace(quote, 'The allocation is increasing.'));
  f.scope.leavePreview(); f.api.compile = async () => { throw new Error('Unchanged verified preview should use its cache'); };
  await f.scope.previewSuggestion(); assert.equal(f.states.Preview.state, 'ready'); assert.equal(f.editor.state, before);
  f.scope.writer.current.clearTimers();
});
for (const action of ['source', 'proposal', 'return', 'close', 'document']) test('delayed proposal preview cannot install a stale result after ' + action, async () => {
  const f = previewFixture(), result = deferred<any>(); f.api.compile = () => result.promise;
  const run = f.scope.previewSuggestion(); await turns();
  let stop: Promise<unknown> | undefined;
  if (action === 'source') f.editor.dispatch({ changes: { from: 0, insert: '% Current edit\n' } });
  if (action === 'proposal') f.editor.dispatch({ effects: stateTools.patchComments.of([{id:'c1',fields:{draft:'New author wording.'}}]), annotations: Transaction.addToHistory.of(false) });
  if (action === 'return') f.scope.leavePreview();
  if (action === 'close') stop = f.scope.close();
  if (action === 'document') f.scope.projectRef.current = { ...f.scope.projectRef.current, id: 'new-paper' };
  const preserved = f.editor.state.doc.toString();
  result.resolve({ id:'late-preview', success:true, clean:true, dependenciesVerified:true, diagnostics:[] });
  await run; await stop;
  assert.equal(f.editor.state.doc.toString(),preserved); assert.equal(f.states.Build,undefined); assert.equal(f.states.Preview?.build,undefined); assert.equal(f.states.locationRequest,undefined);
  f.scope.writer.current.clearTimers(); f.scope.workspaceWriter.current.clearTimers();
});
test('text-mode Preview and Accept all do not invoke TeX; PDF deletion refusal makes no build', async () => {
  const f = fixture(); f.scope.docMode='text'; f.scope.representation='text';
  f.api.compile=async()=>{throw new Error('Text actions must not compile');};
  await f.scope.previewSuggestion(); assert.equal(f.states.Preview.candidate.text,'The allocation is increasing.'); assert.equal(f.editor.state.doc.toString(),quote);
  f.scope.acceptAll(); assert.equal(f.editor.state.doc.toString(),'The allocation is increasing.'); assert(f.scope.doHistory()); assert.equal(f.editor.state.doc.toString(),quote);
  const pdf=previewFixture(); pdf.editor.dispatch({effects:stateTools.patchComments.of([{id:'c1',fields:{draft:''}}]),annotations:Transaction.addToHistory.of(false)});
  await pdf.scope.previewSuggestion(); assert.equal(pdf.states.Preview.state,'unavailable'); assert.equal(pdf.states.compileRequest,undefined);
});

test('acceptance and Save counters schedule comparisons without counting typing, Undo or Redo', async () => {
  const f = fixture();
  f.editor.dispatch({ changes: { from: quote.length, insert: ' More context.' } });
  assert.deepEqual(f.states.changeEvents, { accepted: 0, saved: 0 });
  await f.scope.acceptWithoutCompile('c1');
  assert.equal(f.states.changeEvents.accepted, 1);
  f.scope.doHistory(); f.scope.doHistory(true);
  assert.equal(f.states.changeEvents.accepted, 1);
  await f.scope.save(); assert.equal(f.states.changeEvents.saved, 1);
  f.api.save = async () => { throw new Error('Write refused'); };
  await f.scope.save(); assert.equal(f.states.changeEvents.saved, 1);
});

test('workspace PDF routes leave review and select the intended draft or candidate build', () => {
  const f = fixture(); f.scope.pdfReview = true; f.scope.build = { id: 'draft' }; f.scope.candidateBuild = { id: 'candidate' };
  f.scope.openWorkspacePdf('candidate');
  assert.equal(f.states.PdfReview, false); assert.equal(f.states.CompareOpen, false);
  assert.equal(f.states.ViewCandidate, true); assert.equal(f.scope.displayedBuild.current.id, 'candidate');
  f.scope.openWorkspacePdf('draft'); assert.equal(f.states.ViewCandidate, false); assert.equal(f.scope.displayedBuild.current.id, 'draft');
});

test('late reverse snapshot lookup cannot open a popup after leaving or replacing its view', async () => {
  const f = fixture(), wait = deferred<any>(); let popups = 0;
  f.scope.pdfReview = true; f.scope.setSourcePeek = () => popups++;
  f.api.locateSource = () => wait.promise;
  const pending = f.scope.showLatexFromPdf({ buildId: 'original', page: 1, x: 50, y: 50 }, { text: quote, title: 'Original source' });
  f.scope.snapshotView.current = 'workspace'; wait.resolve({ kind: 'mapped', from: 0, to: 3, line: 1 }); await pending;
  assert.equal(popups, 0);
});


test('a quick rejection reason is one undoable decision, leaves source unchanged and survives persistence', async () => {
  const f = fixture(); f.scope.saveRejectionReason('c1', 'Keep my wording');
  const comment = f.editor.state.field(stateTools.commentsField)[0];
  assert.equal(comment.decision, 'dismissed'); assert.equal(comment.rejectionReason, 'Keep my wording');
  assert.equal(f.editor.state.doc.toString(), quote); await f.scope.flush();
  assert.equal(f.states.writes.at(-1).review.comments[0].rejectionReason, 'Keep my wording');
  undo(f.editor); assert.equal(f.editor.state.field(stateTools.commentsField)[0].decision, 'open');
  assert.equal(f.editor.state.field(stateTools.commentsField)[0].rejectionReason, undefined);
});
test('late import previews are cancelled if window closing began during the file dialog', async () => {
  const f = fixture(), ready = deferred<any>(); let cancelled = false;
  f.api.openProject = () => ready.promise; f.api.cancelTextImport = async () => { cancelled = true; };
  const opening = f.scope.open(); await turns(); const closing = f.scope.close(); await turns();
  ready.resolve({ kind: 'text-import', id: 'preview' }); await opening; await closing;
  assert(cancelled); assert.equal(f.scope.projectRef.current.id, 'p1'); assert(f.states.events.includes('closed'));
});
