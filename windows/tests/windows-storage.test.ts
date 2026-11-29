import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describeWindowsSaveFailure, digest, finishWindowsSourceSave } from '../src/main/files.ts';
import { fileIdentity, fileIdentitySchema, sameFile } from '../src/main/file-identity.ts';

test('serialized file identities distinguish adjacent NTFS IDs above the numeric precision limit', () => {
  const stat = { dev: 23n, ino: 9007199254740993n };
  const saved = fileIdentitySchema.parse(JSON.parse(JSON.stringify(fileIdentity(stat))));
  assert.deepEqual(saved, { dev: 23, ino: '9007199254740993' });
  assert(sameFile(stat, saved));
  assert(!sameFile({ ...stat, ino: stat.ino + 1n }, saved));
  assert(!sameFile(stat, { dev: 23, ino: Number(stat.ino) }));
  assert(sameFile({ dev: 1n, ino: 27n }, fileIdentitySchema.parse({ dev: 1, ino: 27 })));
});

async function staged(t: TestContext) {
  await fs.mkdir('.test-runs', { recursive: true });
  const root = await fs.mkdtemp(path.resolve('.test-runs', 'windows-save-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stage = path.join(root, 'stage'), originalFile = path.join(root, 'main.tex');
  await fs.mkdir(stage);
  await fs.writeFile(originalFile, 'original');
  const original = fileIdentity(await fs.lstat(originalFile, { bigint: true }));
  return { originalFile, save: { stage, original, baseDiskHash: digest('original'), targetDiskHash: digest('edited') } };
}

test('an interrupted Windows save cleans only a known staged edit or the identified displaced original', async t => {
  const { originalFile, save } = await staged(t);
  await fs.writeFile(path.join(save.stage, 'edited'), 'edited');
  await finishWindowsSourceSave(save, save.baseDiskHash);
  await assert.rejects(fs.lstat(save.stage), { code: 'ENOENT' });
  await fs.mkdir(save.stage);
  await fs.rename(originalFile, path.join(save.stage, 'displaced'));
  await fs.writeFile(originalFile, 'edited');
  await finishWindowsSourceSave(save, save.targetDiskHash);
  await assert.rejects(fs.lstat(save.stage), { code: 'ENOENT' });
  assert.equal(await fs.readFile(originalFile, 'utf8'), 'edited');
});

test('an ambiguous Windows replacement preserves changed bytes, a different file identity, and unexpected entries', async t => {
  const { originalFile, save } = await staged(t), displaced = path.join(save.stage, 'displaced');
  await fs.rename(originalFile, displaced);
  await fs.writeFile(displaced, 'another revision');
  await assert.rejects(finishWindowsSourceSave(save, save.targetDiskHash), /inspection/);
  assert.equal(await fs.readFile(displaced, 'utf8'), 'another revision');
  await fs.rename(displaced, originalFile);
  await fs.writeFile(displaced, 'original');
  await assert.rejects(finishWindowsSourceSave(save, save.targetDiskHash), /inspection/);
  assert.equal(await fs.readFile(displaced, 'utf8'), 'original');
  await fs.writeFile(path.join(save.stage, 'unrecognized'), 'keep');
  await assert.rejects(finishWindowsSourceSave(save, save.targetDiskHash), /inspection/);
  assert.deepEqual((await fs.readdir(save.stage)).sort(), ['displaced', 'unrecognized']);
});

test('a verified unpublished candidate can be cleaned after the disk changes in another editor', async t => {
  const { originalFile, save } = await staged(t);
  await fs.writeFile(originalFile, 'external revision');
  await fs.writeFile(path.join(save.stage, 'edited'), 'edited');
  await finishWindowsSourceSave(save, digest('external revision'));
  await assert.rejects(fs.lstat(save.stage), { code: 'ENOENT' });
  assert.equal(await fs.readFile(originalFile, 'utf8'), 'external revision');
});

test('late Windows Save feedback identifies the named draft and retained outside version without changing either', async t => {
  const { originalFile, save } = await staged(t);
  const displaced = path.join(save.stage, 'displaced');
  await fs.writeFile(originalFile, 'edited');
  await fs.writeFile(displaced, 'external revision');
  const message = await describeWindowsSaveFailure(originalFile, save);
  assert.match(message, /manuscript filename now contains the editor draft/i);
  assert.ok(message.includes('A different version is retained at ' + displaced));
  assert.match(message, /Recover source/);
  assert.equal(await fs.readFile(originalFile, 'utf8'), 'edited');
  assert.equal(await fs.readFile(displaced, 'utf8'), 'external revision');
});

test('Save feedback observes previous, outside, missing and unreadable source outcomes and the staged draft', async t => {
  const { originalFile, save } = await staged(t), edited = path.join(save.stage, 'edited');
  await fs.writeFile(edited, 'edited');
  let message = await describeWindowsSaveFailure(originalFile, save);
  assert.match(message, /manuscript filename still contains the pre-Save bytes/);
  assert.ok(message.includes('The editor draft is retained at ' + edited));
  await fs.writeFile(originalFile, 'external revision');
  message = await describeWindowsSaveFailure(originalFile, save);
  assert.match(message, /manuscript filename now contains a different version/);
  await fs.unlink(originalFile);
  assert.match(await describeWindowsSaveFailure(originalFile, save), /manuscript filename could not be found/);
  await fs.mkdir(originalFile);
  assert.match(await describeWindowsSaveFailure(originalFile, save), /could not be verified/);
  assert.equal(await fs.readFile(edited, 'utf8'), 'edited');
});
