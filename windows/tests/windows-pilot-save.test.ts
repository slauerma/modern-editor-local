import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { pilotSaveAttempt } = createRequire(import.meta.url)('../scripts/windows-pilot/live-data.cjs');
const fixture = { paper: 'a/manuscript.tex', original: 'wrong A', corrected: 'right A', unsaved: 'right B' };
const report = { ownerSha256: 'a'.repeat(64), transport: { requestSha256: 'b'.repeat(64), turnSha256: 'c'.repeat(64) } };
for (const phase of ['review', 'chat']) {
  test('the ' + phase + ' pilot accepts a second acknowledged identical Save and rejects other writes', () => {
    const data = { project: { path: fixture.paper, id: 'paper-a' }, proposal: true, answerValidated: true };
    const before = Buffer.from(phase === 'review' ? fixture.original : fixture.corrected);
    const text = phase === 'review' ? fixture.corrected : fixture.unsaved, after = Buffer.from(text);
    const input = { projectId: data.project.id, text, review: { comments: [{ id: 'proposal', decision: 'applied' }] } };
    const attempt = (details: object, disk: Buffer, payload: object = input, receipt: object = report) =>
      pilotSaveAttempt(phase, fixture, details, payload, receipt, disk);
    const first = attempt(data, before);
    assert.equal(first.repeated, false);
    assert.throws(() => attempt(data, after), /save-unexpected-initial-disk/);
    assert.throws(() => attempt({ ...data, saving: true }, after), /save-already-in-progress/);
    const saved = { ...data, acknowledgedSave: first.key };
    assert.deepEqual(attempt(saved, after), { ...first, repeated: true });
    assert.throws(() => attempt(saved, before), /save-disk-changed-after-acknowledgement/);
    assert.throws(() => attempt(saved, after, { ...input, text: 'other' }), /save-unexpected-draft/);
    assert.throws(() => attempt(saved, after, { ...input, projectId: 'paper-b' }), /save-wrong-paper/);
    assert.throws(() => attempt(saved, after, { ...input, review: { comments: [] } }), /save-changed-after-acknowledgement/);
    assert.throws(() => attempt(saved, after, input, { ...report, ownerSha256: 'd'.repeat(64) }), /save-changed-after-acknowledgement/);
    assert.throws(() => attempt(saved, after, input, { ...report, transport: { ...report.transport, turnSha256: 'e'.repeat(64) } }), /save-changed-after-acknowledgement/);
  });
}
