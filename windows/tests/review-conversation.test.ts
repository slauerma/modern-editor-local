import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { undo, redo } from '@codemirror/commands';
import { isolateHistory } from '@codemirror/commands';
import { ProjectService } from '../src/main/project-service.ts';
import { ReviewConversations } from '../src/main/review-conversations.ts';
import { CodexClient, ReviewReconnectRequired } from '../src/main/codex-client.ts';
import { bindReviewThread } from '../src/main/review-thread-owners.ts';
import { CodexService, replyOutputSchema } from '../src/main/codex-service.ts';
import { digest } from '../src/main/files.ts';
import { commentSchema } from '../src/shared/contracts.ts';
import { reviewDecisions } from '../src/shared/review-conversation.ts';
import { rejectionContext } from '../src/shared/rejected-suggestions.ts';
import { usageSince, type UsageRecord } from '../src/shared/usage.ts';
import { initialState, commentsField, patchComments } from '../src/renderer/editor-state.ts';
import { SectionReview, reviewSections, type SavedSectionReview } from '../src/shared/section-review.ts';
import { HelpChat } from '../src/main/help-chat.ts';
import { chatInputSchema } from '../src/shared/help-chat.ts';

async function fixture(t: any) {
  const root = path.resolve('.test-runs', 'continuity-' + randomUUID()), file = path.join(root, 'paper.tex');
  await fs.mkdir(root, { recursive: true }); await fs.writeFile(file, 'Disk draft.');
  const projects = new ProjectService(path.join(root, 'runtime')), paper = await projects.open(file);
  const directory = path.join(root, 'runtime/review-conversations'), store = new ReviewConversations(projects, directory);
  const cli = path.join(root, 'runtime/codex'); await fs.mkdir(cli, { recursive: true });
  await fs.writeFile(path.join(cli, 'new-version'), '');
  const client = new CodexClient(cli, path.resolve('tests/fixtures/fake-codex.mjs'));
  t.after(async () => { await client.cancel(); await fs.rm(root, { recursive: true, force: true }); });
  const request = { kind: 'review' as const, instruction: 'Review the argument.', sourceHash: digest('Current unsaved draft.') };
  const requests = async () => JSON.parse(await fs.readFile(path.join(cli, 'requests.json'), 'utf8'));
  const run = (mode: 'continue' | 'fresh' = 'continue', prompt = 'normal', currentStore = store) => currentStore.run(paper.id, mode, request, async session => {
    await session.prompt(prompt);
    return client.run(prompt, replyOutputSchema, () => {}, 'medium', false, session.reader(), { conversation: session.options });
  });
  return { root, file, projects, paper, directory, store, cli, client, request, requests, run };
}

test('a backend review thread belongs to one paper even when two windows claim it together', async t => {
  const f = await fixture(t), thread = randomUUID(), other = path.join(f.root, 'second.tex');
  const [first, second] = await Promise.allSettled([
    bindReviewThread(f.directory, thread, f.file, false),
    bindReviewThread(f.directory, thread, other, false)
  ]);
  assert.equal(first.status, 'fulfilled');
  assert(second.status === 'rejected' && second.reason instanceof ReviewReconnectRequired);
  await bindReviewThread(f.directory, thread, f.file, true);
  await assert.rejects(bindReviewThread(f.directory, thread, other, true), ReviewReconnectRequired);
});

test('adopting a legacy thread checks the earlier threads of other papers', async t => {
  const f = await fixture(t), thread = randomUUID(), other = path.join(f.root, 'second.tex');
  const folder = path.join(f.directory, digest(other), randomUUID());
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'conversation.json'), JSON.stringify({
    owner: other, threadStore: 'me', threadId: randomUUID(), previousThreads: [{ store: 'me', id: thread }]
  }));
  await assert.rejects(bindReviewThread(f.directory, thread, f.file, true), ReviewReconnectRequired);
  await bindReviewThread(f.directory, thread, other, true);
});

test('persistent review resumes across app-server and store restarts; Fresh preserves inspectable earlier history', async t => {
  const f = await fixture(t), usage: UsageRecord[] = []; f.client.usageRecord = r => usage.push(r);
  for (const flag of ['usage-events', 'cumulative-usage']) await fs.writeFile(path.join(f.cli, flag), '');
  await f.run();
  const first = (await f.store.state(f.paper.id)).active!, calls = await f.requests();
  assert.equal(calls.find((r: any) => r.method === 'thread/start').params.ephemeral, false);
  const restored = new ReviewConversations(f.projects, f.directory);
  await f.run('continue', 'normal', restored);
  const resumed = await f.requests(), resume = resumed.find((r: any) => r.method === 'thread/resume');
  assert(resume); assert.equal(resume.params.threadId, '00000000-0000-4000-8000-000000000001');
  assert(!resumed.some((r: any) => r.method === 'thread/start'));
  for (const key of ['ephemeral', 'dynamicTools', 'environments', 'selectedCapabilityRoots']) assert.equal(resume.params[key], undefined);
  assert.equal(resume.params.approvalPolicy, 'never'); assert.equal(resume.params.sandbox, 'read-only');
  assert.equal(resume.params.config.web_search, 'disabled');
  assert.deepEqual(usage.map(r => [r.reviewMode, r.tokens?.totalTokens]), [['fresh', 120], ['continue', 120]]);
  assert.equal((await restored.current(f.paper.id))?.id, first.id);
  assert.equal((await restored.history(f.paper.id, first.id)).items.length, 2);
  await f.run('fresh');
  const state = await restored.state(f.paper.id);
  assert.equal(state.conversations.length, 2); assert.notEqual(state.active!.id, first.id);
  const old = await restored.history(f.paper.id, first.id);
  assert.match(await restored.inspect(f.paper.id, first.id, old.items[0].id), /Precise.*advice/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Disk draft.');
});

test('Side Chat notes commit during a review and survive concurrent thread and final metadata writes', async t => {
  const f = await fixture(t);
  let started!: (session: any) => void, finish!: () => void;
  const ready = new Promise<any>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  const review = f.store.run(f.paper.id, 'continue', f.request, async session => {
    started(session); await held; return { comments: [] };
  });
  const session = await ready, active = (await f.store.current(f.paper.id))!;
  const note = { ...f.request, kind: 'paper-chat' as const, instruction: 'Keep the notation.' };
  await Promise.all([
    f.store.addPaperChat(f.paper.id, active.id, note, { reply: 'Understood.' }),
    session.options.onThread('parallel-review')
  ]);
  assert.deepEqual((await f.store.history(f.paper.id, active.id)).items.map(e => e.status), ['complete', 'pending']);
  finish();
  await Promise.all([review, f.store.addPaperChat(f.paper.id, active.id, { ...note, instruction: 'Keep the title.' }, { reply: 'Yes.' })]);
  const restored = new ReviewConversations(f.projects, f.directory);
  const history = await restored.history(f.paper.id, active.id);
  assert.equal(history.items.length, 3); assert(history.items.every(e => e.status === 'complete'));
  assert.equal((await restored.current(f.paper.id))!.requests, 1);
  assert.equal((await restored.paperChatNotes(f.paper.id, active.id)).total, 2);
  const turns = await Promise.all(history.items.map(e => restored.inspect(f.paper.id, active.id, e.id).then(JSON.parse)));
  assert.equal(new Set(turns.map(t => t.sequence)).size, 3);
  await restored.run(f.paper.id, 'continue', f.request, async session => { assert.equal(session.options.threadId, 'parallel-review'); });
});

test('missing or wrong resumed thread fails before sending source, without silently starting fresh', async t => {
  const f = await fixture(t); await f.run(); const active = (await f.store.current(f.paper.id))!;
  for (const flag of ['wrong-resume', 'missing-thread']) {
    await fs.writeFile(path.join(f.cli, flag), '');
    await assert.rejects(f.run('continue', 'PRIVATE CURRENT SOURCE'), /Reconnect review|different review/);
    const calls = await f.requests();
    assert(!calls.some((r: any) => r.method === 'turn/start' || r.method === 'thread/start'));
    assert.equal((await f.store.current(f.paper.id))!.id, active.id);
    await fs.unlink(path.join(f.cli, flag));
  }
  assert.equal((await f.store.history(f.paper.id, active.id)).items[0].status, 'failed');
  await f.run('fresh'); assert.notEqual((await f.store.current(f.paper.id))!.id, active.id);
});

test('unknown usage after an interrupted report stays unknown rather than recounting a previous turn', async t => {
  const f = await fixture(t), usage: UsageRecord[] = []; f.client.usageRecord = r => usage.push(r);
  for (const flag of ['usage-events', 'cumulative-usage']) await fs.writeFile(path.join(f.cli, flag), '');
  await f.run(); await fs.unlink(path.join(f.cli, 'usage-events'));
  await f.run(); // A completed turn with no usage notification.
  await fs.writeFile(path.join(f.cli, 'usage-events'), '');
  await f.run(); await f.run();
  assert.deepEqual(usage.map(r => r.tokens?.totalTokens ?? null), [120, null, null, 120]);
  assert.equal(usageSince({ totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }, { totalTokens: 120, inputTokens: 100, cachedInputTokens: 30, outputTokens: 20, reasoningOutputTokens: 10 }), null);
});

test('continuation uses current model and effort choices, including returning to Codex default', async t => {
  const f = await fixture(t); await fs.writeFile(path.join(f.cli, 'gpt6-models'), '');
  f.client.setModel('gpt-6.1-sol'); await f.run();
  f.client.setModel('gpt-6-luna'); await f.run();
  assert.equal((await f.requests()).find((r: any) => r.method === 'thread/resume').params.model, 'gpt-6-luna');
  f.client.setModel(null); await f.run();
  assert.equal((await f.requests()).find((r: any) => r.method === 'thread/resume').params.model, 'fixture-model');
  assert.equal((await f.store.state(f.paper.id)).conversations.length, 1);
});

test('cancellation keeps prior exchanges and the same resumable paper thread', async t => {
  const f = await fixture(t); await f.run(); const active = (await f.store.current(f.paper.id))!;
  let signal!: () => void; const started = new Promise<void>(r => { signal = r; });
  f.client.once('notification', () => {}); // Listener below watches the exact model turn.
  const listener = (event: any) => { if (event.method === 'turn/started') signal(); };
  f.client.on('notification', listener);
  const waiting = f.run('continue', 'wait'); const rejected = assert.rejects(waiting, /cancel/);
  await started; await f.client.cancel(); await rejected; f.client.removeListener('notification', listener);
  assert.equal((await f.store.current(f.paper.id))!.id, active.id);
  assert.deepEqual((await f.store.history(f.paper.id, active.id)).items.map(t => t.status), ['failed', 'complete']);
  await f.run(); assert.equal((await f.store.current(f.paper.id))!.requests, 3);
});

test('history tools stay within this paper and conversation and use the current reading grant', async t => {
  const f = await fixture(t); await f.run(); const first = (await f.store.current(f.paper.id))!;
  const oldId = (await f.store.history(f.paper.id, first.id)).items[0].id;
  const other = path.join(f.root, 'other.tex'); await fs.writeFile(other, 'Different.');
  const otherPaper = await f.projects.open(other);
  await assert.rejects(f.store.inspect(otherPaper.id, first.id, oldId));
  f.paper = await f.projects.open(f.file);
  await assert.rejects(f.store.inspect(f.paper.id, '../outside', oldId));
  await f.store.run(f.paper.id, 'fresh', f.request, async session => {
    const reader = session.reader({ tools: [], cancel: async () => {}, call: async () => { throw new Error('Folder access is disabled now.'); } });
    await assert.rejects(reader.call('review_history', { requestId: oldId }), /ENOENT/);
    await assert.rejects(reader.call('references_read', { fileId: 'old-file-id' }), /disabled now/);
    const current = await reader.call('review_history', {}) as any;
    assert.equal(current.items.length, 1);
    await assert.rejects(reader.call('review_history', { requestId: '../../secrets' }));
    await reader.cancel(); await assert.rejects(reader.call('review_history', {}), /cancelled/);
    return { comments: [] };
  });
  assert.equal((await f.store.history(f.paper.id, first.id)).items.length, 1);
});

test('an unreadable active pointer is preserved and Fresh is an explicit escape', async t => {
  const f = await fixture(t); await f.run(); const first = (await f.store.current(f.paper.id))!;
  const pointer = path.join(f.directory, digest(f.projects.contextOwner(f.paper.id)), 'active.json'); await fs.writeFile(pointer, 'broken');
  await assert.rejects(f.store.run(f.paper.id, 'continue', f.request, async () => {}), /preserved.*Fresh/);
  assert.equal(await fs.readFile(pointer, 'utf8'), 'broken');
  await f.run('fresh');
  assert.equal((await f.store.history(f.paper.id, first.id)).items.length, 1);
  const preserved = (await fs.readdir(path.dirname(pointer))).filter(name => name.startsWith('active-unreadable-'));
  assert.equal(preserved.length, 1);
  assert.equal(await fs.readFile(path.join(path.dirname(pointer), preserved[0]), 'utf8'), 'broken');
});

test('a damaged active conversation can start Fresh without altering its failed record or saved exchanges', async t => {
  const f = await fixture(t);
  const active = await f.store.run(f.paper.id, 'continue', f.request, async () => 'A saved answer.');
  assert.equal(active, 'A saved answer.');
  const first = (await f.store.current(f.paper.id))!, turn = (await f.store.history(f.paper.id, first.id)).items[0];
  const dir = path.join(f.directory, digest(f.projects.contextOwner(f.paper.id)), first.id), broken = path.join(dir, 'conversation.json'), entry = path.join(dir, 'turn-' + turn.id + '.json');
  const original = await fs.readFile(entry);
  await fs.writeFile(broken, 'unreadable metadata');
  await assert.rejects(f.store.state(f.paper.id), /Choose Fresh review/);
  await f.store.run(f.paper.id, 'fresh', f.request, async session => { assert.equal(session.options.threadId, null); return 'New answer.'; });
  assert.notEqual((await f.store.current(f.paper.id))!.id, first.id);
  assert.equal(await fs.readFile(broken, 'utf8'), 'unreadable metadata');
  assert.deepEqual(await fs.readFile(entry), original);
});

test('resuming sections after Fresh and a restart sends the saved section to its original conversation and history', async t => {
  const f = await fixture(t), text = '\\section{First}\nFirst claim.\n\\section{Second}\nSecond claim.';
  const draft = { text, instructions: 'Check grammar.', conversationMode: 'fresh' as const, localEditsOnly: true };
  const requests: { owner: string; thread: string | null; draft: string; passage: string; instruction: string }[] = [];
  const client = (projects: ProjectService) => {
    const service = new CodexService(projects, f.cli);
    service.client.run = async (prompt, _schema, _progress, _effort, _fast, reader, options) => {
      const context = JSON.parse(prompt), conversation = options!.conversation!;
      const read = await reader!.call('references_read', { fileId: 'current-draft' }) as { excerpts: { text: string }[] };
      const draft = read.excerpts[0].text;
      requests.push({ owner: context.reviewConversation.id, thread: conversation.threadId, draft, passage: draft.slice(context.scope.from, context.scope.to), instruction: context.authorInstructions });
      await conversation.onThread(conversation.threadId ?? 'synthetic-' + requests.length);
      return { comments: [] };
    };
    return service;
  };
  const sections = async (service: CodexService, paperId: string, saved: SavedSectionReview, stop: boolean) => {
    const runner = new SectionReview({ request: request => service.review(request, () => {}), delivered: async () => { if (stop) await runner.stop(); }, cancel: () => service.cancel(), changed: () => {} });
    await runner.run({ projectId: paperId, sectionRunId: saved.id, text: saved.text, instructions: saved.instructions, conversationMode: saved.conversationMode, localEditsOnly: saved.localEditsOnly }, saved.completed);
  };
  const service = client(f.projects), start = await service.beginSectionReview(f.paper.id, draft);
  assert.equal(requests.length, 0);
  await sections(service, f.paper.id, start, true);
  const paused = (await service.savedSectionReview(f.paper.id))!;
  assert.equal(paused.completed, 1); assert.equal(paused.conversationId, start.conversationId);
  const newer = 'A different unsaved draft for exposition.';
  await f.projects.persist({ projectId: f.paper.id, text: newer, review: f.paper.review });
  await service.review({ projectId: f.paper.id, text: newer, from: 0, to: newer.length, instructions: 'Check exposition.', conversationMode: 'fresh' }, () => {});
  const other = (await service.conversations.current(f.paper.id))!.id;
  const projects = new ProjectService(path.join(f.root, 'runtime')), reopened = await projects.open(f.file);
  assert.equal(reopened.text, newer);
  const resumed = client(projects), saved = (await resumed.savedSectionReview(reopened.id))!;
  assert.equal((await resumed.conversations.current(reopened.id))!.id, other);
  assert.equal(saved.resumeProblem, undefined);
  await sections(resumed, reopened.id, saved, false);
  assert.deepEqual(requests, [
    { owner: start.conversationId, thread: null, draft: text, passage: '\\section{First}\nFirst claim.\n', instruction: draft.instructions },
    { owner: other, thread: null, draft: newer, passage: newer, instruction: 'Check exposition.' },
    { owner: start.conversationId, thread: 'synthetic-1', draft: text, passage: '\\section{Second}\nSecond claim.', instruction: draft.instructions }
  ]);
  assert.notEqual(other, start.conversationId);
  assert.deepEqual((await resumed.conversations.history(reopened.id, start.conversationId)).items.map(item => item.instruction), [draft.instructions, draft.instructions]);
  assert.deepEqual((await resumed.conversations.history(reopened.id, other)).items.map(item => item.instruction), ['Check exposition.']);
  assert.equal((await resumed.conversations.current(reopened.id))!.id, start.conversationId);
  assert.equal(await resumed.savedSectionReview(reopened.id), null);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Disk draft.');
});

test('unidentified section checkpoints need an explicit fresh review and retain the snapshot, progress and run identity', async t => {
  const f = await fixture(t), service = new CodexService(f.projects, f.cli);
  const draft = { text: '\\section{One}\nFirst.\n\\section{Two}\nSecond.', instructions: 'Check the claims.', conversationMode: 'continue' as const, localEditsOnly: true };
  const start = await service.beginSectionReview(f.paper.id, draft);
  const file = path.join(await f.projects.stateDirectory(f.paper.id), 'section-review.json');
  const [first, second] = reviewSections(draft.text);
  let requests = 0;
  service.client.run = async () => { requests++; return { comments: [] }; };
  await service.review({ ...draft, ...first, sectionRunId: start.id, projectId: f.paper.id }, () => {});
  const saved = (await service.savedSectionReview(f.paper.id))!;
  const legacy = { ...saved }; delete legacy.conversationId;
  for (const value of [legacy, { ...saved, conversationId: randomUUID() }]) {
    await fs.writeFile(file, JSON.stringify(value));
    assert((await service.savedSectionReview(f.paper.id))?.resumeProblem);
    await assert.rejects(service.review({ ...draft, ...second, sectionRunId: start.id, projectId: f.paper.id }, () => {}), /Start fresh review of saved draft/);
    assert.equal(requests, 1);
  }
  const recovered = await service.freshSectionReview(f.paper.id, start.id);
  assert.equal(recovered.id, start.id); assert.equal(recovered.text, draft.text);
  assert.equal(recovered.instructions, draft.instructions); assert.equal(recovered.completed, 1);
  assert.notEqual(recovered.conversationId, start.conversationId); assert.equal(requests, 1);
  await service.review({ ...draft, ...second, sectionRunId: start.id, projectId: f.paper.id }, () => {});
  assert.equal(requests, 2); assert.equal((await service.conversations.history(f.paper.id, start.conversationId)).items.length, 1);
  assert.equal((await service.conversations.current(f.paper.id))!.id, recovered.conversationId);
  assert.equal(await service.savedSectionReview(f.paper.id), null);
});

test('review service refreshes current unsaved source, saved instructions, decisions and paper-chat notes on continuation', async t => {
  const f = await fixture(t), service = new CodexService(f.projects, path.join(f.root, 'runtime/codex'));
  const captured: any[] = [];
  service.client.run = async (prompt, _schema, _progress, _effort, _fast, reader, options) => {
    assert(reader?.tools.some(t => t.name === 'review_history'));
    const draft = await reader!.call('references_read', { fileId: 'current-draft' });
    const guidance = await reader!.call('references_read', { fileId: 'paper-instructions' });
    const decisions = await reader!.call('references_read', { fileId: 'review-decisions' });
    const history = await reader!.call('review_history', { query: 'Keep the teaching example' });
    captured.push({ prompt: JSON.parse(prompt), thread: options?.conversation?.threadId, draft, guidance, decisions, history });
    await options!.conversation!.onThread('persisted-native-id');
    return { comments: [] };
  };
  const request = { projectId: f.paper.id, text: 'Unsaved first version.', from: 0, to: 22, instructions: 'Check the argument.' };
  request.to = request.text.length;
  await service.review(request, () => {});
  const paper = f.projects.get(f.paper.id);
  paper.paperInstructions = 'Preserve my notation.';
  paper.review.comments = [commentSchema.parse({ id: 'rejected', title: 'Change terminology', explanation: 'The model prefers a new word.', original: 'first', replacement: 'initial', decision: 'dismissed', rejectionReason: 'This is a technical term.' })];
  const active = (await service.conversations.current(f.paper.id))!;
  await service.conversations.addPaperChat(f.paper.id, active.id, { kind: 'paper-chat', instruction: 'Keep the teaching example.', sourceHash: digest(request.text) }, { reply: 'Understood.' });
  await service.review({ ...request, text: 'Unsaved newer version.', instructions: 'More comments.' }, () => {});
  const next = captured[1];
  assert.equal(next.thread, 'persisted-native-id'); assert.equal(next.draft.excerpts[0].text, 'Unsaved newer version.');
  assert.doesNotMatch(JSON.stringify(next.prompt), /Unsaved newer version|Preserve my notation|technical term|teaching example/);
  assert.match(next.guidance.excerpts[0].text, /Preserve my notation/); assert.match(next.decisions.excerpts[0].text, /This is a technical term/);
  assert.equal(next.history.items[0].instruction, 'Keep the teaching example.');
  await service.review({ ...request, conversationMode: 'fresh' }, () => {});
  assert.equal(captured[2].thread, null); assert.equal(captured[2].history.items.length, 0);
  assert.match(captured[2].decisions.excerpts[0].text, /This is a technical term/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Disk draft.');
});

test('author rejection reasons persist in comments and Undo; a model explanation never becomes the author reason', () => {
  const c = commentSchema.parse({ id: 'one', title: 'Typo', explanation: 'A grammar improvement.', original: 'are', replacement: 'is', from: 6, to: 9, validity: 'current' });
  let state = initialState('There are one.', [c]);
  state = state.update({ effects: patchComments.of([{ id: c.id, fields: { decision: 'dismissed', rejectionReason: 'Intentional quotation.' } }]), annotations: isolateHistory.of('full') }).state;
  const rejected = state.field(commentsField);
  assert.equal(commentSchema.parse(JSON.parse(JSON.stringify(rejected[0]))).rejectionReason, 'Intentional quotation.');
  assert.equal(rejectionContext(rejected).items[0].authorReason, 'Intentional quotation.');
  assert.equal(rejectionContext(rejected).items[0].suggestionExplanation, 'A grammar improvement.');
  assert(undo({ state, dispatch: tr => { state = tr.state; } })); assert.deepEqual(JSON.parse(JSON.stringify(state.field(commentsField))), [c]);
  assert(redo({ state, dispatch: tr => { state = tr.state; } })); assert.deepEqual(state.field(commentsField), rejected);
  assert.equal(state.doc.toString(), 'There are one.');
  assert.equal(reviewDecisions([{ ...rejected[0], decision: 'open' }]).items[0].authorReason, undefined);
  assert.equal(rejectionContext([{ ...c, decision: 'dismissed' }]).items[0].authorReason, undefined);
});

test('only paper Side Chat exchanges become active review notes; sharing failures preserve the answer', async t => {
  const f = await fixture(t); await f.run(); const id = (await f.store.current(f.paper.id))!.id;
  const client = new CodexClient(path.join(f.root, 'chat'));
  client.run = async () => ({ reply: 'Keep the example and its notation.', suggestions: [] });
  const chat = new HelpChat(f.projects, client, path.join(f.root, 'runtime/chat'), async () => ({ version: '1.7.0', platform: 'darwin', osVersion: '26', documentation: 'Editor help.' }));
  chat.reviewConversations = f.store;
  const input = chatInputSchema.parse({ projectId: f.paper.id, source: 'Current draft.', from: 0, to: 0, paper: 'draft', message: 'Keep the teaching example.', editorState: { pdf: 'none', unsaved: true, error: '', compilation: '' } });
  const ask = async (value = input) => { const p = await chat.preview(value); return chat.send({ projectId: value.projectId }, p.id, () => {}); };
  await ask(); assert.equal((await f.store.paperChatNotes(f.paper.id, id)).items[0].question, input.message);
  await ask(chatInputSchema.parse({ ...input, projectId: null, source: '', paper: 'none', message: 'How do I save?' }));
  await ask(chatInputSchema.parse({ ...input, paper: 'none', includeReferences: false, includeComment: false, message: 'No paper context.' }));
  assert.equal((await f.store.paperChatNotes(f.paper.id, id)).total, 1);
  f.store.addPaperChat = async () => { throw new Error('Synthetic history write failure.'); };
  const answer = await ask(); assert.equal(answer.status, 'complete'); assert.match(answer.error!, /could not be shared/);
  assert.equal((await chat.state({ projectId: f.paper.id })).turns.at(-1)!.reply, 'Keep the example and its notation.');
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Disk draft.');
});

test('a Side Chat reply arriving after Fresh stays with the review active when the question was sent', async t => {
  const f = await fixture(t);
  const startReview = () => f.store.run(f.paper.id, 'fresh', f.request, async () => ({ comments: [] }));
  const client = new CodexClient(path.join(f.root, 'chat'));
  const chat = new HelpChat(f.projects, client, path.join(f.root, 'chats'), async () => ({ version: 'test', platform: 'darwin', osVersion: 'test', documentation: '' }));
  chat.reviewConversations = f.store;
  const input = chatInputSchema.parse({ projectId: f.paper.id, source: f.paper.text, paper: 'draft', from: 0, to: 0, message: 'Explain this paragraph.', editorState: { pdf: 'none', unsaved: false, error: '', compilation: '' } });
  for (const alreadyReviewing of [false, true]) {
    const original = await f.store.current(f.paper.id);
    assert.equal(!!original, alreadyReviewing);
    let started!: () => void, finish!: () => void;
    const begun = new Promise<void>(resolve => { started = resolve; }), held = new Promise<void>(resolve => { finish = resolve; });
    client.run = async () => { started(); await held; return { reply: 'The opening sentence gives the assumption.', suggestions: [] }; };
    const preview = await chat.preview(input);
    const reply = chat.send({ projectId: f.paper.id }, preview.id, () => {});
    await begun;
    try { await startReview(); }
    finally { finish(); }
    assert.equal((await reply).status, 'complete');
    const fresh = (await f.store.current(f.paper.id))!;
    assert.equal((await f.store.paperChatNotes(f.paper.id, fresh.id)).total, 0);
    if (original) assert.equal((await f.store.paperChatNotes(f.paper.id, original.id)).total, 1);
  }
  assert.equal((await chat.state({ projectId: f.paper.id })).turns.length, 2);
});

test('reassessment history reports the outcome of validating and saving the selected passage', async t => {
  const f = await fixture(t), service = new CodexService(f.projects, path.join(f.root, 'runtime/codex'));
  const old = commentSchema.parse({ id: 'earlier', title: 'Clarify', explanation: 'Explain the term.', original: 'Earlier wording', replacement: 'First wording', decision: 'open', validity: 'stale' });
  await f.projects.persist({ projectId: f.paper.id, text: f.paper.text, review: { ...f.paper.review, comments: [old] } });
  const request = { projectId: f.paper.id, text: f.paper.text, from: 0, to: 4, instructions: 'Reassess this passage.', reassessCommentId: old.id };
  const suggestion = { title: 'Use a specific term', explanation: 'Name the format.', original: 'draft', replacement: 'version', before: '', after: '', packages: [] };
  service.client.run = async (_p, _s, _progress, _e, _f, reader) => {
    assert(!reader?.tools.some(tool => tool.name === 'publish_comments'));
    return { comments: [suggestion] };
  };
  const failed = randomUUID();
  await assert.rejects(service.review({ ...request, requestId: failed }, () => {}), /did not quote the selected passage/);
  const active = (await service.conversations.current(f.paper.id))!;
  const [entry] = (await service.conversations.history(f.paper.id, active.id)).items;
  const exchange = await service.conversations.exchange(f.paper.id, active.id, entry.id);
  assert.equal(exchange.status, 'failed');
  assert.equal(exchange.suggestions.length, 0);
  assert.equal((await service.results.forRequests(f.paper.id, [failed])).items.length, 0);
  assert.equal(f.projects.get(f.paper.id).review.comments[0].decision, 'open');
  for (const comments of [[{ ...suggestion, original: 'Disk' }], []]) {
    service.client.run = async () => ({ comments });
    const id = randomUUID();
    assert.equal((await service.review({ ...request, requestId: id }, () => {})).length, comments.length);
    const [latest] = (await service.conversations.history(f.paper.id, active.id)).items;
    assert.equal(latest.status, 'complete');
    assert.equal((await service.results.forRequests(f.paper.id, [id])).items.length, 1);
  }
});

test('a discussion answer rejected by the editor is marked failed in review history', async t => {
  const f = await fixture(t), service = new CodexService(f.projects, path.join(f.root, 'runtime/codex'));
  await service.conversations.run(f.paper.id, 'fresh', f.request, async () => ({ comments: [] }));
  const active = (await service.conversations.current(f.paper.id))!;
  const comment = commentSchema.parse({ id: 'old', title: 'Term', explanation: 'Choose a term.', original: 'Disk', replacement: 'Stored' });
  const request = { projectId: f.paper.id, text: f.paper.text, comment, action: 'alternatives' as const, message: 'Give two alternative wordings.', requestId: randomUUID() };
  service.client.run = async () => ({ reply: 'One idea.', replacement: 'Other', packages: [] });
  await assert.rejects(service.reply(request, () => {}), /explanation-only contract/);
  const [entry] = (await service.conversations.history(f.paper.id, active.id)).items;
  assert.equal(entry.status, 'failed');
  assert.equal((await service.results.forRequests(f.paper.id, [request.requestId])).items.length, 0);
  service.client.run = async () => ({ reply: 'Keep the current term.', replacement: null, packages: [], alternatives: [] });
  const answer = await service.reply({ ...request, requestId: randomUUID() }, () => {});
  assert.equal(answer.reply, 'Keep the current term.');
  assert.equal((await service.conversations.history(f.paper.id, active.id)).items[0].status, 'complete');
});

test('section review starts Fresh only once, then continues the same fixed snapshot', async () => {
  const requests: any[] = [], text = '\\section{A}\nFirst.\n\\section{B}\nSecond.';
  const runner = new SectionReview({ request: async r => { requests.push(r); }, delivered: async () => {}, cancel: async () => {}, changed: () => {} });
  await runner.run({ projectId: randomUUID(), text, instructions: 'Review.', conversationMode: 'fresh' });
  assert.deepEqual(requests.map(r => r.conversationMode), ['fresh', 'continue']);
  assert(requests.every(r => r.text === text)); assert.equal(requests[1].from, text.indexOf('\\section{B}'));
});


test('legacy review reconnect preserves every exchange and the old thread identity without resuming a shared thread', async t => {
  const f = await fixture(t); await f.run();
  const active = (await f.store.current(f.paper.id))!;
  const folder = path.join(f.directory, digest(f.projects.contextOwner(f.paper.id)), active.id), file = path.join(folder, 'conversation.json');
  const legacy = JSON.parse(await fs.readFile(file, 'utf8')); delete legacy.threadStore;
  await fs.writeFile(file, JSON.stringify(legacy));
  const history = await f.store.history(f.paper.id, active.id);
  const before = await Promise.all(history.items.map(x => fs.readFile(path.join(folder, `turn-${x.id}.json`), 'utf8')));
  assert.equal((await f.store.current(f.paper.id))!.needsReconnect, true);
  let called = false;
  await assert.rejects(f.store.run(f.paper.id, 'continue', f.request, async () => { called = true; }), /Reconnect review/);
  assert.equal(called, false);
  const restored = new ReviewConversations(f.projects, f.directory);
  const state = await restored.reconnect(f.paper.id);
  assert.equal(state.active!.id, active.id); assert.equal(state.active!.requests, active.requests);
  assert.equal(state.active!.needsReconnect, false);
  assert.deepEqual(await Promise.all(history.items.map(x => fs.readFile(path.join(folder, `turn-${x.id}.json`), 'utf8'))), before);
  const meta = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(meta.threadId, null); assert.equal(meta.tokens, null);
  assert.equal(meta.previousThreads[0].id, legacy.threadId); assert.equal(meta.previousThreads[0].store, 'legacy');
  await restored.run(f.paper.id, 'continue', f.request, async session => {
    assert.equal(session.options.threadId, null);
    assert.equal((session.context as any).reconnected, true);
    assert.match((session.context as any).history.instructions, /Read this history index/);
    const reader = session.reader();
    const saved = await reader.call('review_history', { requestId: history.items[0].id });
    assert.match(JSON.stringify(saved), /Precise.*advice/);
    await session.options.onThread('private-restored-thread');
    return { comments: [] };
  });
  await restored.run(f.paper.id, 'continue', f.request, async session => { assert.equal(session.options.threadId, 'private-restored-thread'); });
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Disk draft.');
});

test('writer conflict offers recovery, does not retry or send a turn, and preserves earlier results', async t => {
  const f = await fixture(t); await f.run();
  const active = (await f.store.current(f.paper.id))!;
  await fs.writeFile(path.join(f.cli, 'writer-conflict'), '');
  await assert.rejects(f.run(), /Reconnect review/);
  const calls = await f.requests();
  assert.equal(calls.filter((x: any) => x.method === 'thread/resume').length, 1);
  assert(!calls.some((x: any) => ['thread/start', 'turn/start'].includes(x.method)));
  assert.equal((await f.store.current(f.paper.id))!.needsReconnect, true);
  await f.store.reconnect(f.paper.id);
  await f.run();
  assert.equal((await f.store.current(f.paper.id))!.id, active.id);
  assert.deepEqual((await f.store.history(f.paper.id, active.id)).items.map(x => x.status), ['complete', 'failed', 'complete']);
});

test('reconnect refuses an in-flight review, including before its first disk read completes', async t => {
  const f = await fixture(t);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const run = f.store.run(f.paper.id, 'continue', f.request, () => pending);
  await assert.rejects(f.store.reconnect(f.paper.id), /Finish or stop/);
  finish(); await run;
  await f.store.reconnect(f.paper.id); // already disconnected is a harmless no-op
});
