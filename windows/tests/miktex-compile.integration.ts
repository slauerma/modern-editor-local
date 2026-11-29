import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { compilerEnvironment } from '../src/main/compile-inputs.ts';
import { runMiKTeXPasses } from '../src/main/miktex-compile.ts';
import { recordedLuaUnicodeModules } from '../scripts/windows-pilot/lua-unicode-evidence.ts';

const execute = promisify(execFile), bin = '/Library/TeX/texbin';
for (const engine of ['pdflatex', 'lualatex'] as const) test('host rehearsal of native pass sequencing with MacTeX ' + engine + ' and BibTeX', { skip: process.platform !== 'darwin', timeout: 60_000 }, async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const directory = await fs.mkdtemp(path.join(scratch, 'miktex-pass-rehearsal-'));
  const source = 'study paper.tex', stem = 'study paper';
  const firstLine = engine === 'pdflatex' ? '%&unavailable-format\n' : '';
  const text = firstLine + String.raw`\documentclass{article}
\begin{document}
See Section~\ref{intro} and \cite{pilot}.
\tableofcontents
\include{part}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}`;
  try {
    await Promise.all([fs.writeFile(path.join(directory, source), text),
      fs.writeFile(path.join(directory, 'part.tex'), String.raw`\section{Introduction}\label{intro}A synthetic section.`),
      fs.writeFile(path.join(directory, 'refs.bib'), '@book{pilot,author={Ada Example},title={Bibliography Rehearsal},publisher={Press},year={2001}}'),
      fs.mkdir(path.join(directory, 'home')), fs.mkdir(path.join(directory, 'tmp'))]);
    const stages: string[] = [], env = compilerEnvironment(path.join(bin, engine), directory);
    // Match CompileService's TeX Live 2025 policy for the Lua font loader.
    env.openin_any = engine === 'lualatex' ? 'r' : 'p';
    const build = await runMiKTeXPasses({ engine, source, directory, copied: new Set([source, 'part.tex','refs.bib']),
      run: async (tool, args) => {
        stages.push(tool);
        // This host has TeX Live, so translate only the distribution-specific flags.
        const hostArgs = args.filter(arg => !arg.startsWith('--include-directory=') && !['--disable-installer','--miktex-disable-maintenance'].includes(arg))
          .map(arg => ({ '--disable-write18': '-no-shell-escape', '--c-style-errors': '-file-line-error', '--dont-parse-first-line': '-no-parse-first-line' }[arg] ?? arg));
        await execute(path.join(bin, tool), hostArgs, { cwd: directory, env, timeout: 15000 });
        return 0;
      }, read: async name => fs.readFile(path.join(directory, name)),
      findStyle: async name => (await execute(path.join(bin, 'kpsewhich'), [name], { cwd: directory, env })).stdout.trim() });
    assert.equal(build.code, 0, build.reason);
    assert.deepEqual(stages, [engine,'bibtex',engine,engine]);
    assert(build.extraInputs.some(file => file.endsWith('plain.bst')));
    assert.equal((await fs.readFile(path.join(directory, stem + '.pdf'))).subarray(0,5).toString(), '%PDF-');
    const log = await fs.readFile(path.join(directory, stem + '.log'), 'utf8');
    assert.doesNotMatch(log, /undefined references|undefined citations|Rerun to get/i);
    assert.match(await fs.readFile(path.join(directory, stem + '.bbl'), 'utf8'), /Bibliography Rehearsal/i);
    assert((await fs.stat(path.join(directory, stem + '.synctex.gz'))).size > 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('private Lua font setup prints Unicode with the ordinary LuaHBTeX and fontspec entry point', { skip: process.platform !== 'darwin', timeout: 60_000 }, async () => {
  const { prepareMiKTeXLuaFonts } = await import('../src/main/miktex-lua-fonts.ts');
  const { captureBuildDirectory } = await import('../src/main/build-input-plan.ts');
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const build = await fs.mkdtemp(path.join(scratch, 'private-lua-fonts-'));
  try {
    const env = compilerEnvironment(path.join(bin, 'lualatex'), build);
    env.MIKTEX_USERROOTS = (await execute(path.join(bin, 'kpsewhich'), ['-var-value=TEXMFDIST'])).stdout.trim();
    env.openin_any = 'r'; // TeX Live's own package classes use absolute paths.
    await fs.writeFile(path.join(build, 'paper.tex'), String.raw`\documentclass{article}
\usepackage{fontspec}\begin{document}München Café.\end{document}`);
    // Model the guest's absolute Lua input check. Native MiKTeX still has
    // to validate its own search semantics and this exact build on Windows.
    await fs.writeFile(path.join(build, 'strict.lua'), `local open, attributes = io.open, lfs.attributes
function io.open(name, mode)
  if type(name) == 'string' and name:sub(1,1) == '/' and name:sub(1,#lfs.currentdir()+1) ~= lfs.currentdir() .. '/' then
    return nil, 'outside working directory'
  end
  return open(name, mode)
end
function lfs.attributes(name, field)
  if field == 'size' and type(name) == 'string' and name:sub(1,1) == '/' and
     name:sub(1,#lfs.currentdir()+1) ~= lfs.currentdir() .. '/' and
     (name:match('/tex/latex/base/') or name:match('/tex/latex/fontspec/') or name:match('/tex/latex/l3')) then
    return nil, 'outside working directory'
  end
  return attributes(name, field)
end
texconfig.kpse_init = true
`);
    const fonts = await prepareMiKTeXLuaFonts('C:\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe', env, await captureBuildDirectory(build),
      new AbortController().signal, async (_file, args, cwd, stageEnv) => {
        await execute(path.join(bin, 'lualatex'), ['--no-shell-escape', '--nosocket', ...args.slice(args.indexOf('--luaonly'))],
          { cwd, env: stageEnv, timeout: 15000 });
        return 0;
      }, { find: async (_exe, file, cwd, stageEnv) => (await execute(path.join(bin, 'kpsewhich'), [file], { cwd, env: stageEnv })).stdout.trim() });
    try {
      const include = fonts.includes.map(value => value.slice('--include-directory='.length));
      // TEXMFHOME models MiKTeX's leading private TDS package root here.
      const [overlay] = fonts.env.MIKTEX_USERROOTS.split(';');
      const renderEnv = { ...fonts.env, TEXMFHOME:overlay, TEXINPUTS: ['.', ...include, ''].join(path.delimiter) };
      for (let pass = 0; pass < 2; pass++) {
        if (pass === 1) {
          const original = await fs.readFile(path.join(overlay, 'tex/latex/base/article.cls'));
          await fs.writeFile(path.join(build, 'article.cls'), Buffer.concat([Buffer.from('\\typeout{LOCAL CLASS SELECTED}\n'), original]));
        }
        await execute(path.join(bin, 'lualatex'), ['--fmt=lualatex', '--nosocket', '--no-shell-escape', '--recorder', '--halt-on-error',
          '--interaction=nonstopmode', '--lua=strict.lua', './paper.tex'], { env: renderEnv, cwd: build, timeout: 15000 });
        const fls = await fs.readFile(path.join(build, 'paper.fls'), 'utf8');
        assert(fls.includes(path.join(overlay, 'tex/latex/fontspec/fontspec.sty')));
        if (pass === 0) assert(fls.includes(path.join(overlay, 'tex/latex/base/article.cls')));
        else assert.match(await fs.readFile(path.join(build, 'paper.log'), 'utf8'), /LOCAL CLASS SELECTED/);
        const evidence = await recordedLuaUnicodeModules(build, env.MIKTEX_USERROOTS);
        assert.deepEqual(evidence.manuscriptRecorderInputsFromSelectedTree.map(input => input.filename), ['lua-uni-case.lua', 'lua-uni-parse.lua', 'lua-uni-normalize.lua']);
        assert(fls.includes('luaotfload-names.'));
        assert(fls.includes(pass === 0 ? 'lmroman10-regular.otf' : 'lmroman10-regular.luc'));
      }
      const log = await fs.readFile(path.join(build, 'paper.log'), 'utf8');
      assert.doesNotMatch(log, /fontloader.*error|missing character|reverting to OT1/i);
      const { stdout } = await execute('pdftotext', [path.join(build, 'paper.pdf'), '-']);
      assert.match(stdout, /München Café/);
      assert((await fonts.verifiedInputs()).length > 20);
    } finally { await fonts.close(); }
  } finally { await fs.rm(build, { recursive: true, force: true }); }
});
