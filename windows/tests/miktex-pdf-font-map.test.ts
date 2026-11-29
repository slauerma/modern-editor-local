import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prepareMiKTeXPdfFontMap } from '../src/main/miktex-pdf-font-map.ts';

test('the first pdfLaTeX pass gets the installed map, built privately and reused by concurrent and later compiles', async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(scratch, 'font map-'));
  try {
    const data = path.join(temporary, 'data'), format = path.join(data, 'format');
    await fs.mkdir(format, { recursive: true });
    const packages = path.join(temporary, 'packages'), executable = path.join(packages, 'miktex', 'bin', 'x64', 'pdflatex.exe');
    const env = { MIKTEX_USERDATA: data, MIKTEX_USERROOTS: packages, MIKTEX_USERSTARTUPFILE: path.join(temporary, 'startup.ini'),
      MIKTEX_MPM_AUTOINSTALL: 'f', MIKTEX_CORE_SHELLCOMMANDMODE: 'Forbidden' };
    const signal = new AbortController().signal;
    const bytes = '% MiKTeX generated map\r\ncmr10 CMR10 <cmr10.pfb\r\nec-lmr10 LMRoman10-Regular <lm-ec.enc <lmr10.pfb\r\n';
    const build = async (file: string, args: string[], cwd: string, child: NodeJS.ProcessEnv) => {
      assert.equal(file, path.join(path.dirname(executable), 'miktex.exe'));
      assert.deepEqual(args, ['--disable-installer', 'fontmaps', 'configure']);
      assert.equal(child.MIKTEX_USERROOTS, packages);
      assert.equal(child.MIKTEX_MPM_AUTOINSTALL, 'f');
      assert.equal(child.MIKTEX_CORE_SHELLCOMMANDMODE, 'Forbidden');
      const stage = path.dirname(cwd);
      assert.equal(path.dirname(stage), data);
      for (const name of ['MIKTEX_USERDATA', 'MIKTEX_COMMONDATA', 'MIKTEX_USERCONFIG', 'MIKTEX_COMMONCONFIG', 'MIKTEX_LOG_DIR', 'XDG_CACHE_HOME', 'TEMP', 'TMP']) {
        assert(child[name]?.startsWith(stage + path.sep), name);
      }
      assert.equal(child.APPDATA, stage);
      assert.deepEqual(await fs.readdir(cwd), []);
      const maps = path.join(child.MIKTEX_USERDATA!, 'fonts', 'map', 'pdftex');
      await fs.mkdir(maps, { recursive: true });
      await fs.writeFile(path.join(maps, 'pdftex.map'), bytes);
      return 0;
    };
    const target = path.join(format, 'fonts', 'map', 'pdftex');
    await assert.rejects(prepareMiKTeXPdfFontMap(executable, env, format, async (...args) => {
      await build(...args); return 1;
    }, signal), /could not prepare/);
    const stop = new AbortController();
    await assert.rejects(prepareMiKTeXPdfFontMap(executable, env, format, async (...args) => {
      await build(...args); stop.abort(); return 0;
    }, stop.signal), { name: 'AbortError' });
    await assert.rejects(fs.stat(target), { code: 'ENOENT' });
    const [one, other] = await Promise.all([prepareMiKTeXPdfFontMap(executable, env, format, build, signal),
      prepareMiKTeXPdfFontMap(executable, env, format, build, signal)]);
    assert.deepEqual(one, other);
    assert.equal(one.TEXFONTMAPS, target + ';');
    assert.equal(one.MIKTEX_USERDATA, data);
    assert.equal('TEXFONTMAPS' in env, false);
    assert.equal(await fs.readFile(path.join(target, 'pdftex.map'), 'utf8'), bytes);
    assert.deepEqual(await fs.readdir(target), ['pdftex.map']);
    assert.deepEqual(await fs.readdir(data), ['format']);
    assert.deepEqual(await prepareMiKTeXPdfFontMap(executable, env, format, async () => assert.fail('rebuilt on a warm cache'), signal), one);
    await fs.writeFile(path.join(target, 'pdftex.map'), '% incomplete file\n');
    await assert.rejects(prepareMiKTeXPdfFontMap(executable, env, format, async () => 0, signal), /without active font entries/);
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
});
