import fs from 'node:fs/promises';
import path from 'node:path';
import { assertBuildDirectory, captureBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { digest } from './files.ts';
import { texUtility } from './tex-toolchain.ts';
import { readMiKTeXFormatUnicode } from './miktex-unicode.ts';
import { checkLuaFontModules, findLuaFontModule, runLuaFontStage } from './miktex-lua-modules.ts';
import { stageLuaTexTree } from './miktex-lua-tex-tree.ts';

type Run = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, onOutput: (chunk: string) => void) => Promise<number | null>;
type FontInput = { path: string; hash: string; copy: string };

// luaotfload opens its Unicode tables and fonts by absolute name. MiKTeX
// applies its file rules to those opens, and an --include-directory permits
// writes as well as reads. Give it only private copies for this one build.
export async function prepareMiKTeXLuaFonts(executable: string, env: NodeJS.ProcessEnv, build: BuildDirectoryIdentity, signal: AbortSignal, run: Run,
  options: { find?: typeof findLuaFontModule; resolvedInputs?: readonly string[] } = {}) {
  const packages = env.MIKTEX_USERROOTS;
  if (!packages) throw new Error('The selected MiKTeX package root is unavailable for LuaLaTeX.');
  const origin = await captureBuildDirectory(packages);
  await assertBuildDirectory(build.path, build);
  const stage = await fs.mkdtemp(path.join(build.path, 'me-lua-'));
  const owner = await captureBuildDirectory(stage);
  const close = async () => {
    await assertBuildDirectory(build.path, build);
    await assertBuildDirectory(stage, owner);
    await fs.rm(stage, { recursive: true });
  };
  try {
    const find = options.find ?? findLuaFontModule;
    await checkLuaFontModules(origin, signal, file => find(executable, file, stage, env, signal));
    const fonts = path.join(stage, 'fonts'), cache = path.join(stage, 'cache');
    await fs.mkdir(fonts); await fs.mkdir(cache);
    const unicode = await readMiKTeXFormatUnicode(packages);
    await unicode.stageInto(stage);
    const inputs: FontInput[] = [...unicode.inputs];
    let total = unicode.total;
    const copy = async (relative: string, target: string) => {
      signal.throwIfAborted();
      const bytes = await readBuildFile(origin, relative, 8_000_000);
      total += bytes.length;
      if (inputs.length >= 256 || total > 32_000_000) throw new Error('The installed Lua font resources exceed the supported size.');
      await fs.writeFile(path.join(stage, target), bytes, { flag: 'wx', mode: 0o600 });
      inputs.push({ path: path.join(packages, relative), copy: target, hash: digest(bytes) });
    };
    const copyGroup = async (relative: string, pattern: RegExp, target: string, required: string) => {
      const folder = path.join(packages, relative);
      await captureBuildDirectory(folder);
      let found = false, count = 0;
      for await (const entry of await fs.opendir(folder)) {
        if (++count > 256) throw new Error('The installed Lua font resource directory exceeds the file limit.');
        if (!pattern.test(entry.name)) continue;
        await copy(path.join(relative, entry.name), path.join(target, entry.name));
        if (entry.name === required) found = true;
      }
      if (!found) throw new Error('Missing installed Lua font resource ' + required + '. Check the Latin Modern package.');
    };
    await copyGroup('fonts/opentype/public/lm', /^lm[a-z0-9-]+\.otf$/i, 'fonts', 'lmroman10-regular.otf');
    await copy('tex/luatex/luaotfload/luaotfload-blacklist.cnf', 'luaotfload-blacklist.cnf');
    await copy('scripts/luaotfload/luaotfload-tool.lua', 'luaotfload-tool.lua');
    await fs.writeFile(path.join(stage, 'luaotfload.conf'), '[db]\nlocation-precedence=texmf\nupdate-live=false\n', { flag: 'wx', mode: 0o600 });

    // The distribution's own indexer runs once before manuscript input, in a
    // fresh directory containing only the selected installation's resources.
    // Its font index contains absolute paths and stays in this same build.
    const selection = { OPENTYPEFONTS: fonts, TTFONTS: fonts, T1FONTS: fonts, AFMFONTS: fonts, OSFONTDIR: fonts };
    const seedEnv = { ...env, ...selection, TEXINPUTS: '.', TEXMFCACHE: 'cache' };
    const engine = texUtility(executable, 'lualatex', 'win32');
    const code = await runLuaFontStage('font indexer', onOutput => run(engine, ['--disable-installer',
      '--miktex-disable-maintenance', '--disable-write18', '--nosocket', '--luaonly', './luaotfload-tool.lua', '--update'],
      stage, seedEnv, onOutput));
    signal.throwIfAborted();
    if (code !== 0) throw new Error('MiKTeX could not build the private Latin Modern font index. See the build log.');
    const overlay = await stageLuaTexTree(origin, owner, options.resolvedInputs ?? [], signal);
    inputs.push(...overlay.inputs);
    return {
      env: { ...env, ...selection, MIKTEX_USERROOTS: overlay.tree + ';' + packages,
        TEXMFCACHE: path.relative(build.path, cache).split(path.sep).join('/') },
      includes: ['--include-directory=' + stage, '--include-directory=' + fonts],
      async verifiedInputs() {
        for (const input of inputs) {
          const relative = path.relative(packages, input.path);
          if (digest(await readBuildFile(origin, relative, 8_000_000)) !== input.hash ||
            digest(await readBuildFile(owner, input.copy, 8_000_000)) !== input.hash)
            throw new Error('A LuaLaTeX package file, font or Unicode resource changed during compilation. Compile again.');
        }
        return inputs.map(({ path, hash }) => ({ path, hash }));
      }, close,
    };
  } catch (error) {
    await close();
    signal.throwIfAborted();
    const message = (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'Check the installed luaotfload, unicode-data and Latin Modern packages. ' : '';
    throw new Error('LuaLaTeX font preparation failed. ' + message + (error instanceof Error ? error.message : String(error)), { cause: error });
  }
}
