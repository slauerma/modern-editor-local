import { luaFontModules } from '../../src/main/miktex-lua-modules.ts';
import path from 'node:path';
import { captureBuildDirectory } from '../../src/main/build-input-plan.ts';
import { readBuildFile } from '../../src/main/build-records.ts';
import { flsInputs, within } from '../../src/main/compile-inputs.ts';
import { digest } from '../../src/main/files.ts';

// Read the manuscript engine's own recorder, after the normal compilation
// has checked its dependency hashes. The indexer is a separate process.
export async function recordedLuaUnicodeModules(build: string, packages: string) {
  const root = await captureBuildDirectory(packages);
  const record = await readBuildFile(await captureBuildDirectory(build), 'paper.fls', 8_000_000);
  const inputs = [...flsInputs(record.toString('utf8'), build)];
  const evidence = [];
  for (const module of luaFontModules.filter(module => module.package === 'lua-uni-algos')) {
    const filename = module.name + '.lua';
    const matches = inputs.filter(input => path.basename(input).toLowerCase() === filename);
    if (!matches.length) throw new Error('The LuaLaTeX recorder did not list ' + filename + '.');
    if (matches.some(file => !within(root.path, file)) || matches.some(file => path.relative(matches[0], file) !== ''))
      throw new Error('The LuaLaTeX recorder did not identify a unique ' + filename + ' in the selected package tree.');
    const bytes = await readBuildFile(root, path.relative(root.path, matches[0]), 8_000_000);
    evidence.push({ filename, sha256: digest(bytes) });
  }
  return { manuscriptRecorderInputsFromSelectedTree: evidence, indexerAltGetoptLoadPath: 'unverified' };
}
