import fs from 'node:fs/promises';
import path from 'node:path';
import { captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { sameFileVersion } from './file-identity.ts';
import { digest, privateDirectory } from './files.ts';

// Both Unicode formats load the LaTeX base, Unicode loaders and hyphenation
// patterns during initialization. Only the private format builder sees these copies.
async function packageFilenames(directory: string) {
  const names: string[] = [];
  let scanned = 0;
  for await (const file of await fs.opendir(directory)) {
    if (++scanned > 512) throw new Error('The installed LaTeX package directory exceeds the supported size.');
    if (/^[a-z0-9][a-z0-9_.-]*\.(cfg|clo|cls|def|dfu|fd|ltx|lua|sty|tex)$/i.test(file.name)) names.push(file.name);
  }
  return names.sort();
}

export async function xeStartupDirectory(packages: string, lookup: () => Promise<string>) {
  const root = await captureBuildDirectory(packages);
  const candidates: { directory: string; bytes: Buffer }[] = [];
  for (const directory of ['tex/latex/tex-ini-files', 'tex/latex/latexconfig']) {
    let bytes: Buffer;
    try { bytes = await readBuildFile(root, path.join(directory, 'xelatex.ini'), 512_000); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    candidates.push({ directory: path.join(packages, directory), bytes });
  }
  const selected = candidates[0];
  if (!selected) throw new Error('The selected MiKTeX installation lacks the XeLaTeX startup file xelatex.ini.');
  if (candidates.length === 2 && !selected.bytes.equals(candidates[1]!.bytes)) {
    const found = await lookup();
    const match = candidates.find(candidate => path.isAbsolute(found) && !path.relative(path.join(candidate.directory, 'xelatex.ini'), found));
    if (!match) throw new Error('MiKTeX did not select a verified distribution xelatex.ini startup file.');
    return captureBuildDirectory(match.directory);
  }
  return captureBuildDirectory(selected.directory);
}

export async function unicodeFormatInputs(packages: string, xeLookup?: () => Promise<string>) {
  const xe = Boolean(xeLookup);
  const core = await captureBuildDirectory(path.join(packages, 'tex', 'latex', 'base'));
  const unicode = await captureBuildDirectory(path.join(packages, 'tex', 'generic', 'unicode-data'));
  const language = await captureBuildDirectory(path.join(packages, 'tex', 'generic', 'knuth-lib'));
  const names = await packageFilenames(core.path);
  if (!names.includes('latex.ltx') || !names.includes('fonttext.ltx')) throw new Error('The selected MiKTeX tree lacks its complete LaTeX base package.');
  const groups = [
    { source: core, target: 'base', names },
    { source: unicode, target: 'unicode', names: ['load-unicode-data.tex', 'load-unicode-math-classes.tex', 'load-unicode-xetex-classes.tex'] },
    { source: language, target: 'language', names: ['hyphen.tex', 'null.tex'] },
  ];
  if (xeLookup) {
    const l3 = await captureBuildDirectory(path.join(packages, 'tex', 'latex', 'l3kernel'));
    const l3Names = await packageFilenames(l3.path);
    if (!['expl3.ltx', 'expl3-code.tex'].every(name => l3Names.includes(name)))
      throw new Error('The selected MiKTeX installation lacks its complete l3kernel package.');
    groups.push({ source: l3, target: 'l3kernel', names: l3Names },
      { source: await xeStartupDirectory(packages, xeLookup), target: 'startup', names: ['xelatex.ini'] });
  }
  const files = await Promise.all(groups.flatMap(group => group.names.map(async name => {
    const source = path.join(group.source.path, name);
    const stat = await fs.lstat(source, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 4_000_000n) throw new Error('Invalid installed LaTeX format source ' + name);
    return { group, name, source, stat };
  })));
  if (files.reduce((sum, file) => sum + file.stat.size, 0n) > 16_000_000n) throw new Error('The installed LaTeX format sources exceed the supported size.');
  // A warm compile records only file IDs, timestamps and sizes. A cold
  // compile reads through the checked file handles and verifies that version.
  const fingerprint = digest(JSON.stringify(files.map(({ source, stat }) =>
    [source, stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].map(String))));
  return { fingerprint, async stageInto(stage: string) {
    const staged = new Map<string, string>();
    if (!xe) for (const group of groups) await privateDirectory(stage, group.target);
    for (const { group, name, source, stat } of files) {
      const bytes = await readBuildFile(group.source, name, 4_000_000);
      if (!sameFileVersion(stat, await fs.lstat(source, { bigint: true }))) throw new Error('A LaTeX format source changed during preparation. Compile again.');
      const destination = xe ? path.join(stage, name) : path.join(stage, group.target, name);
      if (xe && staged.has(name.toLowerCase())) throw new Error('Conflicting filenames in XeLaTeX startup packages: ' + name);
      await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
      if (xe) staged.set(name.toLowerCase(), digest(bytes));
    }
    return { directories: [path.join(stage, 'base'), path.join(stage, 'language')], staged };
  } };
}
