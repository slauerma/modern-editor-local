import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ProjectService } from '../src/main/project-service.ts';
import { CompileService } from '../src/main/compile-service.ts';
import { otherPaperOwner, paperLocation } from '../src/main/paper-location.ts';

async function fixture() {
  await fs.mkdir('.test-runs', { recursive: true });
  const root = await fs.mkdtemp(path.resolve('.test-runs/project-directory-')), paper = path.join(root, 'paper'), other = path.join(root, 'other');
  await fs.mkdir(paper); await fs.mkdir(other);
  const text = '\\input{part}\n', file = path.join(paper, 'main.tex');
  for (const directory of [paper, other]) await fs.writeFile(path.join(directory, 'main.tex'), text);
  await fs.writeFile(path.join(paper, 'part.tex'), 'Original companion');
  await fs.writeFile(path.join(other, 'part.tex'), 'Unopened companion');
  const service = new ProjectService(path.join(root, 'runtime')), project = await service.open(file);
  const compiler = new CompileService(service, path.join(root, 'builds'), path.join(root, 'must-not-run-latexmk'));
  return { root, paper, other, file, text, service, project, compiler, remove: async () => { await compiler.stop(); await fs.rm(root, { recursive: true, force: true }); } };
}
for (const replacement of ['symlink', 'regular-directory'] as const) {
  test(`project and compilation reject ${replacement} replacement despite identical root-source bytes`, async () => {
    const f = await fixture();
    try {
      await f.service.persist({ projectId: f.project.id, text: 'Draft kept in the open editor', review: f.project.review });
      await fs.rename(f.paper, path.join(f.root, 'opened-paper'));
      if (replacement === 'symlink') await fs.symlink(f.other, f.paper); else await fs.rename(f.other, f.paper);
      await assert.rejects(f.service.assertDirectory(f.project.id), /paper folder changed or is linked/);
      await assert.rejects(f.service.assertUnchanged(f.project.id), /paper folder changed or is linked/);
      await assert.rejects(f.compiler.planInputs(f.project.id, f.text), /paper folder changed or is linked/);
      await assert.rejects(f.compiler.compile(f.project.id, f.text, 'pdflatex'), /paper folder changed or is linked/);
      await assert.rejects(f.service.save({ projectId: f.project.id, text: 'Editor change', review: f.project.review }), /paper folder changed or is linked/);
      const restarted = new ProjectService(path.join(f.root, 'runtime'));
      await assert.rejects(restarted.resume(), /Locate paper/);
      assert.equal((await restarted.recentProjects.list()).items[0].available, false);
      await assert.rejects(f.service.reload(f.project.id, async () => assert.fail('An invalid location cannot claim a window')), /Locate paper/);
      assert.equal(f.service.retainedProject(f.project.id, 'Locate paper…').text, 'Draft kept in the open editor');
      for (const operation of [() => f.service.versionHistory(f.project.id), () => f.service.setHistoryBudget(f.project.id, 1000000), () => f.service.deleteSavedVersion(f.project.id, '0'.repeat(64)), () => f.service.compareSavedVersion(f.project.id, '0'.repeat(64))]) {
        await assert.rejects(operation(), /Locate paper/);
      }
      assert.deepEqual((await fs.readdir(f.paper)).sort(), ['main.tex', 'part.tex']);
      assert.equal(await fs.readFile(path.join(f.paper, 'main.tex'), 'utf8'), f.text);
      await assert.rejects(fs.stat(path.join(f.root, 'builds')), { code: 'ENOENT' });
      assert.equal(f.compiler.isBusy, false);
    } finally { await f.remove(); }
  });
}
test('source-only atomic replacement and normal Save preserve the opened directory identity', async () => {
  const f = await fixture();
  try {
    const identity = await f.service.assertDirectory(f.project.id);
    identity.ino = -1;
    const bound = await f.service.assertDirectory(f.project.id);
    assert.notEqual(bound.ino, -1, 'Callers cannot change the privately stored identity.');
    await fs.writeFile(path.join(f.paper, 'replacement.tex'), f.text);
    await fs.rename(path.join(f.paper, 'replacement.tex'), f.file);
    await f.service.assertUnchanged(f.project.id);
    const saved = 'Normal atomic source save\n';
    await f.service.save({ projectId: f.project.id, text: saved, review: f.project.review });
    await f.service.assertUnchanged(f.project.id);
    assert.deepEqual(await f.service.assertDirectory(f.project.id), bound);
    assert.equal(await fs.readFile(f.file, 'utf8'), saved);
    await f.service.persist({ projectId: f.project.id, text: saved + 'Recovered draft', review: f.project.review });
    const reopened = await new ProjectService(path.join(f.root, 'runtime')).open(f.file);
    assert.equal(reopened.text, saved + 'Recovered draft'); assert.equal(reopened.recovered, true);
  } finally { await f.remove(); }
});
test('Reload rechecks the real single-window claim before reopening, while atomic external edits in the same folder reload', async () => {
  const f = await fixture();
  try {
    const location = await f.service.location(f.project.id);
    const checkpoint = path.join(await f.service.stateDirectory(f.project.id), 'session-start.json');
    const before = await fs.readFile(checkpoint);
    const alias = path.join(f.paper, 'alias.tex');
    await fs.link(f.file, alias);
    const owner = { paper: alias, location: await paperLocation(alias) };
    await assert.rejects(f.service.reload(f.project.id, async requested => !await otherPaperOwner(requested, [owner])), /Another window owns/);
    assert.deepEqual(await fs.readFile(checkpoint), before);
    assert.equal(f.service.current?.id, f.project.id);
    await fs.writeFile(path.join(f.paper, 'new.tex'), 'Externally revised');
    await fs.rename(path.join(f.paper, 'new.tex'), f.file);
    const refreshed = await f.service.reload(f.project.id, async requested => {
      assert.deepEqual(requested.directory, location.directory);
      return !await otherPaperOwner(requested, [owner]);
    });
    assert.equal(refreshed.text, 'Externally revised');
  } finally { await f.remove(); }
});
test('opening the same paper with different casing focuses its owner on case-insensitive volumes', async () => {
  const f = await fixture();
  try {
    const owner = { paper: f.file, location: await paperLocation(f.file) };
    const renamed = path.join(f.paper, 'MAIN.tex');
    await fs.rename(f.file, renamed);
    const requested = await paperLocation(renamed);
    if (await fs.stat(f.file).catch(() => null)) {
      assert.equal(await otherPaperOwner(requested, [owner]), owner);
    } else {
      await fs.writeFile(f.file, f.text);
      assert.equal(await otherPaperOwner(requested, [owner]), undefined);
    }
  } finally { await f.remove(); }
});

test('a changed hard-link identity requires explicit location before automatic reopen', async () => {
  const f = await fixture();
  try {
    await fs.rename(f.file, path.join(f.paper, 'original.tex'));
    await fs.link(path.join(f.other, 'main.tex'), f.file);
    const restarted = new ProjectService(path.join(f.root, 'runtime'));
    await assert.rejects(restarted.resume(), /Locate paper/);
    await assert.rejects(f.service.location(f.project.id), /hard-linked/);
    assert.equal((await restarted.recentProjects.list()).items[0].available, false);
  } finally {
    // Remove the fixture alias before recursive teardown can unlink both names concurrently.
    await fs.rm(f.file, { force: true });
    await f.remove();
  }
});
