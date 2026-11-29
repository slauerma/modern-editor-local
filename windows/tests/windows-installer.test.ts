import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { ProjectService } from '../src/main/project-service.ts';
import { ReviewConversations } from '../src/main/review-conversations.ts';
import { ToolSettingsService } from '../src/main/tool-settings.ts';

test('the installer running under Electron verifies the physical ASAR archive and rejects a redirected parent', async t => {
  const require = createRequire(import.meta.url);
  const electron: string = require('electron');
  const resources = process.platform === 'darwin'
    ? path.resolve(path.dirname(electron), '../Resources')
    : path.resolve(path.dirname(electron), 'resources');
  const archive = path.join(resources, 'default_app.asar');
  const expected = createHash('sha256').update(await fs.readFile(archive)).digest('hex');
  await fs.mkdir('.test-runs', { recursive: true });
  const root = await fs.realpath(await fs.mkdtemp(path.resolve('.test-runs', 'installer-archive-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const real = path.join(root, 'real files'), redirected = path.join(root, 'redirected');
  await fs.mkdir(real);
  await fs.copyFile(archive, path.join(real, 'default_app.asar'));
  await fs.symlink(real, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  const script = [
    "const assert = require('node:assert/strict');",
    "const [layout, real, redirected, expected] = process.argv.slice(1);",
    "const { fileHash } = require(layout);",
    "assert.equal(fileHash(real), expected);",
    "assert.throws(() => fileHash(redirected), /unexpected-link-or-file-type/);"
  ].join('\n');
  assert.doesNotThrow(() => execFileSync(electron, [
    '-e', script, require.resolve('../scripts/windows-pilot/install-layout.cjs'),
    path.join(real, 'default_app.asar'), path.join(redirected, 'default_app.asar'), expected
  ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15000, stdio: 'pipe' }));
});

test('reinstalling reopens the paper with its review transcript and selected MiKTeX path', async t => {
  const { describe, install, locations, sha, uninstall } = createRequire(import.meta.url)('../scripts/windows-pilot/install-layout.cjs');
  await fs.mkdir('.test-runs', { recursive: true });
  const work = await fs.realpath(await fs.mkdtemp(path.resolve('.test-runs', 'installer-reinstall-')));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const dirs = locations(path.join(work, 'user'), path.join(work, 'start-menu'));
  const payload = describe(Object.fromEntries(['app/package.json', 'app/dist/main.cjs', 'engine/electron.exe'].map(name => {
    const bytes = Buffer.from('installer fixture ' + name);
    return [name, { bytes, hash: sha(bytes) }];
  })));
  await install(dirs, payload);
  const source = 'A disposable paper.';
  const file = path.join(work, 'article.tex');
  await fs.writeFile(file, source);
  const projects = new ProjectService(dirs.profile);
  const paper = await projects.open(file);
  const historyDir = path.join(dirs.profile, 'review-conversations');
  const history = new ReviewConversations(projects, historyDir);
  const request = { kind: 'review' as const, instruction: 'Check the first paragraph.', sourceHash: sha(source) };
  await history.run(paper.id, 'fresh', request, async () => ({ reply: 'The paragraph is clear.' }));
  const active = await history.current(paper.id);
  assert.ok(active);
  const turn = (await history.history(paper.id, active.id)).items[0];
  const savedTurn = await history.inspect(paper.id, active.id, turn.id);
  const settings = new ToolSettingsService(dirs.profile);
  const selected = path.win32.join('C:\\', 'MiKTeX', 'miktex', 'bin', 'x64', 'pdflatex.exe');
  await fs.writeFile(settings.file, JSON.stringify({ ...settings.defaults(), latexmkPath: selected }));

  await uninstall(dirs);
  await install(dirs, payload);
  const reopenedProjects = new ProjectService(dirs.profile);
  const reopened = await reopenedProjects.open(file);
  const restored = new ReviewConversations(reopenedProjects, historyDir);
  assert.equal((await restored.current(reopened.id))?.id, active.id);
  assert.equal(await restored.inspect(reopened.id, active.id, turn.id), savedTurn);
  const loaded = await new ToolSettingsService(dirs.profile).load();
  assert.deepEqual(loaded.notices, []);
  assert.equal(loaded.settings.latexmkPath, selected);
  assert.equal(await fs.readFile(file, 'utf8'), source);
});
