import path from 'node:path';
import type { Engine } from '../shared/contracts.ts';
import { digest } from './files.ts';
import { flsInputs, within } from './compile-inputs.ts';
import type { LuaFormatOpen } from './miktex-lua-format-witness.ts';

type DirectCompile = {
  engine: Engine; format?: string; source: string; directory: string; copied: ReadonlySet<string>;
  run: (tool: Engine | 'bibtex', args: string[]) => Promise<number | null | LuaFormatOpen>;
  read: (relative: string, limit: number) => Promise<Buffer>;
  findStyle: (name: string) => Promise<string | null>;
};
const maxPasses = 5, maxRecord = 8_000_000;

// Only reread auxiliary files produced inside this private build. The recorder
// also lists unrelated outputs such as fonts, the PDF and SyncTeX.
function auxiliaryOutputs(record: string, directory: string) {
  const names = new Set<string>();
  let cwd = directory;
  for (const line of record.split(/\r?\n/)) {
    const value = line.slice(line.indexOf(' ') + 1).replace(/^"(.*)"$/, '$1');
    if (line.startsWith('PWD ')) cwd = path.resolve(directory, value);
    if (!line.startsWith('OUTPUT ') || !/\.(?:aux|toc|out|lof|lot|nav|snm|bcf|idx|glo|acn)$/i.test(value)) continue;
    const output = path.resolve(cwd, value);
    if (within(directory, output)) names.add(path.relative(directory, output));
  }
  return [...names].sort();
}

// Membership follows Windows' ordinary case-insensitive filename semantics.
function windowsName(name: string) { return path.win32.normalize(name).toLowerCase(); }

function localResource(name: string, extension: string) {
  if (!name || /[\\:{}\x00-\x1f]/.test(name) || path.isAbsolute(name) || name.split('/').includes('..')) return null;
  return path.normalize(name.toLowerCase().endsWith(extension) ? name : name + extension);
}

async function readPass(options: DirectCompile, stem: string, inputs: Set<string>, luaOpen?: LuaFormatOpen) {
  const { directory, read } = options, rootAux = stem + '.aux';
  const record = (await read(stem + '.fls', maxRecord)).toString('utf8');
  const recorded = flsInputs(record, directory);
  if (options.format) {
    const formats = [...recorded].filter(file => /\.fmt$/i.test(file));
    const expected = windowsName(options.format);
    const nativeMatch = options.engine === 'lualatex' && luaOpen !== undefined && windowsName(luaOpen.openedLuaFormat) === expected;
    const recorderMatch = formats.length === 1 && windowsName(formats[0]!) === expected;
    // LuaHBTeX 1.22 omits its dump in .fls. Its independent native file-open
    // record may fill that omission; conflicting evidence must still fail.
    if ((luaOpen && !nativeMatch) || (!recorderMatch && (formats.length > 0 || !nativeMatch)))
      throw new Error('The engine did not record the prepared private format for this pass.');
  }
  for (const file of recorded) if (!within(directory, file)) inputs.add(file);
  if (inputs.size > 5000) throw new Error('MiKTeX recorded too many inputs to validate this build.');
  if (!record.trim()) throw new Error('The compiler produced an empty file record.');
  const outputs = auxiliaryOutputs(record, directory);
  if (outputs.length > 128) throw new Error('MiKTeX produced too many auxiliary files to check cross-references.');
  const outputNames = new Set(outputs.map(windowsName));
  const state: string[] = [], bibCommands: string[] = [], data: string[] = [], styles: string[] = [];
  let total = 0;
  for (const name of outputs) {
    const bytes = await read(name, maxRecord);
    total += bytes.length;
    if (total > 16_000_000) throw new Error('The MiKTeX cross-reference files exceed the build size limit.');
    if (/\.(bcf|idx|glo|acn)$/i.test(name)) {
      if (bytes.length) throw new Error('This manuscript requires Biber, an index or a glossary processor. The Windows MiKTeX compiler supports native LaTeX and ordinary BibTeX.');
      continue;
    }
    state.push(name, digest(bytes));
    if (!/\.aux$/i.test(name)) continue;
    for (const line of bytes.toString('utf8').split(/\r?\n/)) {
      const command = line.match(/^\\(citation|bibdata|bibstyle|@input)\{([^{}]*)\}/);
      if (!command) continue;
      const [, kind, value] = command;
      if (kind === '@input') {
        const child = localResource(value.trim(), '.aux');
        if (!child || !outputNames.has(windowsName(child))) throw new Error('An included auxiliary file lies outside the recorded build. Check the manuscript includes.');
      }
      if ((kind === 'bibdata' || kind === 'bibstyle') && windowsName(name) !== windowsName(rootAux))
        throw new Error('Separate chapter bibliographies require additional BibTeX jobs. The Windows MiKTeX compiler supports one manuscript bibliography.');
      if (kind === 'bibdata') {
        for (const item of value.split(',')) {
          if (data.length >= 256) throw new Error('The bibliography exceeds the limit of 256 databases.');
          data.push(item.trim());
        }
      }
      if (kind === 'bibstyle') styles.push(value.trim());
      bibCommands.push(name, line);
    }
  }
  return { state: JSON.stringify(state), bibliography: JSON.stringify(bibCommands), data, styles };
}

export async function runMiKTeXPasses(options: DirectCompile) {
  const { source, run, read, findStyle } = options;
  const copiedNames = new Set([...options.copied].map(windowsName));
  const stem = source.replace(/\.(?:tex|txt)$/i, ''), rootAux = stem + '.aux';
  const inputs = new Set<string>();
  const finish = (code: number | null, reason?: string) => ({ code, reason, extraInputs: [...inputs] });
  // MiKTeX LuaTeX always parses the first line. Pin the format and reject a
  // first-line option directive before starting it. pdfTeX and XeTeX can disable parsing.
  const lua = options.engine === 'lualatex';
  if (lua && /^(?:\uFEFF)?%&/.test((await read(source, maxRecord)).toString('utf8')))
    return finish(1, 'The LuaLaTeX manuscript starts with a %& directive. Remove that directive to use the selected engine.');
  // MiKTeX 25.4's Lua option parser registers --fmt; its help also lists an unsupported --undump alias.
  const formatOptions = lua ? ['--fmt=' + (options.format?.replaceAll('\\', '/') ?? 'lualatex'), '--nosocket'] : ['--dont-parse-first-line'];
  const engineArgs = [...formatOptions, '--disable-installer', '--miktex-disable-maintenance', '--disable-write18', '--recorder',
    '--synctex=1', '--interaction=nonstopmode', '--halt-on-error', '--c-style-errors', './' + source];
  let previousState: string | undefined, previousBibliography: string | undefined;
  for (let pass = 1; pass <= maxPasses; pass++) {
    const result = await run(options.engine, engineArgs);
    const luaOpen = result !== null && typeof result === 'object' ? result : undefined;
    const code = typeof result === 'number' || result === null ? result : result.code;
    if (code !== 0) return finish(code);
    let findings: Awaited<ReturnType<typeof readPass>>;
    try { findings = await readPass(options, stem, inputs, luaOpen); }
    catch (error) { return finish(1, 'MiKTeX could not validate the pass. ' + (error instanceof Error ? error.message : String(error))); }
    const { state, bibliography, data, styles } = findings;
    if (data.length && bibliography !== previousBibliography) {
      if (styles.length !== 1) return finish(1, 'MiKTeX needs one bibliography style for the manuscript.');
      for (const name of data) {
        const local = localResource(name, '.bib');
        if (!local || !copiedNames.has(windowsName(local))) return finish(1, 'BibTeX database is outside the prepared manuscript files: ' + name);
      }
      const style = localResource(styles[0]!, '.bst');
      if (!style) return finish(1, 'The requested BibTeX style must use a local relative name.');
      const search = [];
      if (!copiedNames.has(windowsName(style))) {
        const file = path.basename(style) === style ? await findStyle(style) : null;
        if (!file) return finish(1, 'BibTeX style is missing from the manuscript and the installed MiKTeX files: ' + style);
        inputs.add(file);
        search.push('--include-directory=' + path.dirname(file));
      }
      const code = await run('bibtex', ['--disable-installer', '--miktex-disable-maintenance', ...search, '--include-directory=' + options.directory, './' + rootAux]);
      if (code !== null && typeof code !== 'number') return finish(1, 'Unexpected BibTeX process result.');
      if (code !== 0) return finish(code, code === null ? undefined : 'BibTeX failed. See its output in the build log.');
      previousBibliography = bibliography;
      previousState = undefined;
      continue;
    }
    if (state === previousState) return finish(0);
    previousState = state;
  }
  return finish(1, 'MiKTeX cross-references did not settle within five LaTeX passes. See the build log.');
}
