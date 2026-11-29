const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ProjectService, atomicWrite, documentStatePath } = require('./dist/pilot-backend.cjs');

const previousPassage = 'The first estimate is provisional.';
const revisedPassage = 'The estimate is precise.';
const original = '\\documentclass{article}\n\\begin{document}\n' + previousPassage + '\n\\end{document}\n';
const revised = original.replace(previousPassage, revisedPassage);
const onDisk = text => Buffer.from('\uFEFF' + text.replaceAll('\n', '\r\n'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const paperName = 'Manuscript δ.tex';

function reviewFor(project, applied) {
  const passage = applied ? revisedPassage : previousPassage;
  const source = applied ? revised : original;
  const from = source.indexOf(passage), to = from + passage.length;
  const comment = { id: 'estimate', category: 'Clarity', title: 'Tighten the estimate',
    explanation: 'Apply the updated wording.', original: previousPassage, replacement: revisedPassage,
    decision: applied ? 'applied' : 'open', validity: 'current', from, to,
    before: source.slice(Math.max(0, from - 80), from), after: source.slice(to, to + 80),
    ...(applied ? { appliedText: revisedPassage, replyDraft: 'Keep this decision with the recovered draft.' } : {}) };
  return { ...project.review, activeId: comment.id, comments: [comment] };
}

async function saveUntilInterrupted(work, boundary) {
  assert(process.send && path.isAbsolute(work) && ['before', 'after'].includes(boundary));
  const file = await fs.realpath(path.join(work, paperName));
  async function pauseForTermination() {
    // The parent must observe this precise boundary before terminating the writer.
    // If the controller itself exits first, the worker should exit with it.
    process.on('disconnect', () => process.exit(2));
    process.send({ boundary, pid: process.pid });
    await new Promise(() => {});
  }
  const service = new ProjectService(path.join(process.env.ME_PILOT_LOCAL_CASE || work, 'cache'), async (target, data, guard, options) => {
    if (target !== file) return atomicWrite(target, data, guard, options);
    assert.equal(options?.preserveSourceMetadata, true);
    if (boundary === 'before') {
      return atomicWrite(target, data, async () => {
        await guard();
        await pauseForTermination();
      }, options);
    }
    await atomicWrite(target, data, guard, options);
    await pauseForTermination(); // Source replacement finished; sidecars have not advanced.
  });
  const project = await service.open(file);
  assert.equal(project.text, original);
  await service.persist({ projectId: project.id, text: original, review: reviewFor(project, false) });
  await service.save({ projectId: project.id, text: revised, review: reviewFor(project, true) });
  throw new Error('The writer finished without reaching the requested interruption.');
}

async function interruptWriter(work, boundary) {
  const child = fork(__filename, ['worker', work, boundary], { execPath: process.execPath, execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '', stoppedAtBoundary = false, timedOut = false;
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-900); });
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 45000);
  child.once('message', message => {
    const reached = message?.boundary === boundary && message.pid === child.pid;
    stoppedAtBoundary = child.kill('SIGKILL') && reached;
  });
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert(!timedOut, 'Writer timed out before the ' + boundary + '-replacement checkpoint');
    assert(stoppedAtBoundary && (exit.signal === 'SIGKILL' || (process.platform === 'win32' && exit.code !== null && exit.code !== 0)),
      'Writer was not forcibly stopped at the requested checkpoint. ' + stderr);
    return { pid: child.pid, ...exit };
  } finally { clearTimeout(timer); }
}

async function runInterruptedSave(work, boundary) {
  const before = boundary === 'before';
  const file = path.join(work, paperName), cache = path.join(process.env.ME_PILOT_LOCAL_CASE || work, 'cache');
  await fs.writeFile(file, onDisk(original), { flag: 'wx' });
  const interrupted = await interruptWriter(work, boundary);
  const home = documentStatePath(file), recovery = path.join(home, 'recovery');
  const journalFile = path.join(recovery, 'save.json'), journal = await json(journalFile);
  const expectedDisk = before ? onDisk(original) : onDisk(revised);
  assert.deepEqual(await fs.readFile(file), expectedDisk, 'Incorrect source bytes after process termination');
  assert.equal(journal.baseDiskHash, hash(onDisk(original)));
  assert.equal(journal.targetDiskHash, hash(onDisk(revised)));
  assert.equal(journal.text, revised);
  assert.equal(journal.review.comments[0].decision, 'applied');
  assert.equal(journal.review.comments[0].replyDraft, 'Keep this decision with the recovered draft.');
  assert.equal((await json(path.join(home, 'review.json'))).comments[0].decision, 'open',
    'The writer advanced the review sidecar past the intended interruption point');
  let stage;
  if (process.platform === 'win32') {
    stage = path.join(recovery, 'win-save-' + journal.revision + '-' + journal.targetDiskHash);
    const entry = before ? 'edited' : 'displaced';
    assert.deepEqual(await fs.readdir(stage), [entry], 'Unexpected Windows recovery staging contents');
    assert.deepEqual(await fs.readFile(path.join(stage, entry)), before ? onDisk(revised) : onDisk(original));
  }

  // Use the saved last-paper pointer from a different OS process. Confirm
  // reconstruction from the journal even though review.json still held the old decision.
  const service = new ProjectService(cache);
  const recovered = await service.resume();
  assert.equal(recovered?.path, await fs.realpath(file));
  assert.equal(recovered.text, revised);
  assert.equal(recovered.recovered, before);
  assert.equal(recovered.diskHash, hash(expectedDisk));
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.review)), journal.review);
  assert.deepEqual(await fs.readFile(file), expectedDisk, 'Reopen unexpectedly rewrote the source');
  assert.deepEqual(await json(path.join(home, 'review.json')), journal.review);
  const session = await json(path.join(recovery, 'session.json'));
  assert.equal(session.text, revised);
  assert.equal(session.baseDiskHash, hash(expectedDisk));
  assert.deepEqual(session.review, journal.review);
  await assert.rejects(fs.stat(journalFile), { code: 'ENOENT' });
  if (stage) await assert.rejects(fs.stat(stage), { code: 'ENOENT' });

  // Explicit Save now commits a recovered draft or confirms the already committed edit.
  await service.save({ projectId: recovered.id, text: recovered.text, review: recovered.review });
  const final = await new ProjectService(cache).resume();
  assert.equal(final?.path, recovered.path);
  assert.equal(final.recovered, false);
  assert.equal(final.text, revised);
  assert.equal(final.review.activeId, journal.review.activeId);
  assert.deepEqual(JSON.parse(JSON.stringify(final.review.comments)), journal.review.comments);
  assert.deepEqual(await fs.readFile(file), onDisk(revised));
  for (const bytes of [onDisk(original), onDisk(revised)]) {
    assert.deepEqual(await fs.readFile(path.join(home, 'backups', 'source-' + hash(bytes) + '.tex')), bytes);
  }
  return { boundary, interrupted, recoveryPid: process.pid, diskAfterTerminationSha256: hash(expectedDisk),
    originalSha256: hash(onDisk(original)), finalSha256: hash(onDisk(revised)),
    recoveredUnsavedDraft: recovered.recovered, recoveredDecision: final.review.comments[0].decision,
    reviewAndSessionRestored: true, byteExactBackups: 2 };
}

module.exports.cases = {
  'interrupt-before': work => runInterruptedSave(work, 'before'),
  'interrupt-after': work => runInterruptedSave(work, 'after'),
};
if (require.main === module) {
  const [command, work, boundary] = process.argv.slice(2);
  assert.equal(command, 'worker');
  saveUntilInterrupted(work, boundary).catch(error => { console.error(error); process.exitCode = 1; });
}
