// Personal editor: conservative source-to-PDF navigation; no source rewriting.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { texUtilityArgs, windowsTexEnvironment } from './tex-toolchain.ts';
import { promisify } from 'node:util';
import type { PdfLocation, SourceLocation } from '../shared/contracts.ts';
import { controls } from '../shared/tex-structure.ts';
const execute = promisify(execFile);

function uncomment(text: string) {
  return text.replace(/(^|\n)([^\n]*)/g, (_match, newline: string, line: string) => {
    for (let i = 0; i < line.length; i++) if (line[i] === '%') {
      let slashes = 0; for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) slashes++;
      if (slashes % 2 === 0) return newline + line.slice(0, i) + ' '.repeat(line.length - i);
    }
    return newline + line;
  });
}

export function compiledPosition(current: string, compiled: string, from: number, to: number): { line: number; column: number } | Exclude<PdfLocation, { kind: 'mapped' }> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > current.length) throw new Error('Choose a passage within the current source.');
  const masked = uncomment(current), tokens = controls(current);
  const starts = tokens.filter(t => t.name === 'begin' && t.argument === 'document');
  const start = starts[0], end = tokens.find(t => t.name === 'end' && t.argument === 'document');
  const at = from + (current.slice(from, to).match(/^\s*/)?.[0].length ?? 0);
  const lineStart = current.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
  const lineEnd = current.indexOf('\n', at), limit = lineEnd < 0 ? current.length : lineEnd;
  if (!start) return { kind: 'compile', reason: 'This draft needs a document preamble before it can be shown in a PDF.' };
  if (starts.length !== 1) return { kind: 'unavailable', reason: 'This draft has multiple document openings. Resolve them before locating a PDF passage.' };
  if (at < start.to || (end && at >= end.from) || !masked.slice(at, limit).trim() || !masked.slice(lineStart, limit).trim())
    return { kind: 'unavailable', reason: 'Choose typeset text in the document body. Preamble definitions, blank lines and LaTeX comments may have no visible PDF counterpart.' };
  let offset = at;
  if (current !== compiled) {
    // Require complete unchanged source lines, uniquely placed in both versions.
    // This intentionally asks for compilation when a tiny/repeated match is unsafe.
    const selectedEnd = Math.max(at, to > from ? to - 1 : at);
    const ending = current.indexOf('\n', selectedEnd), stop = ending < 0 ? current.length : ending;
    const passage = current.slice(lineStart, stop), found = compiled.indexOf(passage);
    if (!passage.trim() || found < 0 || (found > 0 && compiled[found - 1] !== '\n') || (found + passage.length < compiled.length && compiled[found + passage.length] !== '\n'))
      return { kind: 'compile', reason: 'This passage changed since the displayed PDF was compiled. Compile the current draft to show it.' };
    if (compiled.indexOf(passage, found + 1) >= 0 || current.indexOf(passage) !== lineStart || current.indexOf(passage, lineStart + 1) >= 0)
      return { kind: 'compile', reason: 'This passage occurs more than once. Compile the current draft to locate it reliably.' };
    offset = found + at - lineStart;
    // A line moved from the preamble or past the end marker is not an unchanged
    // typeset passage. Reuse the current-snapshot visibility check, without mapping.
    const visible = compiledPosition(compiled, compiled, offset, offset);
    if ('kind' in visible) return { kind: 'compile', reason: 'This passage was not visible document text in the displayed PDF. Compile the current draft to show it.' };
  }
  const before = compiled.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

export function parseSyncTex(output: string): Omit<Extract<PdfLocation, { kind: 'mapped' }>, 'kind' | 'buildId'> | null {
  // The first record is SyncTeX's preferred hit. Coordinates are PDF points
  // from the top left; v is the bottom of the enclosing box, H its height.
  for (const block of output.split(/(?=^Page:)/m).slice(1)) {
    const values = Object.fromEntries([...block.matchAll(/^(Page|x|y|h|v|W|H):([-+\d.eE]+)\s*$/gm)].map(m => [m[1], Number(m[2])]));
    if (!['Page', 'x', 'y', 'h', 'v', 'W', 'H'].every(k => Number.isFinite(values[k]))) continue;
    if (!Number.isInteger(values.Page) || values.Page < 1 || values.Page > 100000 || Object.values(values).some(v => Math.abs(v) > 100000)) continue;
    return { page: values.Page, x: Math.max(0, values.h), y: Math.max(0, values.v - Math.max(12, values.H)), width: Math.max(8, Math.abs(values.W)), height: Math.max(12, Math.abs(values.H)) };
  }
  return null;
}

function syncEnvironment(executable: string, cwd: string, cache?: string): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  return windowsTexEnvironment(executable, cache ? path.join(cache, 'home') : cwd, cache ? path.join(cache, 'tmp') : cwd);
}

export async function syncTexLocation(executable: string, input: string, pdf: string, position: { line: number; column: number }, cwd: string, signal?: AbortSignal, cache?: string) {
  // Do not inherit SYNCTEX_VIEWER: it can ask the utility to execute a command.
  const args = texUtilityArgs(executable, 'synctex', ['view', '-i', `${position.line}:${position.column}:${input}`, '-o', pdf]);
  const { stdout } = await execute(executable, args, {
    cwd, env: syncEnvironment(executable, cwd, cache), windowsHide: true, signal, timeout: 5000, maxBuffer: 256000
  });
  return parseSyncTex(stdout);
}

// SyncTeX's column is frequently -1 or 0. Select its source line rather than
// implying a character-accurate reverse mapping.
export function currentSourceLine(current: string, compiled: string, line: number): Omit<Extract<SourceLocation, { kind: 'mapped' }>, 'kind' | 'buildId'> | Exclude<SourceLocation, { kind: 'mapped' }> {
  const lines = compiled.split('\n');
  if (!Number.isInteger(line) || line < 1 || line > lines.length)
    return { kind: 'unavailable', reason: 'LaTeX returned no source line for this position. Try nearby typeset text.' };
  const from = lines.slice(0, line - 1).reduce((sum, value) => sum + value.length + 1, 0), to = from + lines[line - 1].length;
  // Use the same exact, unique, whole-line policy in both directions.
  const mapped = compiledPosition(compiled, current, from, to);
  if ('kind' in mapped) return mapped.kind === 'compile'
    ? { kind: 'compile', reason: 'This PDF passage changed in the draft. Compile the current draft before jumping to its source.' }
    : mapped;
  const currentLines = current.split('\n'), start = currentLines.slice(0, mapped.line - 1).reduce((sum, value) => sum + value.length + 1, 0);
  return { from: start, to: start + currentLines[mapped.line - 1].length, line: mapped.line };
}

export function parseSyncTexSource(output: string): { input: string; line: number } | null {
  for (const block of output.split(/(?=^Input:)/m).slice(1)) {
    const input = /^Input:(.+)\r?$/m.exec(block)?.[1].trim();
    const line = Number(/^Line:(\d+)\s*$/m.exec(block)?.[1]);
    if (input && !input.includes('\0') && Number.isSafeInteger(line) && line > 0 && line <= 2000000) return { input, line };
  }
  return null;
}

export async function syncTexSource(executable: string, pdf: string, point: { page: number; x: number; y: number }, cwd: string, signal?: AbortSignal, cache?: string) {
  // Never inherit SYNCTEX_EDITOR, which can launch an arbitrary editor command.
  const args = texUtilityArgs(executable, 'synctex', ['edit', '-o', `${point.page}:${point.x}:${point.y}:${pdf}`]);
  const { stdout } = await execute(executable, args, {
    cwd, env: syncEnvironment(executable, cwd, cache), windowsHide: true, signal, timeout: 5000, maxBuffer: 256000
  });
  return parseSyncTexSource(stdout);
}
