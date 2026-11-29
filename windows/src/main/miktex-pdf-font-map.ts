import fs from 'node:fs/promises';
import path from 'node:path';
import { captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { privateDirectory } from './files.ts';

type Run = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<number | null>;
const mapName = 'pdftex.map';
const mapLimit = 16 * 1024 * 1024;

// pdfTeX reads the default map when it first ships a page. Starting that pass
// with an empty profile can make MiKTeX build bitmaps for every outline font.
// Build the distribution's complete map before handing the manuscript to it.
export async function prepareMiKTeXPdfFontMap(executable: string, env: NodeJS.ProcessEnv, formatRoot: string,
  run: Run, signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
  signal.throwIfAborted();
  const data = env.MIKTEX_USERDATA;
  if (!data || !env.MIKTEX_USERROOTS || !env.MIKTEX_USERSTARTUPFILE) throw new Error('Missing private MiKTeX configuration.');
  const maps = await privateDirectory(await privateDirectory(formatRoot, 'fonts'), 'map');
  const directory = path.join(maps, 'pdftex');
  const readMap = async (base: string, file: string) => {
    const bytes = await readBuildFile(await captureBuildDirectory(base), file, mapLimit);
    if (!/^[ \t]*[^%#;*\s]+[ \t]+[^\s%#;*]+/m.test(bytes.toString('latin1')))
      throw new Error('MiKTeX produced a font map without active font entries.');
    return bytes;
  };
  try { await readMap(directory, mapName); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // Keep helper paths short for older Win32 MiKTeX. All utility output,
    // including fontconfig's cache and filename databases, is disposable.
    const stage = await fs.mkdtemp(path.join(data, 'fm-'));
    try {
      const scratch = await privateDirectory(stage, 'd'), config = await privateDirectory(stage, 'c');
      const cwd = await privateDirectory(stage, 'w'), logs = await privateDirectory(stage, 'l');
      const child = { ...env, MIKTEX_USERDATA: scratch, MIKTEX_COMMONDATA: scratch,
        MIKTEX_USERCONFIG: config, MIKTEX_COMMONCONFIG: config, MIKTEX_LOG_DIR: logs,
        HOME: stage, USERPROFILE: stage, APPDATA: stage, LOCALAPPDATA: stage,
        XDG_CACHE_HOME: await privateDirectory(stage, 'cache'), TMP: cwd, TEMP: cwd, TMPDIR: cwd };
      signal.throwIfAborted();
      const result = await run(path.join(path.dirname(executable), 'miktex.exe'), ['--disable-installer', 'fontmaps', 'configure'], cwd, child);
      signal.throwIfAborted();
      if (result !== 0) throw new Error('MiKTeX could not prepare the private pdfTeX font map. See the build log.');
      const bytes = await readMap(scratch, path.join('fonts', 'map', 'pdftex', mapName));
      const publish = await privateDirectory(stage, 'ready');
      await fs.writeFile(path.join(publish, mapName), bytes, { flag: 'wx' });
      signal.throwIfAborted();
      try { await fs.rename(publish, directory); }
      catch (error) {
        // A different paper may have won the publish race. Only accept an
        // already complete cache entry; leave unrelated filesystem errors intact.
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await readMap(directory, mapName);
      }
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
  }
  // Prefix this one prepared map while retaining normal lookup for maps
  // explicitly requested by a class or font package.
  return { ...env, TEXFONTMAPS: directory + ';' };
}
