import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { ProjectService } from '../src/main/project-service.ts';
import { CompileService } from '../src/main/compile-service.ts';
import { ProjectCleanup } from '../src/main/project-cleanup.ts';
import { createBuildRecord, readBuildRecord, readBuildFile, buildRecordsRoot } from '../src/main/build-records.ts';
import { restorePdf } from '../src/main/pdf-workspace-cache.ts';
import { prepareRuntimeStorage } from '../src/main/runtime-storage.ts';
import { digest, writeJSON } from '../src/main/files.ts';

const canary = 'Unrelated synthetic file: never overwrite.', output = 'Compiler stdout captured by ME.\n';
async function fixture(t: any, attack = '') {
  const root = path.resolve('.test-runs', 'build-records-' + randomUUID()), paper = path.join(root, 'paper'), runtime = path.join(root, 'runtime'), outside = path.join(root, 'outside');
  await fs.mkdir(paper, { recursive: true }); await fs.mkdir(runtime); await fs.mkdir(outside);
  const file = path.join(paper, 'main.tex'), tool = path.join(root, 'compiler.mjs'), target = path.join(outside, 'sentinel.txt');
  await fs.writeFile(file, 'Saved synthetic draft.'); await fs.writeFile(target, canary);
  await fs.writeFile(tool, `#!/usr/bin/env node
import fs from 'node:fs/promises'; import path from 'node:path';
const job = process.cwd(), id = path.basename(job), cache = path.dirname(job), root = cache + '-records', records = path.join(root, id);
if (!job.includes('.test-runs')) throw new Error('Test directory required');
const attack = ${JSON.stringify(attack)}, target = ${JSON.stringify(target)}, outside = ${JSON.stringify(outside)};
await fs.writeFile('main.pdf', '%PDF-1.7\\nSynthetic test PDF');
await fs.writeFile('main.log', 'Output written on main.pdf');
await fs.writeFile('main.fls', 'PWD ' + job + '\\nINPUT main.tex\\n');
if (attack === 'fail') process.exitCode = 1;
if (attack === 'prepared') await fs.writeFile('main.tex', 'Prepared synthetic source.');
const link = async (file, hard) => { await fs.rm(file, { force: true }); await fs[hard ? 'link' : 'symlink'](target, file); };
if (attack.startsWith('job-log-')) await link(path.join(job, 'editor-build.log'), attack.endsWith('hardlink'));
if (attack.startsWith('record-log-')) await link(path.join(records, 'editor-build.log'), attack.endsWith('hardlink'));
if (attack.startsWith('snapshot-')) await link(path.join(records, '.editor-pdf-snapshot.json'), attack.endsWith('hardlink'));
if (attack === 'forged-worker-records') {
 await fs.writeFile(path.join(job, '.editor-build.json'), JSON.stringify({ schemaVersion: 2, id, owner: '/synthetic/other.tex' }));
 await link(path.join(job, '.editor-pdf-snapshot.json'), false);
 await link(path.join(job, '.editor-original-source.tex'), false);
}
if (/^(job|record|records-root|cache)-(link|replace)$/.test(attack)) {
 const dir = attack.startsWith('records-root-') ? root : attack.startsWith('record-') ? records : attack.startsWith('cache-') ? cache : job;
 await fs.rename(dir, dir + '-moved');
 if (attack.endsWith('link')) await fs.symlink(outside, dir); else await fs.mkdir(dir);
}
process.stdout.write(${JSON.stringify(output)});
`, { mode: 0o700 });
  const projects = new ProjectService(runtime), project = await projects.open(file), cache = path.join(runtime, 'builds'), compiler = new CompileService(projects, cache, tool, 5000);
  t.after(async () => { await compiler.stop(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, runtime, file, tool, target, outside, projects, project, cache, compiler };
}

for (const attack of ['job-log-symlink', 'job-log-hardlink', 'forged-worker-records']) test(`compiler output ${attack} cannot redirect host log or metadata writes`, async t => {
  const f = await fixture(t, attack), build = await f.compiler.compile(f.project.id, f.project.text, 'pdflatex');
  assert(build.success); assert.equal(await fs.readFile(f.target, 'utf8'), canary);
  assert.deepEqual(await fs.readdir(f.outside), ['sentinel.txt']);
  const record = await readBuildRecord(f.cache, build.id);
  assert.equal(await fs.readFile(path.join(record.records.path, 'editor-build.log'), 'utf8'), output);
  assert.equal((await restorePdf(f.cache, f.file, build.id)).text, f.project.text);
});

for (const attack of ['record-log-symlink', 'record-log-hardlink', 'job-link', 'job-replace', 'record-link', 'record-replace', 'records-root-link', 'records-root-replace', 'cache-link', 'cache-replace']) test(`substituted ${attack} fails closed without writing through the replacement`, async t => {
  const f = await fixture(t, attack);
  await assert.rejects(f.compiler.compile(f.project.id, f.project.text, 'pdflatex'), /Build (storage|record) changed/);
  assert.equal(await fs.readFile(f.target, 'utf8'), canary);
  assert.deepEqual(await fs.readdir(f.outside), ['sentinel.txt']);
  assert.equal(await fs.readFile(f.file, 'utf8'), f.project.text);
  assert.equal(f.compiler.isBusy, false);
});

for (const attack of ['snapshot-symlink', 'snapshot-hardlink']) test(`${attack} cannot overwrite a target; source recovery and current PDF survive`, async t => {
  const f = await fixture(t, attack), text = 'Unsaved synthetic draft.';
  await f.projects.persist({ projectId: f.project.id, text, review: f.project.review });
  const build = await f.compiler.compile(f.project.id, text, 'pdflatex');
  assert(build.success); assert(build.diagnostics.some(d => /could not be retained/.test(d.message)));
  assert.equal(await fs.readFile(f.target, 'utf8'), canary);
  assert.equal(Buffer.from(await f.compiler.pdf(build.id)).subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(restorePdf(f.cache, f.file, build.id));
  const reopened = await new ProjectService(f.runtime).open(f.file);
  assert.equal(reopened.text, text); assert.equal(reopened.recovered, true);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'Saved synthetic draft.');
});

for (const swap of ['file', 'parent']) test(`a retained descriptor cannot be redirected by a ${swap} swap immediately after its check`, async t => {
  const f = await fixture(t), record = await createBuildRecord(f.cache, randomUUID(), f.file, f.project.text);
  t.after(() => record.close());
  // Intercept only the final record-path check, at the former check/open race.
  const lstat = fs.lstat, named = path.join(record.records.path, 'editor-build.log'); let replaced = false;
  fs.lstat = (async (file: any, ...args: any[]) => {
    const result = await (lstat as any)(file, ...args);
    if (file === named && !replaced) {
      replaced = true;
      if (swap === 'file') { await fs.unlink(named); await fs.symlink(f.target, named); }
      else { await fs.rename(record.records.path, record.records.path + '-moved'); await fs.symlink(f.outside, record.records.path); }
    }
    return result;
  }) as typeof fs.lstat;
  try { await assert.rejects(record.writeLog(output), /Build (record|storage) changed/); }
  finally { fs.lstat = lstat; }
  assert(replaced); assert.equal(await fs.readFile(f.target, 'utf8'), canary); assert.deepEqual(await fs.readdir(f.outside), ['sentinel.txt']);
});

test('legacy/forged job markers never authorize restoration or either cleanup path', async t => {
  const f = await fixture(t), id = randomUUID(), job = path.join(f.cache, id);
  await fs.mkdir(job, { recursive: true });
  await writeJSON(path.join(job, '.editor-build.json'), { schemaVersion: 1, id, owner: f.file });
  await writeJSON(path.join(job, '.editor-pdf-snapshot.json'), { schemaVersion: 1, owner: f.file, build: { id } });
  await fs.writeFile(path.join(job, 'keep.txt'), canary);
  await assert.rejects(restorePdf(f.cache, f.file, id), /Compile again.*recovery were kept/);
  assert.equal((await f.compiler.clearOldBuilds()).removed, 0);
  const plan = await new ProjectCleanup(f.projects, f.runtime).preview(f.project.id);
  assert(plan.kept.some(item => item.path === job)); assert(!plan.files.some(item => item.path.startsWith(job + path.sep)));
  assert.equal(await fs.readFile(path.join(job, 'keep.txt'), 'utf8'), canary);
});

test('cold restoration verifies owner, draft, PDF and job identity; a fresh compile still works', async t => {
  const f = await fixture(t), build = await f.compiler.compile(f.project.id, f.project.text, 'pdflatex');
  const cold = new CompileService(f.projects, f.cache, f.tool), restored = await cold.restore(f.project.id, build.id);
  assert.equal(restored.text, f.project.text); assert.deepEqual(await cold.pdf(build.id), await f.compiler.pdf(build.id));
  assert.equal((await cold.inspect(f.project.id, build.id, f.project.text)).status, 'unavailable');
  const record = await readBuildRecord(f.cache, build.id), marker = path.join(record.records.path, '.editor-build.json');
  await writeJSON(marker, { ...record.marker, id: randomUUID() });
  await assert.rejects(restorePdf(f.cache, f.file, build.id)); assert.equal((await cold.clearOldBuilds()).removed, 0);
  await writeJSON(marker, record.marker);
  await assert.rejects(restorePdf(f.cache, path.join(f.root, 'other.tex'), build.id), /another paper/);
  await fs.rename(record.output.path, record.output.path + '-moved'); await fs.mkdir(record.output.path);
  await fs.writeFile(path.join(record.output.path, 'keep.txt'), canary);
  await assert.rejects(cold.pdf(build.id)); await assert.rejects(restorePdf(f.cache, f.file, build.id));
  assert.equal((await cold.clearOldBuilds()).removed, 0);
  assert((await cold.compile(f.project.id, f.project.text, 'pdflatex')).success); await cold.stop();
});

test('artifact import rejects links, special files and oversized files', async t => {
  const f = await fixture(t), record = await createBuildRecord(f.cache, randomUUID(), f.file, f.project.text); t.after(() => record.close());
  const folder = record.output.path;
  await fs.symlink(f.target, path.join(folder, 'linked.pdf')); await fs.link(f.target, path.join(folder, 'hardlinked.pdf'));
  await fs.mkdir(path.join(folder, 'directory.pdf'));
  await fs.writeFile(path.join(folder, 'large.pdf'), 'x'.repeat(20));
  await fs.symlink(f.outside, path.join(folder, 'parent'));
  for (const name of ['linked.pdf', 'hardlinked.pdf', 'directory.pdf', 'parent/sentinel.txt', '../outside.txt']) await assert.rejects(readBuildFile(record.output, name, 100));
  await assert.rejects(readBuildFile(record.output, 'large.pdf', 10), /at most 10/);
  if (process.platform !== 'win32') {
    await promisify(execFile)('/usr/bin/mkfifo', [path.join(folder, 'pipe.pdf')]);
    await assert.rejects(readBuildFile(record.output, 'pipe.pdf', 100), /non-regular/);
  }
});

test('failed compilation retains captured logs but cannot restore a PDF', async t => {
  const f = await fixture(t, 'fail'), build = await f.compiler.compile(f.project.id, f.project.text, 'pdflatex');
  assert.equal(build.success, false);
  assert.equal(await fs.readFile(path.join(buildRecordsRoot(f.cache), build.id, 'editor-build.log'), 'utf8'), output);
  await assert.rejects(restorePdf(f.cache, f.file, build.id));
});

test('verified storage migration preserves logs, prepared source and cold PDF recovery', async t => {
  const f = await fixture(t, 'prepared'), managed = path.join(f.runtime, 'papers', 'sample', 'main.tex'), text = 'Unsaved managed source.';
  await fs.mkdir(path.dirname(managed), { recursive: true }); await fs.writeFile(managed, 'Saved source.');
  const project = await f.projects.open(managed); await f.projects.persist({ projectId: project.id, text, review: project.review });
  const build = await f.compiler.compile(project.id, text, 'pdflatex');
  assert(build.success);
  const target = path.join(f.root, 'migrated');
  await assert.rejects(prepareRuntimeStorage({ directory: target, legacyDirectory: f.runtime, beforeCopy: async relative => {
    if (relative.endsWith('.editor-pdf-snapshot.json')) throw new Error('Interrupted migration');
  } }), /Interrupted migration/);
  await prepareRuntimeStorage({ directory: target, legacyDirectory: f.runtime });
  const newOwner = path.join(target, 'papers', 'sample', 'main.tex'), restored = await restorePdf(path.join(target, 'builds'), newOwner, build.id);
  assert.equal(restored.text, text); assert.equal(restored.preparedSourceHash, digest('Prepared synthetic source.'));
  const reopened = await new ProjectService(target).resume(); assert.equal(reopened?.text, text); assert(reopened?.recovered);
  assert.equal(await fs.readFile(managed, 'utf8'), 'Saved source.'); assert.equal(await fs.readFile(newOwner, 'utf8'), 'Saved source.');
  assert.equal(await fs.readFile(path.join(target, 'builds-records', build.id, 'editor-build.log'), 'utf8'), output);
  assert.equal((await restorePdf(f.cache, managed, build.id)).text, text);
});

test('build records use exact NTFS identifiers and keep the compatible stored identity', async t => {
  const { sameFileVersion, fileIdentity } = await import('../src/main/file-identity.ts');
  const ino = 2n ** 56n, version = { dev: 7n, ino, size: 32n, mtimeNs: 1000n, ctimeNs: 2000n };
  assert.equal(Number(ino), Number(ino + 1n));
  assert.equal(sameFileVersion(version, { ...version, ino: ino + 1n }), false);
  assert.equal(sameFileVersion(version, { ...version, ctimeNs: version.ctimeNs + 1n }), false);
  assert.deepEqual(fileIdentity(version), { dev: 7, ino: ino.toString() });
  assert.deepEqual(fileIdentity({ dev: 7n, ino: 900n }), { dev: 7, ino: 900 });

  const f = await fixture(t), id = randomUUID(), r = await createBuildRecord(f.cache, id, f.file, 'text');
  try {
    const log = path.join(r.records.path, 'editor-build.log'), lstat = fs.lstat.bind(fs);
    let checked = 0;
    t.mock.method(fs, 'lstat', async (file: string, options?: { bigint?: boolean }) => {
      if (file === log) { assert.equal(options?.bigint, true); checked++; }
      return lstat(file, options);
    });
    await r.writeLog('verified');
    assert.equal(checked, 2);
    assert.equal((await readBuildFile(r.records, 'editor-build.log', 100)).toString(), 'verified');
  } finally { await r.close(); }
});
