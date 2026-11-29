import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs/promises';
import { runMiKTeXPasses } from '../src/main/miktex-compile.ts';
import { prepareLuaFormatWitness } from '../src/main/miktex-lua-format-witness.ts';

function fixture() {
  const directory = path.resolve('.test-runs', 'synthetic-direct');
  const files = new Map<string, string>([['main.fls', 'OUTPUT main.aux\n'], ['main.aux', '\\relax\n']]);
  const stages: string[] = [], commands: string[][] = [];
  return { files, stages, commands, args: { engine: 'pdflatex' as const, source: 'main.tex', directory, copied: new Set(['refs.bib']),
    run: async (tool: string, args: string[]): Promise<number | null> => { stages.push(tool); commands.push(args); return 0; },
    read: async (name: string) => Buffer.from(files.get(name)!),
    findStyle: async (name: string) => path.resolve(directory, '../toolchain', name) } };
}
test('native builds keep engine and BibTeX input records across passes, with a single ordinary bibliography', async () => {
  const f = fixture(), external = path.resolve(f.args.directory, '../toolchain/first-pass.sty');
  let enginePass = 0;
  f.args.run = async (tool, args) => {
    f.stages.push(tool); f.commands.push(args);
    if (tool !== 'bibtex') {
      enginePass++;
      f.files.set('main.fls', (enginePass === 1 ? 'INPUT ' + external + '\n' : '') + 'OUTPUT main.aux\n');
      f.files.set('main.aux', '\\citation{study}\n\\bibdata{refs}\n\\bibstyle{plain}\n' + (enginePass > 1 ? '\\bibcite{study}{1}\n' : ''));
    }
    return 0;
  };
  const build = await runMiKTeXPasses(f.args);
  assert.equal(build.code, 0); assert.deepEqual(f.stages, ['pdflatex','bibtex','pdflatex','pdflatex']);
  assert(build.extraInputs.includes(external)); assert(build.extraInputs.some(file => file.endsWith('plain.bst')));
  for (const args of f.commands) assert(args.includes('--disable-installer'));
  for (const args of f.commands.filter(args => !args.at(-1)?.endsWith('.aux'))) assert(args.includes('--disable-write18'));
});
test('uncopied databases and auxiliary processors fail explicitly before invoking another tool', async () => {
  const f = fixture();
  f.files.set('main.aux', '\\bibstyle{plain}\n\\bibdata{../outside}\n');
  assert.match((await runMiKTeXPasses(f.args)).reason!, /outside the prepared/);
  f.files.set('main.fls', 'OUTPUT main.bcf'); f.files.set('main.bcf', '<bcf/>');
  assert.match((await runMiKTeXPasses(f.args)).reason!, /Biber/);
  assert.deepEqual(f.stages, ['pdflatex','pdflatex']);
});
test('a cancelled native stage cannot trigger another pass, and unstable references stop at the limit', async () => {
  const f = fixture(); let calls = 0;
  f.args.run = async () => { calls++; return null; };
  assert.equal((await runMiKTeXPasses(f.args)).code, null); assert.equal(calls, 1);
  calls = 0; f.args.run = async () => { f.files.set('main.aux', String(++calls)); return 0; };
  const unstable = await runMiKTeXPasses(f.args);
  assert.equal(unstable.code, 1); assert.match(unstable.reason!, /did not settle/); assert.equal(calls, 5);
});
test('copied resource and included auxiliary names use ordinary Windows case-insensitive matching', async () => {
  const f = fixture();
  f.args.copied = new Set(['References.BIB', 'Standard.BST']);
  f.files.set('main.fls', 'OUTPUT MAIN.AUX\nOUTPUT Part.AUX\n');
  f.files.set('MAIN.AUX', '\\citation{item}\n\\bibstyle{standard.BsT}\n\\bibdata{references.BiB}\n\\@input{part.aux}');
  f.files.set('Part.AUX', '\\relax');
  f.args.findStyle = async () => { throw new Error('A copied style should be found in the build snapshot.'); };
  const build = await runMiKTeXPasses(f.args);
  assert.equal(build.code, 0, build.reason); assert.deepEqual(f.stages, ['pdflatex', 'bibtex', 'pdflatex', 'pdflatex']);
});
test('LuaLaTeX rejects format directives, and an unreadable recorder yields a failed build diagnostic', async () => {
  const f = fixture();
  for (const prefix of ['', '\uFEFF']) {
    f.files.set('main.tex', prefix + '%&another-format\n');
    assert.match((await runMiKTeXPasses({ ...f.args, engine: 'lualatex' })).reason!, /%& directive/);
  }
  assert.deepEqual(f.stages, []);
  f.args.read = async () => { throw new Error('Missing fixture recorder'); };
  const build = await runMiKTeXPasses(f.args);
  assert.equal(build.code, 1); assert.match(build.reason!, /Missing fixture recorder/);
});
test('LuaLaTeX pins its registered format option while disabling sockets, shell commands and automatic installation', async () => {
  const f = fixture();
  f.files.set('main.tex', '\\documentclass{article}\n');
  const build = await runMiKTeXPasses({ ...f.args, engine: 'lualatex' });
  assert.equal(build.code, 0, build.reason);
  assert.deepEqual(f.stages, ['lualatex', 'lualatex']);
  for (const command of f.commands) {
    for (const flag of ['--fmt=lualatex', '--nosocket', '--disable-write18', '--disable-installer', '--miktex-disable-maintenance'])
      assert(command.includes(flag), flag);
    assert(!command.some(arg => arg.startsWith('--undump')));
  }
});
test('native passes verify the recorded private format and Lua receives its path as one argument', async () => {
  for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as const) {
    const f = fixture(), format = path.resolve(f.args.directory, '../Local Test', engine + '.fmt');
    f.files.set('main.fls', 'INPUT ' + format + '\nOUTPUT main.aux');
    f.files.set('main.tex', 'ordinary source');
    const build = await runMiKTeXPasses({ ...f.args, engine, format });
    assert.equal(build.code, 0, build.reason);
    const option = engine === 'lualatex' ? '--fmt=' + format.replaceAll('\\', '/') : '--dont-parse-first-line';
    assert(f.commands.length >= 2 && f.commands.every(args => args.includes(option)));
    assert(f.commands.every(args => !args.some(arg => arg.startsWith('--undump'))));
    f.files.set('main.fls', 'INPUT other.fmt\nOUTPUT main.aux');
    assert.match((await runMiKTeXPasses({ ...f.args, engine, format })).reason!, /prepared private format/);
  }
});

test('Lua passes with no format in the recorder require separate matching engine evidence on each pass', async () => {
  const f = fixture(), format = path.resolve(f.args.directory, '../Local Test/lualatex.fmt');
  f.files.set('main.tex', 'ordinary source');
  let calls = 0;
  const args = { ...f.args, engine: 'lualatex' as const, format,
    run: async () => { calls++; return { code: 0 as const, openedLuaFormat: format }; } };
  assert.equal((await runMiKTeXPasses(args)).code, 0);
  assert.equal(calls, 2);
  calls = 0;
  assert.match((await runMiKTeXPasses({ ...args, run: async () => ++calls === 1 ? { code: 0, openedLuaFormat: format } : 0 })).reason!, /prepared private format/);
  f.files.set('main.fls', 'INPUT other.fmt\nOUTPUT main.aux');
  assert.match((await runMiKTeXPasses(args)).reason!, /prepared private format/);
  f.files.set('main.fls', 'INPUT ' + format + '\nOUTPUT main.aux');
  assert.match((await runMiKTeXPasses({ ...args, run: async () => ({ code: 0, openedLuaFormat: 'different.fmt' }) })).reason!, /prepared private format/);
});

test('native Lua evidence uses a fresh separate log on each pass and verifies the selected dump remains identical', async () => {
  const scratch = path.resolve('.test-runs');
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'format witness '));
  try {
    const data = path.join(root, 'data'), format = path.join(root, 'lualatex.fmt');
    await fs.mkdir(data);
    await fs.writeFile(format, 'test dump');
    const witness = await prepareLuaFormatWitness(format, { MIKTEX_USERDATA: data });
    const native = '2026-11-28 19:51:01,149+0100 WARN  lualatex.core - still open: "' + format + '"\r\n';
    const passDirs = new Set<string>();
    const run = (content: string) => witness.run(async env => {
      passDirs.add(env.MIKTEX_USERDATA!);
      assert.equal(env.MIKTEX_USERDATA, env.MIKTEX_COMMONDATA);
      assert.equal(path.dirname(env.MIKTEX_LOG_DIR!), path.dirname(env.MIKTEX_USERDATA!));
      assert.notEqual(env.MIKTEX_LOG_DIR, env.MIKTEX_USERDATA);
      await fs.writeFile(path.join(env.MIKTEX_LOG_DIR!, 'lualatex.log'), content, { flag: 'wx' });
      return 0;
    });
    assert.deepEqual(await run(native), { code: 0, openedLuaFormat: format });
    for (const bad of [native + native, native.replace(format, path.join(data, 'lualatex.fmt')),
      'WARN  lualatex.core - arguments: --fmt=' + format, 'INFO paper - ' + native, '']) {
      await assert.rejects(run(bad), /did not confirm/);
    }
    await assert.rejects(witness.run(async env => {
      const dir = path.join(env.MIKTEX_USERDATA!, 'miktex', 'log');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'lualatex.log'), native);
      return 0;
    }), /did not confirm/);
    assert.equal(passDirs.size, 6);
    assert.equal(await witness.run(async () => null), null);
    await assert.rejects(witness.run(async env => {
      await fs.writeFile(path.join(env.MIKTEX_LOG_DIR!, 'lualatex.log'), native);
      await fs.rename(format, format + '.old');
      await fs.writeFile(format, 'test dump');
      return 0;
    }), /changed during compilation/);
    assert.deepEqual((await fs.readdir(root)).sort(), ['data', 'lualatex.fmt', 'lualatex.fmt.old']);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
