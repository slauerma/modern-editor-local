import fs from 'node:fs/promises';
import path from 'node:path';
import { assertBuildDirectory, captureBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { digest, privateDirectory } from './files.ts';

const corePackages = ['tex/latex/base', 'tex/latex/fontspec', 'tex/latex/l3packages/xparse', 'tex/latex/l3kernel', 'tex/latex/l3backend'];
const runtimeFile = /^[a-z0-9][a-z0-9_.+-]*\.(?:cfg|clo|cls|def|dfu|fd|ldf|ltx|lua|pgf|sty|tex|tikz)$/i;
const pathKey = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;

// The LaTeX kernel running on Lua asks lfs.attributes for each resolved
// TeX input's size. MiKTeX permits that operation on regular build-local
// copies. Keep the TDS layout and the normal current-directory precedence.
export async function stageLuaTexTree(origin: BuildDirectoryIdentity, stage: BuildDirectoryIdentity,
  resolvedInputs: readonly string[], signal: AbortSignal) {
  const directories = new Map(corePackages.map(directory => [directory, directory]));
  const planned = new Set<string>();
  for (const file of resolvedInputs) {
    const relative = path.relative(origin.path, file).split(path.sep).join('/');
    const directory = path.posix.dirname(relative);
    // Lua's own runtime modules stay in the selected installation. This
    // mirror is for TeX class/style inputs and their package-local companions.
    if (/^tex\/(?:latex|generic)(?:\/[a-z0-9][a-z0-9_.+-]*)+$/i.test(directory) &&
        runtimeFile.test(path.posix.basename(relative))) {
      directories.set(pathKey(directory), directory);
      planned.add(pathKey(relative));
    }
  }
  if (directories.size > 64) throw new Error('The LuaLaTeX manuscript needs more than 64 TeX package directories.');
  if (stage.path.includes(';')) throw new Error('The private MiKTeX build path contains a package-root separator.');
  await assertBuildDirectory(stage.path, stage);
  const tree = await privateDirectory(stage.path, 't');
  const inputs: { path: string; copy: string; hash: string }[] = [];
  let entries = 0, total = 0;
  for (const directory of directories.values()) {
    signal.throwIfAborted();
    await assertBuildDirectory(origin.path, origin);
    let source: BuildDirectoryIdentity;
    try { source = await captureBuildDirectory(path.join(origin.path, directory)); }
    catch (error) {
      // An unused optional package need not be installed for a Lua manuscript.
      if (directory !== 'tex/latex/base' && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    let target = tree;
    for (const segment of directory.split('/')) target = await privateDirectory(target, segment);
    const destination = await captureBuildDirectory(target);
    for await (const entry of await fs.opendir(source.path)) {
      signal.throwIfAborted();
      if (++entries > 8192) throw new Error('The selected LuaLaTeX package directories exceed the inventory limit.');
      if (!runtimeFile.test(entry.name)) continue;
      const relative = path.join(directory, entry.name);
      const bytes = await readBuildFile(origin, relative, 4_000_000);
      total += bytes.length;
      if (inputs.length >= 1024 || total > 32_000_000)
        throw new Error('The LuaLaTeX manuscript package files exceed the private build limit.');
      await assertBuildDirectory(destination.path, destination);
      await fs.writeFile(path.join(target, entry.name), bytes, { flag: 'wx', mode: 0o600 });
      inputs.push({ path: path.join(origin.path, relative), copy: path.join('t', relative), hash: digest(bytes) });
      planned.delete(pathKey(directory + '/' + entry.name));
    }
  }
  if (planned.size) throw new Error('A selected MiKTeX package file disappeared after input planning. Compile again.');
  return { tree, inputs };
}
