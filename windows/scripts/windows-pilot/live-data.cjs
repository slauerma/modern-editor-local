const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, randomInt } = require('node:crypto');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, object) => {
  fs.writeFileSync(file + '.new', JSON.stringify(object, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.new', file);
};
const reviewInstructions = 'Use references_read to read the current-draft resource. Check whether the combined count equals the sum of the North and South groups. Propose exactly one anchored replacement correcting only the mistaken total in the existing sentence. Leave everything else unchanged.';
const chatQuestion = 'Read the current-draft resource with references_read. What is the current batch code and how many observations are in the North group and the South group? Give the batch code, then write North followed by its count and South followed by its count.';

function fixtures(work, spec) {
  const name = 'manuscript.tex';
  const paper = path.join(work, 'paper-a', name);
  const second = path.join(work, 'paper-b', name);
  const totalSentence = n => 'Together the two groups contain ' + n + ' observations.';
  const original = [
    '\\documentclass{article}', '\\begin{document}', 'The batch code is ' + spec.codeA + '.', 'The two group counts are authoritative.',
    'The North group contains ' + spec.north + ' observations and the South group contains ' + spec.south + ' observations.',
    totalSentence(spec.wrong), '\\end{document}', ''
  ].join('\n');
  const corrected = original.replace(totalSentence(spec.wrong), totalSentence(spec.north + spec.south));
  const unsaved = corrected.replace(spec.codeA, spec.codeB);
  const other = ['\\documentclass{article}', '\\begin{document}', 'A separate disposable manuscript.', '\\end{document}', ''].join('\n');
  const state = path.join(path.dirname(paper), '.modern-editor', 'documents', hash(name));
  return { name, paper, second, original, corrected, unsaved, other, state, review: path.join(state, 'review.json') };
}
function createFixtures(work) {
  const code = () => 'BATCH-' + randomBytes(8).toString('hex');
  const spec = { north: randomInt(111, 195), south: randomInt(231, 315), wrong: randomInt(710, 910), codeA: code(), codeB: code() };
  if (spec.codeA === spec.codeB) throw new Error('Fixture collision');
  const fixture = fixtures(work, spec);
  for (const [file, content] of [[fixture.paper, fixture.original], [fixture.second, fixture.other]]) {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
  }
  write(path.join(work, 'fixture.json'), spec);
  return fixture;
}
function anchorMatches(fixture, c) {
  return c && c.decision === 'open' && c.validity === 'current' && typeof c.replacement === 'string' &&
    c.reviewedSourceHash === hash(fixture.original) && Number.isInteger(c.from) && Number.isInteger(c.to) &&
    c.from >= 0 && c.from < c.to && c.to <= fixture.original.length &&
    fixture.original.slice(c.from, c.to) === c.original &&
    fixture.original.slice(0, c.from) + c.replacement + fixture.original.slice(c.to) === fixture.corrected;
}
function answerMatches(spec, answer) {
  if (typeof answer !== 'string' || !answer.includes(spec.codeB) || answer.includes(spec.codeA)) return false;
  const stripped = answer.replace(/BATCH-[A-Za-z0-9]+/g, '').replace(/[*_\x60|]/g, ' ');
  const counts = new Map();
  for (const match of stripped.matchAll(/\b(north|south)\b((?:(?!\bnorth\b|\bsouth\b)[^0-9]){0,60})(\d+)\b/gi)) {
    const group = match[1].toLowerCase(), count = Number(match[3]);
    if (counts.has(group) && counts.get(group) !== count) return false;
    counts.set(group, count);
  }
  return counts.get('north') === spec.north && counts.get('south') === spec.south;
}
function pilotSaveAttempt(phase, fixture, data, input, report, diskBytes) {
  const refuse = code => { throw Object.assign(new Error(code), { pilotCode: code }); };
  if (phase !== 'review' && phase !== 'chat') refuse('save-unexpected-phase');
  if (data.project?.path !== fixture.paper || !input?.projectId || input.projectId !== data.project.id)
    refuse('save-wrong-paper');
  if (!(phase === 'review' ? data.proposal : data.answerValidated)) refuse('save-before-validation');
  if (data.saving) refuse('save-already-in-progress');
  const before = phase === 'review' ? fixture.original : fixture.corrected;
  const after = phase === 'review' ? fixture.corrected : fixture.unsaved;
  if (input.text !== after) refuse('save-unexpected-draft');
  const owner = report.ownerSha256, turn = report.transport?.turnSha256, request = report.transport?.requestSha256;
  if (![owner, turn, request].every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)))
    refuse('save-missing-request-ownership');
  const key = hash(JSON.stringify([phase, fixture.paper, owner, turn, request, input.projectId, input.text, input.review]));
  const repeated = data.acknowledgedSave !== undefined;
  if (repeated && data.acknowledgedSave !== key) refuse('save-changed-after-acknowledgement');
  if (!diskBytes.equals(Buffer.from(repeated ? after : before)))
    refuse(repeated ? 'save-disk-changed-after-acknowledgement' : 'save-unexpected-initial-disk');
  return { key, repeated };
}
module.exports = { hash, read, write, fixtures, createFixtures, anchorMatches, answerMatches, reviewInstructions, chatQuestion, pilotSaveAttempt };
