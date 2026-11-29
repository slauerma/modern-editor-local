import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { readBuildFile } from './build-records.ts';
import type { BuildDirectoryIdentity } from './build-input-plan.ts';
import { texLookup } from './tex-toolchain.ts';

// The indexer loads alt_getopt and the database uses lua-uni-case. The
// manuscript loads lua-uni-normalize for font features. Both Unicode
// modules use lua-uni-parse. LPeg is built into LuaTeX.
export const luaFontModules = [
  { name: 'alt_getopt', package: 'lua-alt-getopt' },
  { name: 'lua-uni-case', package: 'lua-uni-algos' },
  { name: 'lua-uni-parse', package: 'lua-uni-algos' },
  { name: 'lua-uni-normalize', package: 'lua-uni-algos' },
  { name: 'lualibs', package: 'lualibs' },
];
export const missingLuaFiles = 'Missing Lua font package files in the selected MiKTeX tree: ';

export function unresolvedLuaFontModule(message: string) {
  for (const match of message.matchAll(/\bmodule\s+['"]([a-zA-Z0-9_-]{1,64})['"]\s+not\s+found/gi)) {
    const module = luaFontModules.find(item => item.name === match[1]);
    if (module) return module;
  }
}

// A module can be requested by more than one phase. Name the process that
// actually emitted the loader error and keep failures from later passes separate.
export async function runLuaFontStage(stage: 'font indexer' | 'manuscript engine',
  run: (onOutput: (chunk: string) => void) => Promise<number | null>) {
  let tail = '', unresolved: ReturnType<typeof unresolvedLuaFontModule>;
  const code = await run(chunk => {
    const text = tail + chunk;
    unresolved ??= unresolvedLuaFontModule(text);
    tail = text.slice(-128);
  });
  if (code !== null && code !== 0 && unresolved)
    throw new Error("The MiKTeX " + stage + " reported module '" + unresolved.name + "' not found. The editor located " +
      unresolved.name + '.lua in the selected tree. Check how MiKTeX resolves files from ' + unresolved.package + '.');
  return code;
}

const execute = promisify(execFile);
export async function findLuaFontModule(executable: string, file: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const lookup = texLookup(executable, file, 'win32');
  try {
    const result = await execute(lookup.file, lookup.args, { cwd, env, signal, timeout: 5000, windowsHide: true, maxBuffer: 16000 });
    return result.stdout.trim();
  } catch (error) {
    signal.throwIfAborted();
    const failed = error as { code?: number; stderr?: string; stdout?: string };
    const detail = [failed.stdout, failed.stderr].filter(Boolean).join('\n').trim();
    if (failed.code === 1 && (!detail || /^(?:no file found|(?:requested file|file .{1,100}) (?:was not|could not be|not) found)[.!]?$/i.test(detail))) return '';
    throw new Error('MiKTeX could not check the location of ' + file + '.', { cause: error });
  }
}

export async function checkLuaFontModules(root: BuildDirectoryIdentity, signal: AbortSignal, lookup: (file: string) => Promise<string>) {
  const missing: string[] = [];
  for (const module of luaFontModules) {
    signal.throwIfAborted();
    const file = module.name + '.lua';
    try {
      await readBuildFile(root, path.join('tex', 'luatex', module.package, file), 8_000_000);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Some distributions put the same module under scripts/. Keep an
      // alternative layout usable when the selected installation resolves it.
      const found = await lookup(file);
      if (!found) {
        missing.push(module.package + ' (' + file + ')');
        continue;
      }
      if (!path.isAbsolute(found) || path.basename(found) !== file)
        throw new Error('MiKTeX returned an unexpected location for ' + file + '.');
      await readBuildFile(root, path.relative(root.path, found), 8_000_000);
    }
  }
  if (missing.length) throw new Error(missingLuaFiles + missing.join(', ') + '. Check these packages in the selected installation.');
}
