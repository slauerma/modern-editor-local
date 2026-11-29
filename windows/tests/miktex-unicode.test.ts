import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { readMiKTeXFormatUnicode } from '../src/main/miktex-unicode.ts';

test('cold Unicode formats use private verified package bytes and diagnose the missing package', async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'unicode-data-'));
  try {
    const source = path.join(root, 'tex/generic/unicode-data'), stage = path.join(root, 'stage');
    await fs.mkdir(source, { recursive: true }); await fs.mkdir(stage);
    await fs.writeFile(path.join(source, 'ScriptExtensions.txt'), 'script fixture');
    await fs.writeFile(path.join(source, 'unrelated.txt'), 'unrelated');
    const grapheme = path.join(source, 'GraphemeBreakProperty.txt');
    await assert.rejects(readMiKTeXFormatUnicode(root), /GraphemeBreakProperty\.txt.*unicode-data/);
    await fs.writeFile(grapheme, 'exact selected release');
    const initial = await readMiKTeXFormatUnicode(root);
    await fs.writeFile(grapheme, 'updated');
    assert.notEqual((await readMiKTeXFormatUnicode(root)).fingerprint, initial.fingerprint);
    await initial.stageInto(stage);
    assert.deepEqual((await fs.readdir(stage)).sort(), ['GraphemeBreakProperty.txt', 'ScriptExtensions.txt']);
    assert.equal(await fs.readFile(path.join(stage, 'GraphemeBreakProperty.txt'), 'utf8'), 'exact selected release');
    await assert.rejects(initial.stageInto(stage), { code: 'EEXIST' });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
