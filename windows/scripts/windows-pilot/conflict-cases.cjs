'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const sync = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const hashFile = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const exec = promisify(childProcess.execFile);
// The last-gap worker installs its test observer before loading this bundle.
const backend = () => require('./dist/pilot-backend.cjs');

const original = 'A provisional statement.\n';
const edited = 'The proposed statement.\n';
const external = 'An independent revision.\n';
const id = 'author-review';
const read = file => fs.readFile(file, 'utf8');
const json = async file => JSON.parse(await read(file));

async function fixture(work, writer) {
  const folder = path.join(work, 'Manuscript');
  await fs.mkdir(folder);
  const file = path.join(folder, 'Paper.tex'), cache = path.join(process.env.ME_PILOT_LOCAL_CASE || work, 'cache');
  await fs.writeFile(file, original, { flag: 'wx' });
  const { ProjectService, documentStatePath } = backend();
  const service = new ProjectService(cache, writer);
  const paper = await service.open(file);
  const comment = { id, title: 'Check the statement', explanation: 'Keep the revision for review.',
    original: 'statement', replacement: null, decision: 'open', replyDraft: 'Compare the two statements.' };
  const input = { projectId: paper.id, text: edited, review: { ...paper.review, activeId: id, comments: [comment] } };
  await service.persist(input);
  return { file: paper.path, folder: path.dirname(paper.path), cache, service, paper, input,
    recovery: path.join(documentStatePath(paper.path), 'recovery') };
}

function checkDraft(record) {
  assert.equal(record.text, edited);
  assert.equal(record.review.activeId, id);
  assert.equal(record.review.comments.find(c => c.id === id)?.replyDraft, 'Compare the two statements.');
}

async function externalReplacement(work) {
  const { atomicWrite, ProjectService, inspectSourceRecovery, writeSourceCopy } = backend();
  let file, injected = false;
  const incoming = path.join(work, 'from another editor.tex');
  await fs.writeFile(incoming, external, { flag: 'wx' });
  // Replace the file after a complete staged write, before the editor's final
  // precondition. All save, conflict and recovery decisions are production code.
  const writer = (target, data, guard, options) => atomicWrite(target, data, target !== file ? guard : async () => {
    await fs.rename(incoming, file);
    injected = true;
    await guard();
  }, options);
  const f = await fixture(work, writer);
  file = f.file;
  await assert.rejects(f.service.save(f.input), /changed in another editor/);
  const sourceAfterFailureHash = await hashFile(file);
  assert(injected);
  assert.equal(await read(file), external);
  checkDraft(await json(path.join(f.recovery, 'save.json')));
  const again = await new ProjectService(f.cache).open(file);
  assert.equal(again.text, external);
  assert(again.notices.some(n => /conflicts/i.test(n)), 'Reopen must report the conflicting recovery draft');
  const recovery = await inspectSourceRecovery(file);
  const choice = recovery.choices.find(c => c.text === edited);
  assert(choice && recovery.choices.some(c => c.text === external), 'Both source versions must be selectable');
  const copy = path.join(work, 'Recovered copy.tex');
  await writeSourceCopy(copy, choice.text);
  assert.equal(await read(copy), edited);
  assert.equal(await read(file), external);
  return { sourceAfterFailureHash, preconditionRefusedSave: true, externalSourceReopened: true, originalDraftAndReviewRetained: true, separateCopyVerified: true };
}

function powershell() {
  return path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
const psArgs = script => ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + script];
function psEnvironment(file, extra = {}) {
  return { ...process.env, ME_PILOT_MANUSCRIPT: file, ...extra };
}

async function withWindowsLock(work, file, action) {
  const ready = path.join(work, 'lock-ready'), release = path.join(work, 'lock-release');
  // Read and write sharing remain enabled so the final native replacement,
  // specifically its DELETE access, encounters this cooperating process.
  const script = [
    '$h=[IO.File]::Open($env:ME_PILOT_MANUSCRIPT,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);',
    'try { [IO.File]::WriteAllText($env:ME_LOCK_READY,"ready"); $timer=[Diagnostics.Stopwatch]::StartNew();',
    'while(![IO.File]::Exists($env:ME_LOCK_RELEASE)){ if($timer.Elapsed.TotalSeconds -gt 60){throw "Lock holder timed out"}; [Threading.Thread]::Sleep(50) }',
    '} finally { $h.Dispose() }'
  ].join(' ');
  const child = childProcess.spawn(powershell(), psArgs(script), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: psEnvironment(file, { ME_LOCK_READY: ready, ME_LOCK_RELEASE: release }) });
  let stderr = '', outcome;
  child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-1500); });
  const closed = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', code => resolve({ code }));
  }).then(result => { outcome = result; return result; });
  const watchdog = setTimeout(() => child.kill('SIGKILL'), 70000);
  try {
    const deadline = Date.now() + 20000;
    while (!sync.existsSync(ready)) {
      if (outcome || Date.now() >= deadline) throw new Error('Windows lock holder failed to become ready. ' + stderr);
      await delay(50);
    }
    await action();
    assert(!outcome, 'The lock holder exited before the save check');
  } finally {
    try { await fs.writeFile(release, 'release', { flag: 'wx' }); }
    catch (error) { child.kill('SIGKILL'); throw error; }
    finally { await closed; clearTimeout(watchdog); }
    if (outcome.error) throw outcome.error;
    if (outcome.code !== 0) throw new Error('Windows lock holder failed. ' + stderr);
  }
}

async function sharingViolation(work) {
  const f = await fixture(work);
  await withWindowsLock(work, f.file, async () => {
    await assert.rejects(f.service.save(f.input), /Windows file operation replace failed/);
    assert.equal(await read(f.file), original);
    checkDraft(await json(path.join(f.recovery, 'save.json')));
  });
  const other = new (backend().ProjectService)(f.cache);
  const again = await other.open(f.file);
  checkDraft(again);
  assert(again.recovered);
  assert.equal(await read(f.file), original);
  await other.save({ projectId: again.id, text: again.text, review: again.review });
  assert.equal(await read(f.file), edited);
  const reopened = await new (backend().ProjectService)(f.cache).open(f.file);
  checkDraft(reopened);
  assert.equal(reopened.recovered, false);
  return { windowsDenyDeleteLockHeld: true, originalUntouchedDuringFailure: true, recoveredDraftAndReview: true, retryAfterReleaseSaved: true };
}

async function readOnly(work) {
  const f = await fixture(work);
  await fs.chmod(f.file, 0o444);
  try {
    await assert.rejects(f.service.save(f.input), /read.only|access denied|code 5/i);
    assert.equal(await read(f.file), original);
    checkDraft(await json(path.join(f.recovery, 'session.json')));
  } finally { await fs.chmod(f.file, 0o600); }
  await f.service.save(f.input);
  assert.equal(await read(f.file), edited);
  return { refusedReadOnlyPaper: true, sourceAndRecoveryKept: true, retryAfterWriteAccessSaved: true };
}

async function ntfsMetadata(work) {
  const f = await fixture(work);
  const stream = f.file + ':ModernEditorPilot', payload = Buffer.from([0, 98, 37, 255, 7]);
  await fs.writeFile(stream, payload, { flag: 'wx' });
  const snapshot = [
    '$acl=Get-Acl -LiteralPath $env:ME_PILOT_MANUSCRIPT;',
    '$section=[Security.AccessControl.AccessControlSections]::Access;',
    '$stamp=[IO.File]::GetCreationTimeUtc($env:ME_PILOT_MANUSCRIPT).Ticks.ToString();',
    '[pscustomobject]@{dacl=$acl.GetSecurityDescriptorSddlForm($section);creation=$stamp} | ConvertTo-Json -Compress'
  ].join(' ');
  const setRule = [
    '$acl=Get-Acl -LiteralPath $env:ME_PILOT_MANUSCRIPT; $me=[Security.Principal.WindowsIdentity]::GetCurrent().User;',
    '$rule=[Security.AccessControl.FileSystemAccessRule]::new($me,[Security.AccessControl.FileSystemRights]::ExecuteFile,[Security.AccessControl.AccessControlType]::Deny);',
    '$acl.AddAccessRule($rule); Set-Acl -LiteralPath $env:ME_PILOT_MANUSCRIPT -AclObject $acl;',
    '[IO.File]::SetCreationTimeUtc($env:ME_PILOT_MANUSCRIPT,[datetime]::new(2004,3,2,1,0,0,[DateTimeKind]::Utc));'
  ].join(' ');
  async function metadata(prefix = '') {
    const result = await exec(powershell(), psArgs(prefix + snapshot), { env: psEnvironment(f.file), windowsHide: true, timeout: 20000 });
    return JSON.parse(result.stdout.trim());
  }
  const natural = await metadata(), before = await metadata(setRule);
  assert(natural.dacl !== before.dacl && natural.creation !== before.creation, 'Fixture permissions and creation time must distinguish a plain replacement');
  await f.service.save(f.input);
  const after = await metadata();
  assert(before.dacl === after.dacl, 'NTFS source access rules changed during replacement');
  assert(before.creation === after.creation, 'NTFS creation time changed during replacement');
  assert.deepEqual(await fs.readFile(stream), payload);
  assert.equal(await read(f.file), edited);
  return { explicitSourceAccessRulesPreserved: true, creationTimePreserved: true, namedStreamPreserved: true };
}

async function boundFolder(work) {
  const f = await fixture(work);
  const moved = path.join(work, 'Moved original'), decoy = path.join(work, 'Different folder');
  await fs.mkdir(decoy);
  await fs.writeFile(path.join(decoy, 'Paper.tex'), external, { flag: 'wx' });
  await fs.rename(f.folder, moved);
  await fs.symlink(decoy, f.folder, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await assert.rejects(f.service.save(f.input), /Locate paper|folder changed/);
    assert.deepEqual(await fs.readdir(decoy), ['Paper.tex']);
    assert.equal(await read(path.join(decoy, 'Paper.tex')), external);
    assert.equal(await read(path.join(moved, 'Paper.tex')), original);
    const retained = path.join(moved, path.relative(f.folder, f.recovery), 'session.json');
    checkDraft(await json(retained));
  } finally { await fs.unlink(f.folder); }
  return { redirectedFolderKind: process.platform === 'win32' ? 'junction' : 'symlink', saveRefused: true, bothPapersPreserved: true, reviewAndDraftRetained: true };
}

async function caseAlias(work) {
  const f = await fixture(work);
  const { ProjectService, otherPaperOwner } = backend();
  const owner = { paper: f.file, location: await f.service.location(f.paper.id) };
  const other = new ProjectService(f.cache);
  const alias = path.join(f.folder, 'pAPER.TEX');
  const aliased = await other.open(alias);
  assert.equal(aliased.path, f.file, 'Alias must open the canonical source spelling');
  const location = await other.location(aliased.id);
  assert.equal(await otherPaperOwner(location, [owner]), owner);
  assert.equal(await f.service.stateDirectory(f.paper.id), await other.stateDirectory(aliased.id));
  checkDraft(aliased);
  return { oneCanonicalPaper: true, sameDocumentState: true, sameWindowOwner: true };
}

// A Windows-only worker inserts another writer's rename in the last gap
// before the real native helper starts. The helper and journal run unchanged.
async function lateConflictWorker(work) {
  const real = childProcess.execFile;
  const originalAsync = promisify(real);
  const incoming = path.join(work, 'competing file.tex');
  let target, injected = false;
  function before(exe, args) {
    if (!injected && args?.[0] === 'replace' && args[1] === target && path.basename(exe) === process.arch + '.exe') {
      sync.renameSync(incoming, target);
      injected = true;
    }
  }
  function watched(exe, args, ...rest) { before(exe, args); return real(exe, args, ...rest); }
  watched[promisify.custom] = (exe, args, ...rest) => { before(exe, args); return originalAsync(exe, args, ...rest); };
  childProcess.execFile = watched;
  const f = await fixture(work);
  target = path.toNamespacedPath(f.file);
  await fs.writeFile(incoming, external, { flag: 'wx' });
  const outsider = await fs.stat(incoming, { bigint: true });
  let failure;
  await assert.rejects(f.service.save(f.input), error => {
    failure = error.message;
    return /could not confirm/i.test(failure) && /manuscript filename now contains the editor draft/i.test(failure);
  });
  const sourceAfterFailureHash = await hashFile(f.file);
  assert(injected, 'The competing rename must take place at the actual native replace call');
  const journal = path.join(f.recovery, 'save.json');
  checkDraft(await json(journal));
  const stages = (await fs.readdir(f.recovery)).filter(n => n.startsWith('win-save-'));
  assert.equal(stages.length, 1);
  const displaced = path.join(f.recovery, stages[0], 'displaced');
  assert(failure.includes(displaced), 'Save feedback must identify the retained displaced file');
  const stat = await fs.stat(displaced, { bigint: true });
  assert.equal(stat.ino, outsider.ino);
  assert.equal(stat.dev, outsider.dev);
  assert.equal(await read(displaced), external);
  assert.equal(await read(f.file), edited);
  const { ProjectService, inspectSourceRecovery } = backend();
  await assert.rejects(new ProjectService(f.cache).open(f.file), /inspection|displaced/i);
  checkDraft(await json(journal));
  assert.equal(await read(displaced), external);
  const preview = await inspectSourceRecovery(f.file);
  for (const text of [original, external, edited]) {
    assert(preview.choices.some(c => c.text === text), 'Recovery inspector must offer each distinct source version');
  }
  return { sourceAfterFailureHash, externalFileRetainedWithOriginalIdentity: true, draftAndReviewRetained: true, uncertainOpenStopped: true, threeRecoverableVersions: true };
}

async function lateConflict(work) {
  const result = await exec(process.execPath, [__filename, 'late-conflict-worker', work], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 60000, killSignal: 'SIGKILL'
  });
  return JSON.parse(result.stdout);
}

if (require.main === module) {
  if (process.argv[2] !== 'late-conflict-worker' || process.platform !== 'win32' || !path.isAbsolute(process.argv[3] || ''))
    throw new Error('This worker requires the Windows manuscript test launcher.');
  lateConflictWorker(process.argv[3]).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports.cases = {
  'external-replacement-before-save': externalReplacement,
  'external-replacement-at-native-call': lateConflict,
  'read-only-source': readOnly,
  'windows-sharing-violation': sharingViolation,
  'ntfs-source-metadata': ntfsMetadata,
  'replaced-paper-folder': boundFolder,
  'windows-case-alias': caseAlias,
};
module.exports.windowsOnly = ['external-replacement-at-native-call', 'windows-sharing-violation', 'ntfs-source-metadata', 'windows-case-alias'];
