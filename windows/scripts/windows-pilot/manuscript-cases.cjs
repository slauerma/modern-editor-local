'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ProjectService, createDraftSource, inspectSourceRecovery, writeSourceCopy, atomicWrite } = require('./dist/pilot-backend.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const service = work => new ProjectService(path.join(process.env.ME_PILOT_LOCAL_CASE || work, 'cache'));
const input = (project, text, review = project.review) => ({ projectId: project.id, text, review });
const editorText = raw => raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

async function verifyReopen(work, file, expectedBytes) {
  const bytes = await fs.readFile(file);
  assert.deepEqual(bytes, Buffer.from(expectedBytes, 'utf8'), 'Saved manuscript bytes differ');
  const project = await service(work).open(file);
  assert.equal(project.text, editorText(expectedBytes), 'Reopened text differs');
  assert.equal(project.diskHash, sha(bytes), 'Reopened paper has the wrong disk revision');
  assert.equal(project.recovered, false, 'An ordinary save left an unsaved draft');
  return project;
}

async function newManuscript(work) {
  const file = path.join(work, 'New manuscript.tex');
  const created = await createDraftSource(file, __dirname);
  assert.equal(created, await fs.realpath(file));
  assert.equal((await fs.readFile(file)).length, 0, 'A new draft should be empty');
  const editor = service(work), project = await editor.open(created);
  assert.equal(project.text, '');
  const text = '\\documentclass{article}\n\\begin{document}\nA new manuscript.\n\\end{document}\n';
  await editor.save(input(project, text));
  await assert.rejects(createDraftSource(file, __dirname), /already exists/i);
  const reopened = await verifyReopen(work, file, text);
  return { sourceSha256: reopened.diskHash, existingNameProtected: true };
}

async function existingCrlfBom(work) {
  const dir = path.join(work, 'Étude Ω');
  await fs.mkdir(dir);
  const file = path.join(dir, 'Résultats β.tex');
  const raw = '\uFEFF\\documentclass{article}\r\n\\begin{document}\r\nThe sample has α observations.\r\n\\end{document}\r\n';
  await fs.writeFile(file, raw, { flag: 'wx' });
  const editor = service(work), project = await editor.open(file);
  assert.equal(project.text, editorText(raw));
  const next = project.text.replace('α observations.', 'β observations.\nThe estimate is stable.');
  await editor.save(input(project, next));
  const expected = raw.replace('α observations.', 'β observations.\r\nThe estimate is stable.');
  const reopened = await verifyReopen(work, file, expected);
  return { beforeSha256: sha(raw), afterSha256: reopened.diskHash, bomPreserved: true, crlfBreaks: 5 };
}

async function mixedLineEndings(work) {
  const file = path.join(work, 'Mixed manuscript.tex');
  const raw = '\uFEFFOpening\r\nFirst section\rRemove this line’s text\nClosing\r\n';
  await fs.writeFile(file, raw, { flag: 'wx' });
  const editor = service(work), project = await editor.open(file);
  assert.equal(project.text, editorText(raw));
  const next = project.text.replace('First section', 'Updated section').replace('Remove this line’s text', '');
  // The two neighboring line breaks must still produce a blank line after a
  // round trip. A literal CR followed by a literal LF decodes as just one.
  const expected = '\uFEFFOpening\r\nUpdated section\r\r\nClosing\r\n';
  await editor.save(input(project, next));
  const reopened = await verifyReopen(work, file, expected);
  assert.equal(reopened.text, next);
  return { beforeSha256: sha(raw), afterSha256: reopened.diskHash, blankLinePreserved: true };
}

function reviewComment(text, passage) {
  const from = text.indexOf(passage);
  assert(from >= 0, 'Invalid manuscript fixture');
  return {
    id: 'pilot-comment', category: 'Clarity', title: 'Keep the original phrasing',
    explanation: 'The original passage is precise.', original: passage, replacement: 'A candidate phrase',
    from, to: from + passage.length, decision: 'dismissed', rejectionReason: 'The original is precise.',
    validity: 'current', packages: [], messages: [], replyDraft: '',
  };
}

async function reviewOnlySave(work) {
  const file = path.join(work, 'Review only.tex');
  const raw = '\uFEFFReview only\r\nThe estimate is stable.\n';
  await fs.writeFile(file, raw, { flag: 'wx' });
  // Use an older time so even a fast rewrite on a low-resolution clock is detected.
  const date = new Date('2024-04-18T12:00:00Z');
  await fs.utimes(file, date, date);
  const editor = service(work), project = await editor.open(file);
  const before = await fs.stat(file, { bigint: true });
  const comment = reviewComment(project.text, 'The estimate is stable.');
  await editor.save(input(project, project.text, { ...project.review, activeId: comment.id, comments: [comment] }));
  const after = await fs.stat(file, { bigint: true });
  assert.deepEqual([after.dev, after.ino, after.mtimeNs], [before.dev, before.ino, before.mtimeNs],
    'Review-only Save replaced the source or changed its modification time');
  const reopened = await verifyReopen(work, file, raw);
  assert.equal(reopened.review.activeId, comment.id);
  assert.deepEqual(reopened.review.comments.map(c => [c.id, c.decision, c.rejectionReason]),
    [[comment.id, 'dismissed', comment.rejectionReason]]);
  return { sourceSha256: reopened.diskHash, mtimeNs: after.mtimeNs.toString(), sameFileIdentity: true, decision: 'dismissed' };
}

async function legacyPaperHistory(work) {
  const legacy = path.join(work, '.modern-editor');
  const originals = new Map();
  async function put(relative, content) {
    const file = path.join(legacy, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, { flag: 'wx' });
    originals.set(file, content);
  }
  const article = 'Article.tex', notes = 'Notes.txt';
  const current = 'The current article.\n', other = 'The current notes.\n';
  const earlier = 'The earlier article.\r\n', earlierNotes = 'The earlier notes.\n';
  const unknown = 'An unattributed backup.\n';
  const manuscript = path.join(work, article), sibling = path.join(work, notes);
  await fs.writeFile(manuscript, current, { flag: 'wx' });
  await fs.writeFile(sibling, other, { flag: 'wx' });
  function oldReview(name, source) {
    return { schemaVersion: 1, rootFile: name, sourceHash: sha(source), activeId: null, comments: [],
      updatedAt: '2024-04-18T12:00:00.000Z' };
  }
  const comment = reviewComment(current, 'current article');
  await put('review.json', JSON.stringify({ ...oldReview(article, current), activeId: comment.id, comments: [comment] }));
  await put('reviews/article.json', JSON.stringify(oldReview(article, earlier)));
  await put('reviews/notes.json', JSON.stringify(oldReview(notes, earlierNotes)));
  for (const content of [earlier, earlierNotes, unknown]) await put('backups/source-' + sha(content) + '.tex', content);

  // Inspect before migration as well. A correct per-document copy must not
  // disguise a recovery picker that exposes another manuscript’s old backups.
  async function expectChoices(file, texts) {
    const { choices } = await inspectSourceRecovery(file);
    assert.deepEqual(choices.map(choice => choice.text).sort(), [...texts].sort(), 'Incorrect recovery choices');
  }
  await expectChoices(manuscript, [current, earlier]);
  await expectChoices(sibling, [other, earlierNotes]);
  const editor = service(work), first = await editor.open(manuscript);
  assert.equal(first.text, current);
  assert.deepEqual(first.review.comments.map(c => [c.id, c.decision]), [[comment.id, 'dismissed']]);
  assert.deepEqual((await editor.versionHistory(first.id)).versions.map(v => v.id), [sha(earlier)]);
  assert.equal((await editor.compareSavedVersion(first.id, sha(earlier))).text, earlier);
  const updated = 'The revised article.\n';
  await editor.save(input(first, updated, { ...first.review, comments: [], activeId: null }));
  const reopened = await verifyReopen(work, manuscript, updated);
  assert.equal(reopened.review.comments.length, 0, 'The old review replayed over the new one');
  const second = await editor.open(sibling);
  assert.equal(second.text, other);
  assert.equal(second.review.comments.length, 0, 'The article review appeared on the sibling');
  assert.deepEqual((await editor.versionHistory(second.id)).versions.map(v => v.id), [sha(earlierNotes)]);
  assert.equal((await editor.compareSavedVersion(second.id, sha(earlierNotes))).text, earlierNotes);
  assert.equal(await fs.readFile(sibling, 'utf8'), other);
  await expectChoices(sibling, [other, earlierNotes]);
  for (const [file, content] of originals) assert.deepEqual(await fs.readFile(file), Buffer.from(content), 'Legacy file changed');
  return { articleVersionSha256: sha(earlier), siblingVersionSha256: sha(earlierNotes),
    unattributedVersionExcluded: true, preservedLegacyFiles: originals.size };
}

async function seedMissingSource(work) {
  const original = '\uFEFFOriginal manuscript.\r\n';
  const draft = 'Revised manuscript β.\n';
  const revisedBytes = '\uFEFFRevised manuscript β.\r\n';
  const displacedBytes = '\uFEFFAnother writer’s revision.\r\n';
  const file = path.join(work, 'Paper.tex');
  await fs.writeFile(file, original, { flag: 'wx' });
  const stop = new Error('Pilot stopped at the source writer');
  // Let the actual Save path create the journal and both version backups.
  const writer = (name, data, guard, options) => {
    if (options?.preserveSourceMetadata) throw stop;
    return atomicWrite(name, data, guard, options);
  };
  const editor = new ProjectService(path.join(process.env.ME_PILOT_LOCAL_CASE || work, 'cache'), writer);
  const project = await editor.open(file);
  const home = await editor.stateDirectory(project.id);
  const marker = path.join(home, 'document.json'), recovery = path.join(home, 'recovery');
  await assert.rejects(editor.save(input(project, draft)), e => e === stop);
  const journalFile = path.join(recovery, 'save.json');
  const journal = JSON.parse(await fs.readFile(journalFile, 'utf8'));
  assert.equal(journal.baseDiskHash, sha(original));
  assert.equal(journal.targetDiskHash, sha(revisedBytes));
  if (process.platform !== 'win32') {
    // Make this same partial Windows outcome inspectable in the Mac rehearsal.
    const location = await editor.location(project.id);
    journal.windowsOriginal = location.fileIdentity;
    await fs.writeFile(journalFile, JSON.stringify(journal));
  }
  assert(journal.windowsOriginal);
  const savedJournal = await fs.readFile(journalFile);
  const stage = path.join(recovery, 'win-save-' + journal.revision + '-' + journal.targetDiskHash);
  await fs.mkdir(stage);
  const candidate = path.join(stage, 'edited'), displaced = path.join(stage, 'displaced');
  // Deterministic fixture for a partial native replacement. The real process-
  // interruption cases exercise normal cuts on either side of replacement.
  await fs.writeFile(candidate, revisedBytes, { flag: 'wx' });
  await fs.writeFile(file, displacedBytes);
  await fs.rename(file, displaced);
  await assert.rejects(service(work).open(file), { code: 'ENOENT' });
  return { file, marker, journalFile, savedJournal, candidate, displaced, original, draft, revisedBytes, displacedBytes };
}

async function missingSourceRecovery(work) {
  const { file, marker, journalFile, savedJournal, candidate, displaced, original, draft, revisedBytes, displacedBytes } =
    await seedMissingSource(work);
  const inspected = await inspectSourceRecovery(marker);
  assert.equal(inspected.name, path.basename(file));
  const choices = inspected.choices.map(c => c.text);
  for (const version of [original, draft, revisedBytes, displacedBytes])
    assert(choices.includes(version), 'Missing recovery choice for ' + sha(version));
  const selected = inspected.choices.find(c => c.text === displacedBytes);
  const destination = path.join(work, 'Recovered paper.tex');
  await writeSourceCopy(destination, selected.text);
  await assert.rejects(writeSourceCopy(destination, draft), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(destination), Buffer.from(displacedBytes));
  await assert.rejects(fs.lstat(file), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(journalFile), savedJournal);
  assert.deepEqual(await fs.readFile(displaced), Buffer.from(displacedBytes));
  assert.deepEqual(await fs.readFile(candidate), Buffer.from(revisedBytes));
  return { fixture: 'simulated-partial-replacement', originalSourceMissing: true, journalAndWorkFilesPreserved: true,
    offeredVersions: choices.length, exportedSha256: sha(displacedBytes), existingExportProtected: true };
}

module.exports.cases = {
  'new-manuscript': newManuscript,
  'existing-crlf-bom': existingCrlfBom,
  'mixed-line-endings': mixedLineEndings,
  'review-only-save': reviewOnlySave,
  'legacy-paper-history': legacyPaperHistory,
  'missing-source-recovery': missingSourceRecovery,
};
module.exports.seedMissingSource = seedMissingSource;
