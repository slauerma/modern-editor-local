import fs from 'node:fs/promises';
import path from 'node:path';
import { captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { flsInputs, within } from './compile-inputs.ts';
import { digest } from './files.ts';

const required = ['xelatex.ini', 'latex.ltx', 'expl3.ltx', 'expl3-code.tex'];
const maxFiles = 2048;

export const xeFormatArgs = ['--initialize', '--alias=xelatex', '--job-name=xelatex',
  '--halt-on-error', '--interaction=nonstopmode', '--enable-etex', '--disable-write18',
  '--miktex-disable-installer', '--miktex-disable-maintenance', '--miktex-disable-diagnose',
  '--recorder', './xelatex.ini'];

// The LaTeX language and font inputs vary by installation. The previous
// successful recorder supplies their names and their current file identities
// select the cache directory. A package update cannot reuse an older dump.
export async function xeDependencyKey(packages: string, names: unknown) {
  if (!Array.isArray(names) || names.length > maxFiles) throw new Error('Invalid XeLaTeX format dependency record.');
  const stamps = [];
  for (const name of names) {
    if (typeof name !== 'string' || !name || name.length > 4096 || path.isAbsolute(name))
      throw new Error('Invalid XeLaTeX format dependency name.');
    const file = path.resolve(packages, name);
    if (!within(packages, file) || path.relative(file, await fs.realpath(file)))
      throw new Error('Unexpected file in the selected XeLaTeX format dependencies.');
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Invalid XeLaTeX format dependency.');
    stamps.push([name, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String));
  }
  return digest(JSON.stringify(stamps)).slice(0, 24);
}

export async function verifyXeFormatInputs(cwd: string, staged: Map<string, string>, packages: string,
  settingFiles: readonly string[], signal?: AbortSignal) {
  const work = await captureBuildDirectory(cwd);
  const bytes = await readBuildFile(work, 'xelatex.fls', 4_000_000);
  const inputs = flsInputs(bytes.toString('utf8'), cwd);
  if (!inputs.size || inputs.size > maxFiles) throw new Error('XeLaTeX did not record a usable format input list.');
  const seen = new Set<string>(), dependencies = new Set<string>();
  for (const file of inputs) {
    signal?.throwIfAborted();
    const name = path.basename(file).toLowerCase();
    if (within(cwd, file)) {
      const local = path.relative(cwd, file).toLowerCase();
      // The stock LaTeX kernel writes this one scratch file and rereads it.
      if (local === 'texsys.aux') continue;
      const expected = staged.get(local);
      if (!expected || digest(await readBuildFile(work, path.relative(cwd, file), 8_000_000)) !== expected)
        throw new Error('XeLaTeX read an unexpected or changed private format input: ' + name);
      seen.add(local);
      continue;
    }
    if (settingFiles.some(allowed => !path.relative(allowed, file))) continue;
    if (staged.has(name) || path.extname(name) === '.fmt' || !within(packages, file))
      throw new Error('XeLaTeX read a format input outside its selected startup files: ' + name);
    dependencies.add(path.relative(packages, file));
  }
  if (!required.every(name => seen.has(name))) throw new Error('XeLaTeX did not record its private startup file, LaTeX core and expl3 sources.');
  return [...dependencies].sort();
}
