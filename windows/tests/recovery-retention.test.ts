import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ProjectService } from '../src/main/project-service.ts';
import { commentSchema } from '../src/shared/contracts.ts';
import { atomicWrite, digest } from '../src/main/files.ts';
import { inspectSourceRecovery } from '../src/main/source-export.ts';

async function fixture() {
  await fs.mkdir('.test-runs', { recursive: true });
  const root = await fs.mkdtemp(path.resolve('.test-runs/recovery-retention-'));
  const file = path.join(root, 'main.tex'), text = 'A synthetic manuscript.';
  await fs.writeFile(file, text);
  const service = new ProjectService(path.join(root, 'cache')), project = await service.open(file);
  const review = { ...project.review, comments: [commentSchema.parse({ id: 'c1', title: 'Wording', explanation: 'Synthetic comment.', original: text, replacement: 'A concise manuscript.' })] };
  const recovery = path.join(await service.stateDirectory(project.id), 'recovery');
  return { root, file, text, service, project, review, recovery };
}
test('repeated unchanged Saves retain one recovery archive despite revision and review timestamp changes', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 25; i++) await f.service.save({ projectId: f.project.id, text: f.text, review: { ...f.review, updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z` } });
    const archives = (await fs.readdir(f.recovery)).filter(n => n.startsWith('conflict-'));
    assert.equal(archives.length, 1);
    const archived = JSON.parse(await fs.readFile(path.join(f.recovery, archives[0]), 'utf8'));
    assert.equal(archived.text, f.text);
    assert.equal(archived.review.comments[0].replacement, 'A concise manuscript.');
    assert.equal((await f.service.open(f.file)).text, f.text);
  } finally { await fs.rm(f.root, { recursive: true, force: true }); }
});
test('recovery deduplication preserves changes to proposals, notes, decisions, messages, source and disk baseline', async () => {
  const f = await fixture();
  try {
    const changes = [{ replyDraft: 'Keep this author note.' }, { replacement: 'A changed proposal.' },
      { draft: 'An edited proposal.' }, { messages: [{ role: 'user' as const, text: 'A discussion question.', createdAt: '2026-01-01' }] },
      { decision: 'dismissed' as const }, { packages: ['amsmath'] }];
    for (const change of changes) {
      const review = { ...f.review, comments: [{ ...f.review.comments[0], ...change }] };
      await f.service.persist({ projectId: f.project.id, text: f.text, review });
      await f.service.save({ projectId: f.project.id, text: f.text, review });
    }
    const text = f.text + ' Another sentence.';
    await f.service.persist({ projectId: f.project.id, text, review: f.review });
    await f.service.save({ projectId: f.project.id, text, review: f.review });
    await f.service.save({ projectId: f.project.id, text, review: f.review });
    const records = await Promise.all((await fs.readdir(f.recovery)).filter(n => n.startsWith('conflict-')).map(async n => JSON.parse(await fs.readFile(path.join(f.recovery, n), 'utf8'))));
    for (const change of changes) for (const [key, value] of Object.entries(change)) assert(records.some(r => JSON.stringify(r.review.comments[0][key]) === JSON.stringify(value)), `Recover ${key}`);
    assert(records.some(r => r.text === text && r.baseDiskHash === digest(f.text)));
    assert(records.some(r => r.text === text && r.baseDiskHash === digest(text)));
  } finally { await fs.rm(f.root, { recursive: true, force: true }); }
});

test('an unchanged close preserves another writer’s active draft and comments byte-for-byte', async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const second = new ProjectService(path.join(f.root, 'second-cache')), paper = await second.open(f.file);
  const text = f.text + ' Work saved only in recovery.';
  await f.service.persist({ projectId: f.project.id, text, review: f.review });
  const session = path.join(f.recovery, 'session.json'), sidecar = path.join(f.recovery, '../review.json');
  const before = await Promise.all([session, sidecar].map(file => fs.readFile(file)));
  await second.persist({ projectId: paper.id, text: paper.text, review: paper.review });
  await second.close(paper.id);
  assert.deepEqual(await Promise.all([session, sidecar].map(file => fs.readFile(file))), before);
  const reopened = await f.service.open(f.file);
  assert.equal(reopened.text, text);
  assert.equal(reopened.review.comments[0].id, 'c1');
  assert((await inspectSourceRecovery(f.file)).choices.some(choice => choice.text === text));
  assert.equal(await fs.readFile(f.file, 'utf8'), f.text);
});

test('a second writer’s edit retains the previous writer’s latest session, including review-only changes', async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const second = new ProjectService(path.join(f.root, 'second-cache')), paper = await second.open(f.file);
  await f.service.persist({ projectId: f.project.id, text: f.text, review: f.review });
  const review = { ...f.review, comments: [{ ...f.review.comments[0], replyDraft: 'Keep this note.' }] };
  await f.service.persist({ projectId: f.project.id, text: f.text, review });
  const session = path.join(f.recovery, 'session.json'), previous = await fs.readFile(session);
  const secondInput = { projectId: paper.id, text: 'A different draft.', review: paper.review };
  await second.persist(secondInput);
  await second.persist({ ...secondInput, text: 'A further edit.' });
  const files = (await fs.readdir(f.recovery)).filter(name => name.startsWith('conflict-'));
  assert.equal(files.length, 1);
  assert.deepEqual(await fs.readFile(path.join(f.recovery, files[0])), previous);
  assert(JSON.parse(await fs.readFile(session, 'utf8')).revision > JSON.parse(previous.toString()).revision);
  await f.service.persist({ projectId: f.project.id, text: f.text, review });
  const reopened = await f.service.open(f.file);
  assert.equal(reopened.text, 'A further edit.');
  assert.equal(reopened.review.comments.length, 0);
});

test('an untouched paper in a read-only folder can close, and changed recovery still reports a write failure', async t => {
  const f = await fixture(), folder = path.join(f.root, 'read-only'), file = path.join(folder, 'example.txt');
  await fs.mkdir(folder);
  t.after(async () => { await fs.chmod(folder, 0o755); await fs.rm(f.root, { recursive: true, force: true }); });
  await fs.writeFile(file, f.text);
  await fs.chmod(folder, 0o555);
  if (await fs.access(folder, fs.constants.W_OK).then(() => true, () => false)) return t.skip('A read-only folder is required');
  const p = await f.service.open(file), clean = { projectId: p.id, text: p.text, review: p.review };
  await f.service.persist(clean);
  await assert.rejects(f.service.persist({ ...clean, text: 'Unsaved change' }), { code: 'EACCES' });
  await f.service.persist(clean);
  await f.service.close(p.id);
  assert.deepEqual(await fs.readdir(folder), ['example.txt']);
  assert.equal(await fs.readFile(file, 'utf8'), f.text);
});

test('undoing an edit after a partial recovery write restores the original session and review', async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const sidecar = path.join(f.recovery, '../review.json'), session = path.join(f.recovery, 'session.json');
  await fs.mkdir(sidecar);
  await assert.rejects(f.service.persist({ projectId: f.project.id, text: 'Draft', review: f.review }), { code: 'EISDIR' });
  assert.equal(JSON.parse(await fs.readFile(session, 'utf8')).text, 'Draft');
  await fs.rmdir(sidecar);
  await f.service.persist({ projectId: f.project.id, text: f.project.text, review: f.project.review });
  const reopened = await f.service.open(f.file);
  assert.equal(reopened.text, f.project.text);
  assert.equal(reopened.recovered, false);
  assert.equal(reopened.review.comments.length, 0);
  assert.equal(JSON.parse(await fs.readFile(sidecar, 'utf8')).comments.length, 0);
});

test('an interrupted Save from a second writer restores its newer draft and retains the earlier session', async t => {
  const f = await fixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const second = new ProjectService(path.join(f.root, 'second-cache'), (target, ...args) => {
    if (target === f.file) throw new Error('Interrupted before replacement');
    return atomicWrite(target, ...args);
  });
  const secondPaper = await second.open(f.file);
  await f.service.persist({ projectId: f.project.id, text: 'Earlier work.', review: f.review });
  await f.service.persist({ projectId: f.project.id, text: 'Last competing draft.', review: f.review });
  const old = await fs.readFile(path.join(f.recovery, 'session.json'));
  await assert.rejects(second.save({ projectId: secondPaper.id, text: 'Explicit Save.', review: secondPaper.review }), /Interrupted/);
  const reopened = await new ProjectService(path.join(f.root, 'restart-cache')).open(f.file);
  assert.equal(reopened.text, 'Explicit Save.');
  assert.equal(reopened.review.comments.length, 0);
  assert.equal(await fs.readFile(f.file, 'utf8'), f.text);
  const archives = (await fs.readdir(f.recovery)).filter(name => name.endsWith('-session.json'));
  assert((await Promise.all(archives.map(name => fs.readFile(path.join(f.recovery, name))))).some(bytes => bytes.equals(old)));
});
