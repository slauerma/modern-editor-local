// Mac developer check. Use the same two editor services, CLI, provider and
// manuscript assertions as the guest; the native UI is exercised in the kit.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { channel } from 'node:diagnostics_channel';
import { randomUUID } from 'node:crypto';
import { phaseEnvironment } from './pilot-env.cjs';
import { startLoopback } from './loopback.cjs';
import { createFixtures, hash, read, anchorMatches, answerMatches, reviewInstructions, chatQuestion } from './live-data.cjs';
import { ProjectService } from '../../src/main/project-service.ts';
import { AttachmentService } from '../../src/main/attachment-service.ts';
import { ReferenceService } from '../../src/main/reference-service.ts';
import { CodexService } from '../../src/main/codex-service.ts';
import { CodexClient } from '../../src/main/codex-client.ts';
import { HelpChat } from '../../src/main/help-chat.ts';
import { chatInputSchema } from '../../src/shared/help-chat.ts';
import { managedCodexVersion } from '../../src/main/managed-codex.ts';

const script = fileURLToPath(import.meta.url), repo = path.resolve(path.dirname(script), '../..');
async function exercise(work) {
  const f = createFixtures(work), spec = read(path.join(work, 'fixture.json')), runtime = path.join(work, 'runtime');
  const projects = new ProjectService(runtime), attachments = new AttachmentService({
    pdfModulePath: path.join(repo, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')
  });
  const refs = new ReferenceService(projects, path.join(runtime, 'reference-folders'), attachments);
  const review = new CodexService(projects, path.join(runtime, 'review'), attachments, refs);
  const client = new CodexClient(path.join(runtime, 'side-chat'), undefined, undefined, undefined, path.join(runtime, 'codex-home'));
  const help = new HelpChat(projects, client, path.join(runtime, 'help-chats'),
    async () => ({ version: '1.9.0', platform: process.platform, osVersion: 'test', documentation: '' }), refs);
  help.reviewConversations = review.conversations;
  const stop = () => Promise.all([review.cancel(), client.cancel()]);
  const watchdog = setTimeout(() => { void stop(); }, 90_000);
  const completed = [];
  const listener = event => { if (event.event === 'complete') completed.push(event); };
  const events = channel('modern-editor.codex-pilot');
  events.subscribe(listener);
  try {
    const p = await projects.open(f.paper);
    const reviewId = randomUUID();
    const [c] = await review.review({ requestId: reviewId, projectId: p.id, text: p.text, from: 0, to: p.text.length,
      instructions: reviewInstructions, autoAddComments: false, conversationMode: 'fresh' }, () => {});
    assert.ok(anchorMatches(f, c), 'review anchor mismatch');
    assert.equal((await review.results.list(p.id)).items.length, 1);
    await projects.save({ projectId: p.id, text: f.corrected, review: p.review });
    const input = chatInputSchema.parse({ projectId: p.id, source: f.unsaved, from: 0, to: 0, paper: 'draft', includeReferences: true,
      message: chatQuestion, editorState: { pdf: 'none', unsaved: true, error: '', compilation: '' } });
    const preview = await help.preview(input);
    const reply = await help.send({ projectId: p.id }, preview.id, () => {});
    assert.ok(answerMatches(spec, reply.reply), 'Side Chat unsaved challenge mismatch');
    assert.equal((await fs.readFile(f.paper, 'utf8')), f.corrected);
    assert.equal((await help.state({ projectId: p.id })).turns.at(-1)?.id, reply.id);
    assert.equal((await review.conversations.history(p.id, (await review.conversations.current(p.id)).id)).items.length, 2);
    assert.deepEqual(completed.map(e => [e.requestId, e.purpose, e.draftHash]), [
      [reviewId, 'review', hash(f.original)], [reply.id, 'help', hash(f.unsaved)]
    ]);
    assert(completed.every(e => e.provider === 'loopback' && e.authenticated === false && e.policyVerified && e.matchedFinal && e.draftRead &&
      e.cliVersion === managedCodexVersion && e.turnId && e.threadId));
    assert.equal(new Set(completed.map(e => e.turnId)).size, 2);
    assert(!review.client.isBusy && !client.isBusy);
    await projects.close(p.id);
  } finally { clearTimeout(watchdog); await stop(); events.unsubscribe(listener); }
}

if (process.argv[2] === '--worker') {
  await exercise(path.resolve(process.argv[3]));
} else {
  assert.equal(process.platform, 'darwin', 'Run the Mac CLI-only check on macOS; the Windows launchers exercise the UI.');
  const parent = path.join(repo, '.test-runs');
  await fs.mkdir(parent, { recursive: true });
  const work = await fs.mkdtemp(path.join(parent, 'windows-pilot-cli-'));
  let provider;
  try {
    provider = await startLoopback(work);
    const options = { cwd: repo, stdio: ['ignore', 'inherit', 'inherit'], env: phaseEnvironment(work, 'loopback', 'review', provider.url) };
    const child = spawn(process.execPath, ['--experimental-strip-types', script, '--worker', work], options);
    const code = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
    const verified = provider.verify();
    assert.equal(code, 0, 'The CLI smoke worker failed.');
    console.log(JSON.stringify({ status: 'PASS', platform: process.platform, arch: process.arch, managedCli: managedCodexVersion,
      productionServices: ['CodexService', 'HelpChat'], persistedReview: true, persistedChat: true, originalDiskUnchangedByChat: true, matchedRequestAndDraftHashes: 2, authenticated: false, isolatedProfile: true, ...verified }));
  } finally { if (provider) await provider.close(); await fs.rm(work, { recursive: true, force: true }); }
}
