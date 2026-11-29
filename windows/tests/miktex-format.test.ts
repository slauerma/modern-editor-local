import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { miktexFormatArgs, pinnedMiKTeXEnvironment, prepareMiKTeXFormat } from '../src/main/miktex-format.ts';
import { xeStartupDirectory } from '../src/main/miktex-format-inputs.ts';

test('explicit cold preparation publishes only a complete private format, and reuses it for later builds', async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'format with spaces-'));
  try {
    const packages = path.join(root, 'packages'), data = path.join(root, 'data'), bin = path.join(packages, 'miktex', 'bin', 'x64');
    const base = path.join(packages, 'tex', 'latex', 'base'), source = path.join(base, 'latex.ltx');
    const installs = path.join(root, 'i');
    for (const dir of [bin, base, data, installs]) await fs.mkdir(dir, { recursive: true });
    for (const name of ['miktex-makefmt.exe','miktex-pdftex.exe']) await fs.writeFile(path.join(bin, name), name);
    await fs.writeFile(source, 'LaTeX core fixture');
    const engineConfigs = path.join(packages, 'miktex', 'config');
    await fs.mkdir(engineConfigs);
    for (const name of ['pdflatex', 'xelatex']) await fs.writeFile(path.join(engineConfigs, name + '.ini'), '[Core.FileTypes.tex]\n');
    for (const name of ['xetex', 'pdftex']) await fs.writeFile(path.join(engineConfigs, name + '.ini'), '!include texapp.ini\n');
    await fs.writeFile(path.join(engineConfigs, 'texapp.ini'), 'save_size = 123456\n');
    await fs.writeFile(path.join(engineConfigs, 'texmfapp.ini'), 'buf_size = 12000\n');
    const env = { MIKTEX_USERINSTALL: installs, MIKTEX_USERROOTS: packages, MIKTEX_USERDATA: data, MIKTEX_USERSTARTUPFILE: path.join(root, 'private.ini') };
    const selected = path.join(bin, 'pdflatex.exe');
    let count = 0;
    const build = async (file: string, args: string[], cwd: string, child: NodeJS.ProcessEnv) => {
      count++;
      assert.equal(file, path.join(bin, 'miktex-makefmt.exe'));
      assert.equal(await fs.readFile(path.join(child.MIKTEX_USERINSTALL!, 'miktex', 'config', 'texapp.ini'), 'utf8'), 'save_size = 123456\n');
      assert.deepEqual(await fs.readdir(cwd), []);
      assert(args.includes('--disable-installer') && args.includes('--engine-option=--disable-write18'));
      assert(child.MIKTEX_USERDATA!.startsWith(data + path.sep) && child.MIKTEX_USERDATA !== data);
      const dir = path.join(child.MIKTEX_USERDATA!, 'miktex', 'data', 'le', 'pdftex');
      await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, 'pdflatex.fmt'), 'complete dump');
      return 0;
    };
    await assert.rejects(prepareMiKTeXFormat('pdflatex', selected, env, async (_tool, _args, _cwd, child) => {
      await fs.writeFile(path.join(child.MIKTEX_LOG_DIR!, 'miktex-makefmt_2026-11-28-160000.out'), "! LaTeX Error: File 'fixture.sty' not found.");
      return 1;
    }), /fixture[.]sty/);
    const [one, two] = await Promise.all([prepareMiKTeXFormat('pdflatex', selected, env, build), prepareMiKTeXFormat('pdflatex', selected, env, build)]);
    assert.deepEqual(one, two);
    assert.match(path.relative(installs, one.install), /^[a-f0-9]{24}$/);
    assert.equal(path.dirname(one.install), installs);
    assert.equal(path.relative(one.root, one.file), path.join('miktex','data','le','pdftex','pdflatex.fmt'));
    assert.equal(await fs.readFile(one.file, 'utf8'), 'complete dump');
    const after = count;
    assert.deepEqual(await prepareMiKTeXFormat('pdflatex', selected, env, build), one);
    assert.equal(count, after);
    await fs.appendFile(source, ' changed');
    const newCore = await prepareMiKTeXFormat('pdflatex', selected, env, build);
    assert.notEqual(newCore.file, one.file);
    assert.equal(newCore.install, one.install);
    assert.equal(count, after + 1);
    assert((await fs.readdir(path.join(data, 'formats'))).every(name => !name.startsWith('prepare-')));
    const engineEnv = pinnedMiKTeXEnvironment('pdflatex', env, one.root);
    assert.equal(engineEnv.MIKTEX_USERROOTS, one.root + ';' + packages);
    assert.equal(engineEnv.MIKTEX_PDFLATEX_CORE_LASTUSERMAINTENANCE, '0');
    assert.equal(engineEnv.MIKTEX_PDFTEX_CORE_LASTADMINMAINTENANCE, '0');
    assert(!('MIKTEX_CORE_LASTUSERMAINTENANCE' in env));
    await fs.writeFile(path.join(bin, 'miktex-xetex.exe'), 'engine fixture');
    const unicode = path.join(packages, 'tex', 'generic', 'unicode-data');
    await fs.mkdir(unicode, { recursive: true });
    await fs.writeFile(path.join(unicode, 'GraphemeBreakProperty.txt'), 'table fixture');
    await fs.writeFile(path.join(unicode, 'ScriptExtensions.txt'), 'extensions fixture');
    await fs.writeFile(path.join(base, 'fonttext.ltx'), 'text fonts');
    for (const name of ['load-unicode-data.tex', 'load-unicode-math-classes.tex', 'load-unicode-xetex-classes.tex'])
      await fs.writeFile(path.join(unicode, name), 'Unicode loader');
    const language = path.join(packages, 'tex', 'generic', 'knuth-lib');
    await fs.mkdir(language);
    await fs.writeFile(path.join(language, 'hyphen.tex'), 'English patterns');
    const startup = path.join(packages, 'tex', 'latex', 'tex-ini-files');
    const l3kernel = path.join(packages, 'tex', 'latex', 'l3kernel');
    for (const directory of [startup, l3kernel]) await fs.mkdir(directory);
    await fs.writeFile(path.join(startup, 'xelatex.ini'), '\\input latex.ltx');
    const vendorStartup = path.join(packages, 'tex', 'latex', 'latexconfig');
    await fs.mkdir(vendorStartup);
    await fs.writeFile(path.join(vendorStartup, 'xelatex.ini'), '% MiKTeX startup variant\n\\input latex.ltx');
    for (const preferred of [vendorStartup, startup]) {
      const resolved = await xeStartupDirectory(packages, async () => path.join(preferred, 'xelatex.ini'));
      assert.equal(resolved.path, preferred);
    }
    await assert.rejects(xeStartupDirectory(packages, async () => path.join(root, 'swp', 'xelatex.ini')), /did not select a verified/);
    await fs.unlink(path.join(vendorStartup, 'xelatex.ini'));
    await fs.writeFile(path.join(l3kernel, 'expl3.ltx'), 'kernel loader');
    await fs.writeFile(path.join(l3kernel, 'expl3-code.tex'), 'kernel primitives');
    const font = path.join(packages, 'fonts', 'cmr10.tfm');
    await fs.mkdir(path.dirname(font)); await fs.writeFile(font, 'font metrics');
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, build), /xelatex format preparation.*knuth-lib/);
    await fs.writeFile(path.join(language, 'null.tex'), '');
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, async () => 1),
      /XeLaTeX’s startup format.*before reading the paper.*code 1.*pdfLaTeX or LuaLaTeX/);
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, async (_file, _args, cwd) => {
      await fs.writeFile(path.join(cwd, 'xelatex.log'), '! Missing format input.');
      return 1;
    }), /! Missing format input\./);
    const makeXe = async (file: string, args: string[], cwd: string, child: NodeJS.ProcessEnv) => {
      assert.equal(file, path.join(bin, 'miktex-xetex.exe'));
      assert(args.includes('--initialize') && args.includes('--disable-write18') && args.includes('--miktex-disable-installer'));
      assert(args.includes('--recorder') && args.includes('--miktex-disable-maintenance') && !args.some(flag => flag.includes('include-directory')));
      assert.equal(args.at(-1), './xelatex.ini');
      assert.equal(child.MIKTEX_USERROOTS, packages);
      assert(cwd.startsWith(data + path.sep));
      assert.equal(await fs.readFile(path.join(cwd, 'GraphemeBreakProperty.txt'), 'utf8'), 'table fixture');
      assert.equal(await fs.readFile(path.join(cwd, 'load-unicode-data.tex'), 'utf8'), 'Unicode loader');
      assert.equal(await fs.readFile(path.join(cwd, 'fonttext.ltx'), 'utf8'), 'text fonts');
      assert.equal(await fs.readFile(path.join(cwd, 'hyphen.tex'), 'utf8'), 'English patterns');
      await fs.writeFile(path.join(cwd, 'xelatex.fmt'), 'xelatex dump');
      await fs.writeFile(path.join(cwd, 'xelatex.fls'), [
        'PWD "' + cwd + '"', 'INPUT ./xelatex.ini', 'INPUT latex.ltx', 'INPUT expl3.ltx', 'INPUT expl3-code.tex',
        'INPUT fonttext.ltx', 'INPUT "' + font + '"', 'OUTPUT xelatex.fmt',
      ].join('\r\n') + '\r\n');
      return 0;
    };
    for (const override of ['INPUT ' + path.join(root, 'swp', 'latex.ltx'), 'INPUT ' + path.join(l3kernel, 'expl3-code.tex')]) {
      await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, async (file, args, cwd, child) => {
        await makeXe(file, args, cwd, child);
        await fs.appendFile(path.join(cwd, 'xelatex.fls'), override + '\n'); return 0;
      }), /outside its selected startup files/);
    }
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, async (file, args, cwd, child) => {
      await makeXe(file, args, cwd, child);
      await fs.writeFile(path.join(cwd, 'xelatex.fls'), 'INPUT latex.ltx\n');
      return 0;
    }), /did not record/);
    const abort = new AbortController();
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, async (file, args, cwd, child) => {
      await makeXe(file, args, cwd, child); abort.abort(); return 0;
    }, abort.signal), /abort/i);
    const [xe, concurrent] = await Promise.all([
      prepareMiKTeXFormat('xelatex', selected, env, makeXe), prepareMiKTeXFormat('xelatex', selected, env, makeXe),
    ]);
    assert.equal(xe.file, concurrent.file);
    assert(await fs.stat(xe.file));
    assert.deepEqual(await prepareMiKTeXFormat('xelatex', selected, env, async () => { throw new Error('unexpected cold build'); }), xe);
    await fs.appendFile(font, ' changed');
    const refreshedXe = await prepareMiKTeXFormat('xelatex', selected, env, makeXe);
    assert.notEqual(refreshedXe.file, xe.file);
    await fs.appendFile(path.join(language, 'null.tex'), '% revised input');
    const revisedXe = await prepareMiKTeXFormat('xelatex', selected, env, makeXe);
    assert.notEqual(revisedXe.file, refreshedXe.file);
    await fs.appendFile(path.join(unicode, 'ScriptExtensions.txt'), ' changed');
    assert.notEqual((await prepareMiKTeXFormat('xelatex', selected, env, makeXe)).file, revisedXe.file);
    await fs.writeFile(path.join(engineConfigs, 'xelatex.ini'), '!include ../../private.ini');
    await assert.rejects(prepareMiKTeXFormat('xelatex', selected, env, makeXe), /unsupported configuration directive/);
    await fs.writeFile(path.join(bin, 'miktex-luahbtex.exe'), 'Lua fixture');
    for (const name of ['luahbtex', 'luatex', 'lualatex']) await fs.writeFile(path.join(engineConfigs, name + '.ini'), '!include texapp.ini\n');
    await fs.unlink(path.join(language, 'null.tex'));
    // An incomplete package should fail before starting the builder.
    await assert.rejects(prepareMiKTeXFormat('lualatex', selected, env, build), /knuth-lib/);
    await fs.writeFile(path.join(language, 'null.tex'), '');
    const makeLua = async (_file: string, args: string[], _cwd: string, child: NodeJS.ProcessEnv) => {
      const option = '--engine-option=--include-directory=';
      const [tables, core, english] = args.filter(arg => arg.startsWith(option)).map(arg => arg.slice(option.length));
      for (const dir of [tables, core, english]) assert(dir.startsWith(data + path.sep));
      assert.equal(await fs.readFile(path.join(core, 'fonttext.ltx'), 'utf8'), 'text fonts');
      assert.equal(await fs.readFile(path.join(tables, 'load-unicode-data.tex'), 'utf8'), 'Unicode loader');
      assert.equal(await fs.readFile(path.join(english, 'hyphen.tex'), 'utf8'), 'English patterns');
      const output = path.join(child.MIKTEX_USERDATA!, 'miktex', 'data', 'le', 'luahbtex');
      await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'lualatex.fmt'), 'Lua format');
      return 0;
    };
    const lua = await prepareMiKTeXFormat('lualatex', selected, env, makeLua);
    await fs.writeFile(path.join(base, 'fontmath.ltx'), 'math fonts');
    assert.notEqual((await prepareMiKTeXFormat('lualatex', selected, env, makeLua)).file, lua.file);
    assert(miktexFormatArgs('lualatex').includes('--engine=luahbtex'));
    assert(miktexFormatArgs('xelatex').includes('--alias=xelatex'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
