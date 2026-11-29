import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { coldXeFormatEvidence, texPilotCaseFailure, texPilotDiagnostic } from '../scripts/windows-pilot/tex-pilot-diagnostic.ts';
import { recordedLuaUnicodeModules } from '../scripts/windows-pilot/lua-unicode-evidence.ts';

test('cold Xe qualification requires the builder before the actual Xe manuscript stages', () => {
  const builder = 'Preparing the private MiKTeX xelatex format.';
  const engine = 'MiKTeX xelatex';
  assert.deepEqual(coldXeFormatEvidence([builder, 'x'.repeat(40000), engine, engine].join('\r\n')),
    { coldFormatBuilderObserved:true, manuscriptPasses:2, observedStages:['xelatex','xelatex'] });
  for (const lines of [[engine,engine], [builder,engine], [engine,builder,engine],
    [builder,engine,'MiKTeX lualatex',engine], [builder,builder,engine,engine]]) {
    assert.equal(coldXeFormatEvidence(lines.join('\n')), null);
  }
});

test('shared TeX diagnostics disclose component names and fixed failure categories', () => {
  assert.deepEqual(texPilotDiagnostic("LaTeX Error: File `etoolbox.sty' not found."),
    { diagnostic:'missing-package-file', missing:['etoolbox.sty'] });
  assert.deepEqual(texPilotDiagnostic("I can't find the format file `xelatex.fmt'!"),
    { diagnostic:'missing-format', missing:['xelatex.fmt'] });
  assert.deepEqual(texPilotDiagnostic('The font "Latin Modern Roman" cannot be found.'),
    { diagnostic:'missing-font', missing:['Latin Modern Roman'] });
  assert.equal(texPilotDiagnostic('unrecognized option --example').diagnostic, 'unsupported-command-option');
  assert.equal(texPilotDiagnostic('PDF dependencies are not verified. Unsupported external input: C:\\private\\file')
    .diagnostic, 'unverified-toolchain-root-or-input');
  assert.equal(texPilotDiagnostic("LaTeX Error: File `C:\\private\\secret.sty' not found.").diagnostic, 'other');
  assert.equal(texPilotDiagnostic('failed', 'EPERM').diagnostic, 'executable-or-file-access-denied');
  assert.equal(texPilotDiagnostic('cross-references did not settle within five LaTeX passes').diagnostic, 'unresolved-cross-references');
  const recorderWarning = 'PDF dependencies are not verified.';
  assert.deepEqual(texPilotDiagnostic(recorderWarning + " LaTeX Error: File 'GraphemeBreakProperty.txt' not found."), { diagnostic:'engine-cannot-resolve-unicode-data' });
  assert.equal(texPilotDiagnostic(recorderWarning + ' MiKTeX internal error').diagnostic, 'miktex-internal-error');
  assert.equal(texPilotDiagnostic(recorderWarning + ' miktex-makefmt did not succeed.').diagnostic, 'private-format-preparation-failed');
  const fontError = "luaotfload-tool.lua:183: module 'alt_getopt' not found";
  assert.deepEqual(texPilotDiagnostic('MiKTeX could not build the private Latin Modern font index.\n' + fontError),
    { diagnostic:'lua-font-indexer-cannot-resolve-alt_getopt' });
  const paperError = "luaotfload-features.lua:849: module 'lua-uni-normalize' not found";
  assert.deepEqual(texPilotDiagnostic('Preparing the private LuaLaTeX font index.\r\nMiKTeX lualatex\r\n' + paperError),
    { diagnostic:'lua-manuscript-cannot-resolve-lua-uni-normalize' });
  assert.deepEqual(texPilotDiagnostic(paperError), { diagnostic:'lua-cannot-resolve-lua-uni-normalize' });
  assert.deepEqual(texPilotDiagnostic('MiKTeX could not check the location of alt_getopt.lua.'),
    { diagnostic:'lua-font-package-lookup-failed' });
  assert.deepEqual(texPilotDiagnostic('The LuaLaTeX recorder did not list lua-uni-case.lua.'),
    { diagnostic:'lua-unicode-input-origin-unverified' });
});

test('Lua Unicode qualification rejects a missing recorder entry and an additional source outside the package tree', async t => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const build = await fs.mkdtemp(path.join(scratch, 'lua-recorder-test-'));
  t.after(() => fs.rm(build, { recursive: true, force: true }));
  const packages = path.join(build, 'packages'), outside = path.join(build, 'lua-uni-case.lua');
  await fs.mkdir(packages);
  const selected = path.join(packages, 'lua-uni-case.lua'), record = path.join(build, 'paper.fls');
  await fs.writeFile(selected, 'fixture');
  await fs.writeFile(record, 'OUTPUT ' + selected);
  await assert.rejects(recordedLuaUnicodeModules(build, packages), /did not list lua-uni-case\.lua/);
  await fs.writeFile(record, 'INPUT ' + selected + '\nINPUT ' + outside);
  await assert.rejects(recordedLuaUnicodeModules(build, packages), /did not identify a unique lua-uni-case\.lua/);
});

test('a failed engine lookup retains the stage and conflicts only with prerequisites checked for this case', () => {
  const details = texPilotDiagnostic("LaTeX Error: File `article.cls' not found.");
  const build = { engine:'lualatex', successfulExitAndPdf:false, observedStages:['lualatex'], dependenciesVerified:true };
  const reason = 'lualatex-build-or-dependencies-failed';
  assert.deepEqual(texPilotCaseFailure(details, reason, ['lualatex','article.cls','fontspec.sty'], build),
    { status:'FAIL', reason:'preflight-runtime-lookup-disagreement',
      evidence:{ phase:'workflow', ...build, diagnostic:'preflight-runtime-lookup-disagreement', workflowCheck:reason,
        foundByPreflight:['article.cls'], reportedMissing:['article.cls'] } });
  assert.deepEqual(texPilotCaseFailure(details, reason, ['fontspec.sty'], build),
    { status:'SKIP', reason:'missing-package-file', missing:['article.cls'], evidence:{ phase:'workflow', ...build, diagnostic:'missing-package-file' } });
  assert.deepEqual(texPilotCaseFailure(details, 'tex-file-lookup-failed', undefined),
    { status:'FAIL', reason:'tex-file-lookup-failed', evidence:{ phase:'prerequisite-check', diagnostic:'missing-package-file' } });
});
