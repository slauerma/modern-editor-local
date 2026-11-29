import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ProjectService } from '../src/main/project-service.ts';
import { RecentProjectStore } from '../src/main/recent-projects.ts';
import { ReferenceService } from '../src/main/reference-service.ts';
import { AttachmentService } from '../src/main/attachment-service.ts';
import { HelpChat } from '../src/main/help-chat.ts';
import { CodexClient } from '../src/main/codex-client.ts';
import { ReviewConversations } from '../src/main/review-conversations.ts';
import { ProjectCleanup } from '../src/main/project-cleanup.ts';
import { DataCleanup } from '../src/main/data-cleanup.ts';
import { ProjectFilesService } from '../src/main/project-files.ts';
import { CompileService } from '../src/main/compile-service.ts';
import { chatInputSchema } from '../src/shared/help-chat.ts';
import { digest, writeJSON } from '../src/main/files.ts';

async function fixture(t: TestContext) {
  const root = path.resolve('.test-runs', 'paper-context-' + randomUUID()), folder = path.join(root, 'paper');
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, 'main.tex'), runtime = path.join(root, 'runtime');
  await fs.writeFile(file, 'First paper.'); await fs.mkdir(runtime);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, folder, file, runtime };
}
function services(runtime: string) {
  const projects = new ProjectService(runtime);
  const attachments = new AttachmentService({ pdfModulePath: fileURLToPath(new URL('../node_modules/pdfjs-dist/legacy/build/pdf.mjs', import.meta.url)) });
  const refs = new ReferenceService(projects, path.join(runtime, 'reference-folders'), attachments);
  const client = new CodexClient(path.join(runtime, 'chat-context'));
  client.run = async () => ({ reply: 'Recorded.', suggestion: null });
  const chats = path.join(runtime, 'help-chats');
  const chat = new HelpChat(projects, client, chats, async () => ({ version: 'test', platform: 'test', osVersion: 'test', documentation: 'Help.' }));
  const reviews = new ReviewConversations(projects, path.join(runtime, 'review-conversations'));
  const cleanup = new ProjectCleanup(projects, runtime);
  const files = new ProjectFilesService(projects, new CompileService(projects, path.join(runtime, 'builds')), refs, chats);
  return { projects, refs, chat, reviews, cleanup, files };
}

for (const legacy of [false, true]) test(`${legacy ? 'existing path-keyed' : 'folder-bound'} context follows ordinary atomic saves and stays with its physical project`, async t => {
  const { root, file, folder, runtime } = await fixture(t);
  // The previous release recorded this folder identity before creating its path-keyed stores.
  if (legacy) await new RecentProjectStore(runtime).record(file);
  const first = services(runtime), paper = await first.projects.open(file);
  assert.equal(first.projects.contextOwner(paper.id) === file, legacy);
  const external = path.join(root, 'external.txt'); await fs.writeFile(external, 'From the first project.');
  await first.refs.add(paper.id, [external]);
  const pasted = (await first.refs.paste(paper.id, { name: 'First note', text: 'A note for the first project.' })).roots.find(r => r.kind === 'paste')!;
  await first.refs.setProjectFolder(paper.id, false);
  const session = await first.refs.begin(paper.id, paper.text, 'review', () => {});
  await session.call('references_read', { fileId: 'paste-' + pasted.id });
  await first.refs.finish(session, true);
  const input = chatInputSchema.parse({ projectId: paper.id, source: '', from: 0, to: 0, paper: 'none', message: 'Question for the first project.', editorState: { pdf: 'none', unsaved: false, error: '', compilation: '' } });
  await first.chat.send({ projectId: paper.id }, (await first.chat.preview(input)).id, () => {});
  const request = { kind: 'review' as const, instruction: 'Review.', sourceHash: digest(paper.text) }, thread = randomUUID();
  await first.reviews.run(paper.id, 'continue', request, async s => { assert.equal(s.options.threadId, null); await s.options.onThread(thread); });
  const old = (await first.reviews.current(paper.id))!, originalFiles = (await first.cleanup.preview(paper.id)).files
    .filter(f => /^(help-chats|reference-folders|review-conversations|review-thread-owners)[/\\]/.test(path.relative(runtime, f.path)));
  assert(originalFiles.some(f => f.purpose.includes('Pasted reference')));
  assert(originalFiles.some(f => f.purpose.includes('Side Chat')));
  assert(originalFiles.some(f => f.purpose.includes('Sources-used')));
  assert(originalFiles.some(f => f.purpose.includes('conversation ownership')));
  await first.projects.close(paper.id);
  await fs.writeFile(file + '.new', 'First paper, edited externally.'); await fs.rename(file + '.new', file);
  const app = services(runtime), edited = await app.projects.open(file);
  assert.equal((await app.refs.state(edited.id)).roots.filter(r => r.enabled).length, 2);
  assert.equal((await app.chat.state({ projectId: edited.id })).turns[0].message, input.message);
  assert.equal((await app.refs.history(edited.id)).items[0].sources[0].name, 'First note');
  await app.reviews.run(edited.id, 'continue', request, async s => { assert.equal(s.options.threadId, thread); });
  await app.projects.close(edited.id);
  if (legacy) await fs.unlink(path.join(runtime, 'legacy-paper-context.json')); // Simulate upgrading after the folder was replaced.
  await fs.rename(folder, folder + '-original'); await fs.mkdir(folder); await fs.writeFile(file, 'Different project.');
  const fresh = await app.projects.open(file);
  assert.deepEqual((await app.refs.state(fresh.id)).roots, []);
  assert.equal((await app.refs.state(fresh.id)).projectFolder?.enabled, true);
  assert.deepEqual((await app.chat.state({ projectId: fresh.id })).turns, []);
  assert.deepEqual((await app.refs.history(fresh.id)).items, []);
  assert.deepEqual(await app.reviews.state(fresh.id), { active: null, conversations: [] });
  await assert.rejects(app.refs.inspectPaste(fresh.id, pasted.id), /no longer attached/);
  await assert.rejects(app.reviews.history(fresh.id, old.id));
  assert(!(await app.files.list(fresh.id)).items.some(i => i.name === 'Paper Side Chat' || i.path === external));
  const reader = await app.refs.begin(fresh.id, fresh.text, 'review', () => {});
  assert.deepEqual((await reader.call('references_list', {}) as any).files.map((f: any) => f.id), ['current-draft']);
  await app.refs.finish(reader, true);
  await app.reviews.run(fresh.id, 'continue', request, async s => { assert.equal(s.options.threadId, null); await s.options.onThread(randomUUID()); });
  await app.refs.paste(fresh.id, { name: 'Second note', text: 'Only for this project.' });
  await app.projects.close(fresh.id);
  await writeJSON(path.join(runtime, 'recent-projects.json'), { schemaVersion: 1, items: [] });
  const data = new DataCleanup(app.projects, runtime, app.cleanup);
  assert((await data.list('forget', 7)).papers.some(p => p.path === file));
  const clear = await data.preview([digest(file)], 'forget', 7);
  assert(clear.files.some(f => f.purpose.includes('Pasted reference')));
  assert(!clear.files.some(f => originalFiles.some(old => old.path === f.path)));
  await app.cleanup.confirm('selected-papers', clear.id);
  await fs.rename(folder, folder + '-replacement'); await fs.rename(folder + '-original', folder);
  const restored = await app.projects.open(file);
  assert.equal((await app.refs.inspectPaste(restored.id, pasted.id)).text, 'A note for the first project.');
  assert.equal((await app.chat.state({ projectId: restored.id })).turns[0].message, input.message);
  assert.equal((await app.reviews.current(restored.id))?.id, old.id);
});

test('a path-only legacy shortcut cannot adopt references without an earlier folder identity', async t => {
  const { file, runtime } = await fixture(t);
  const dir = path.join(runtime, 'reference-folders'); await fs.mkdir(dir);
  const legacy = path.join(dir, digest(file) + '.json');
  await writeJSON(legacy, { version: 1, paper: file, roots: [], projectFolderEnabled: false });
  await writeJSON(path.join(runtime, 'last-project.json'), { path: file });
  const app = services(runtime), paper = await app.projects.open(file);
  assert.equal((await app.refs.state(paper.id)).projectFolder?.enabled, true);
  assert.match(paper.notices.join(' '), /could not be matched to this folder/);
  const preview = await app.cleanup.preview(paper.id);
  assert(!preview.files.some(f => f.path === legacy));
  assert(preview.kept.some(f => f.path === legacy));
  await app.refs.setProjectFolder(paper.id, true);
  assert.equal(JSON.parse(await fs.readFile(legacy, 'utf8')).projectFolderEnabled, false);
  const restarted = services(runtime), reopened = await restarted.projects.open(file);
  assert.equal(restarted.projects.contextOwner(reopened.id), app.projects.contextOwner(paper.id));
});

test('the legacy context registry distinguishes adjacent NTFS folder IDs after reopening', async t => {
  const { file, folder, runtime } = await fixture(t);
  const prior = { path: folder, dev: 23, ino: '9007199254740992' };
  const replacement = { ...prior, ino: '9007199254740993' };
  await new RecentProjectStore(runtime).record(file, prior);
  const first = new RecentProjectStore(runtime), second = new RecentProjectStore(runtime);
  const keys = await Promise.all([first.contextOwner(file, prior, true), second.contextOwner(file, replacement, true)]);
  assert.deepEqual(keys, [file, `folder:23:9007199254740993:${file}`]);
  await second.record(file, replacement);
  const restarted = new RecentProjectStore(runtime);
  assert.equal(await restarted.contextOwner(file, prior), keys[0]);
  assert.equal(await restarted.contextOwner(file, replacement), keys[1]);
  assert(!(await fs.readdir(runtime)).some(name => name.startsWith('.legacy-paper-context-')));
});
