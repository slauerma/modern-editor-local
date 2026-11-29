import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { captureBuildDirectory } from '../src/main/build-input-plan.ts';
import { prepareMiKTeXLuaFonts } from '../src/main/miktex-lua-fonts.ts';
import { runLuaFontStage } from '../src/main/miktex-lua-modules.ts';
import { stageLuaTexTree } from '../src/main/miktex-lua-tex-tree.ts';
import { texPilotDiagnostic } from '../scripts/windows-pilot/tex-pilot-diagnostic.ts';

test('MiKTeX indexes only job-local Latin Modern copies and rechecks the copied inputs', async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'lua-font-test-'));
  try {
    const build = path.join(root, 'build'), packages = path.join(root, 'packages');
    await fs.mkdir(build); await fs.mkdir(packages);
    const names = ['fonts/opentype/public/lm/lmroman10-regular.otf', 'tex/generic/unicode-data/ScriptExtensions.txt',
      'tex/luatex/luaotfload/luaotfload-blacklist.cnf', 'scripts/luaotfload/luaotfload-tool.lua', 'tex/generic/unicode-data/GraphemeBreakProperty.txt',
      'tex/luatex/lua-alt-getopt/alt_getopt.lua', 'tex/luatex/lua-uni-algos/lua-uni-case.lua',
      'tex/luatex/lua-uni-algos/lua-uni-parse.lua', 'tex/luatex/lua-uni-algos/lua-uni-normalize.lua', 'tex/luatex/lualibs/lualibs.lua',
      'tex/latex/base/article.cls', 'tex/latex/selected/pilot.sty', 'tex/latex/selected/sibling.def',
      'tex/latex/selected/manual.pdf', 'tex/latex/unrelated/other.sty'];
    for (const name of names) {
      const file = path.join(packages, name);
      await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, name);
    }
    await fs.writeFile(path.join(build, 'luaotfload-tool.lua'), 'manuscript fixture');
    const identity = await captureBuildDirectory(build);
    const env = { MIKTEX_USERROOTS: packages, MIKTEX_LUALATEX_CORE_ALLOWUNSAFEOUTPUTFILES: 'false' };
    const signal = new AbortController().signal;
    const prepare = () => prepareMiKTeXLuaFonts('C:\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe', env, identity, signal, async (file, args, cwd, child) => {
      assert.equal(path.win32.basename(file), 'lualatex.exe');
      assert(args.includes('--disable-write18') && args.includes('--disable-installer') && args.includes('--nosocket'));
      assert.deepEqual(args.slice(-3), ['--luaonly', './luaotfload-tool.lua', '--update']);
      assert.equal(child.MIKTEX_LUALATEX_CORE_ALLOWUNSAFEOUTPUTFILES, 'false');
      assert.equal(child.TEXINPUTS, '.'); assert.equal(path.dirname(cwd), build);
      assert.equal(await fs.readFile(path.join(cwd, 'luaotfload-tool.lua'), 'utf8'), names[3]);
      assert.equal(await fs.readFile(path.join(child.OPENTYPEFONTS!, 'lmroman10-regular.otf'), 'utf8'), names[0]);
      return 0;
    }, { resolvedInputs: ['tex/latex/base/article.cls', 'tex/latex/selected/pilot.sty', 'tex/latex/selected/sibling.def',
      'tex/luatex/lua-uni-algos/lua-uni-case.lua'].map(file => path.join(packages, file)) });
    const a = await prepare(), b = await prepare();
    assert.notEqual(a.env.TEXMFCACHE, b.env.TEXMFCACHE);
    assert(a.includes.every(arg => arg.startsWith('--include-directory=' + build + path.sep)));
    const [overlay, original] = a.env.MIKTEX_USERROOTS.split(';');
    assert.equal(original, packages);
    const privateClass = path.join(overlay, 'tex/latex/base/article.cls');
    assert.equal((await fs.lstat(privateClass)).nlink, 1);
    assert.equal(await fs.readFile(path.join(overlay, 'tex/latex/selected/sibling.def'), 'utf8'), 'tex/latex/selected/sibling.def');
    await assert.rejects(fs.stat(path.join(overlay, 'tex/latex/selected/manual.pdf')), { code:'ENOENT' });
    await assert.rejects(fs.stat(path.join(overlay, 'tex/latex/unrelated/other.sty')), { code:'ENOENT' });
    await assert.rejects(fs.stat(path.join(overlay, 'tex/luatex/lua-uni-algos/lua-uni-case.lua')), { code:'ENOENT' });
    assert.equal((await a.verifiedInputs()).length, 8);
    await fs.writeFile(privateClass, 'modified private copy');
    await assert.rejects(a.verifiedInputs(), /changed during compilation/);
    assert.equal(await fs.readFile(path.join(packages, 'tex/latex/base/article.cls'), 'utf8'), 'tex/latex/base/article.cls');
    await fs.writeFile(path.join(packages, names[0]!), 'new font');
    await assert.rejects(b.verifiedInputs(), /changed during compilation/);
    await a.close(); await b.close();
    assert.deepEqual(await fs.readdir(build), ['luaotfload-tool.lua']);
    await fs.unlink(path.join(packages, names[0]!));
    await assert.rejects(prepare(), /Missing installed Lua font resource/);
    assert.deepEqual(await fs.readdir(build), ['luaotfload-tool.lua']);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('the Lua TDS mirror bounds selected groups and rejects linked or oversized runtime entries', async t => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'lua-tds-test-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  const packages = path.join(root, 'packages'), stage = path.join(root, 'stage');
  const core = path.join(packages, 'tex/latex/base');
  await fs.mkdir(core, { recursive:true }); await fs.mkdir(stage);
  const origin = await captureBuildDirectory(packages), destination = await captureBuildDirectory(stage), signal = new AbortController().signal;
  const references = Array.from({ length:64 }, (_, i) => path.join(packages, 'tex', 'latex', 'package-' + i, 'entry.sty'));
  await assert.rejects(stageLuaTexTree(origin, destination, references, signal), /more than 64/);
  await assert.rejects(stageLuaTexTree(origin, destination, [path.join(core, 'vanished.sty')], signal), /disappeared after input planning/);
  await fs.writeFile(path.join(root, 'outside.tex'), 'outside');
  await fs.link(path.join(root, 'outside.tex'), path.join(core, 'linked.tex'));
  await assert.rejects(stageLuaTexTree(origin, destination, [], signal), /Linked or non-regular/);
  await fs.unlink(path.join(core, 'linked.tex'));
  const large = path.join(core, 'large.tex');
  await fs.writeFile(large, ''); await fs.truncate(large, 4_000_001);
  await assert.rejects(stageLuaTexTree(origin, destination, [], signal), /at most 4000000 bytes/);
});

test('Lua font preparation names missing modules together and distinguishes a resolver failure', async t => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'lua-module-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const packages = path.join(root, 'packages'), build = path.join(root, 'build');
  await fs.mkdir(packages); await fs.mkdir(build);
  const put = async (relative: string) => {
    const file = path.join(packages, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'fixture');
  };
  await put('tex/luatex/lualibs/lualibs.lua');
  const identity = await captureBuildDirectory(build), signal = new AbortController().signal;
  const missing: string[] = [];
  let indexed = 0;
  const env = { MIKTEX_USERROOTS: packages };
  const exe = 'C:\\MiKTeX\\miktex\\bin\\x64\\pdflatex.exe';
  await assert.rejects(prepareMiKTeXLuaFonts(exe, env, identity, signal, async () => { indexed++; return 1; },
    { find: async (_exe, file) => { missing.push(file); return ''; } }), (error: Error) => {
    assert.match(error.message, /lua-alt-getopt \(alt_getopt\.lua\), lua-uni-algos \(lua-uni-case\.lua\)/);
    assert.deepEqual(texPilotDiagnostic(error.message), { diagnostic:'missing-lua-font-package-files',
      missing:['alt_getopt.lua', 'lua-uni-case.lua', 'lua-uni-parse.lua', 'lua-uni-normalize.lua'] });
    return true;
  });
  assert.deepEqual(missing, ['alt_getopt.lua', 'lua-uni-case.lua', 'lua-uni-parse.lua', 'lua-uni-normalize.lua']);
  assert.equal(indexed, 0);
  assert.deepEqual(await fs.readdir(build), []);
  await assert.rejects(prepareMiKTeXLuaFonts(exe, env, identity, signal, async () => { indexed++; return 1; },
    { find: async () => { throw new Error('permission denied'); } }), (error: Error) => {
    assert.deepEqual(texPilotDiagnostic(error.message), { diagnostic:'executable-or-file-access-denied' });
    return true;
  });

  for (const name of ['scripts/lua-alt-getopt/alt_getopt.lua', 'tex/luatex/lua-uni-algos/lua-uni-case.lua',
    'tex/luatex/lua-uni-algos/lua-uni-parse.lua', 'tex/luatex/lua-uni-algos/lua-uni-normalize.lua', 'fonts/opentype/public/lm/lmroman10-regular.otf',
    'tex/generic/unicode-data/ScriptExtensions.txt', 'tex/generic/unicode-data/GraphemeBreakProperty.txt',
    'tex/luatex/luaotfload/luaotfload-blacklist.cnf', 'scripts/luaotfload/luaotfload-tool.lua']) await put(name);
  await assert.rejects(prepareMiKTeXLuaFonts(exe, env, identity, signal, async (_file, _args, _cwd, _env, output) => {
    indexed++; output("module 'lua-uni-"); output("case' not found"); return 1;
  }, { find: async (_exe, file) => {
    assert.equal(file, 'alt_getopt.lua');
    return path.join(packages, 'scripts', 'lua-alt-getopt', file);
  } }), (error: Error) => {
    assert.match(error.message, /editor located lua-uni-case\.lua/);
    assert.deepEqual(texPilotDiagnostic(error.message), { diagnostic:'lua-font-indexer-cannot-resolve-lua-uni-case' });
    return true;
  });
  assert.equal(indexed, 1);
  assert.deepEqual(await fs.readdir(build), []);
});

test('manuscript Lua module diagnostics preserve engine failure, successful recovery and cancellation', async () => {
  for (const code of [0, null, 1]) {
    const pass = runLuaFontStage('manuscript engine', async output => {
      output("luaotfload-features.lua:849: module 'lua-uni-");
      output("normalize'\nnot found");
      return code;
    });
    if (code === 1) await assert.rejects(pass, (error: Error) => {
      assert.match(error.message, /manuscript engine reported module 'lua-uni-normalize' not found/);
      assert.match(error.message, /lua-uni-algos/);
      assert.deepEqual(texPilotDiagnostic(error.message), { diagnostic:'lua-manuscript-cannot-resolve-lua-uni-normalize' });
      return true;
    });
    else assert.equal(await pass, code);
  }
});
