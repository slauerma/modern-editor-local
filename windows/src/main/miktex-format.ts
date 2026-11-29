import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Engine } from '../shared/contracts.ts';
import { atomicWrite, digest, privateDirectory, readRegularFile } from './files.ts';
import { captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { readMiKTeXFormatUnicode } from './miktex-unicode.ts';
import { unicodeFormatInputs } from './miktex-format-inputs.ts';
import { verifyXeFormatInputs, xeDependencyKey, xeFormatArgs } from './miktex-xe-format.ts';
import { texUtility } from './tex-toolchain.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const engines = { pdflatex: 'pdftex', xelatex: 'xetex', lualatex: 'luahbtex' };
type Run = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<number | null>;

export function miktexFormatArgs(engine: Engine) {
  if (engine === 'xelatex') return [...xeFormatArgs];
  return ['--disable-installer', '--miktex-disable-maintenance', '--miktex-disable-diagnose',
    '--engine=' + engines[engine], '--dest-name=' + engine, '--no-dump', '--engine-option=--disable-write18',
    ...(engine === 'pdflatex' ? ['--engine-option=-tcx=cp227.tcx'] : []),
    ...(engine === 'lualatex' ? ['--engine-option=--nosocket'] : []), engine + '.ini'];
}

async function fileStamp(file: string, optional = false) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || path.relative(file, await fs.realpath(file))) throw new Error('Invalid MiKTeX support file: ' + file);
    return [file, stat.size, stat.mtimeMs, stat.ctimeMs];
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return [file, null];
    throw error;
  }
}

async function present(file: string) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || !stat.size || stat.size > 256 * 1024 * 1024 || path.relative(file, await fs.realpath(file)))
      throw new Error('The editor’s prepared MiKTeX format is invalid: ' + file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// MiKTeX ignores engine INIs in ordinary extra roots. Its managed install
// for this profile contains only the selected engine defaults and their two
// shared capacity tables. The ordinary account's startup files stay outside it.
async function readEngineSettings(packages: string, engine: Engine) {
  const source = await captureBuildDirectory(packages);
  const names = [engine, engines[engine], 'texmfapp', 'texapp', ...(engine === 'lualatex' ? ['luatex'] : [])];
  const files: { name: string; bytes: Buffer }[] = [];
  for (const base of names) {
    const name = base + '.ini';
    let bytes: Buffer;
    try { bytes = await readBuildFile(source, path.join('miktex', 'config', name), 512_000); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('The selected MiKTeX installation lacks its engine defaults in miktex/config/' + name + '.');
      throw error;
    }
    for (const line of bytes.toString('utf8').split(/\r?\n/).map(text => text.trim())) {
      if (!line.startsWith('!') || /^!clear\s+[\w.]+(?:\[\])?$/i.test(line)) continue;
      if (base !== 'texmfapp' && base !== 'texapp' && /^!include\s+(?:texapp|texmfapp)\.ini$/i.test(line)) continue;
      throw new Error('The MiKTeX engine defaults in ' + name + ' contain an unsupported configuration directive.');
    }
    files.push({ name, bytes });
  }
  return files;
}

async function privateEngineSettings(root: string, key: string, files: Awaited<ReturnType<typeof readEngineSettings>>) {
  const install = path.join(root, key);
  const status = await fs.lstat(install).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!status) {
    const staged = await fs.mkdtemp(path.join(root, 'settings-'));
    try {
      const directory = await privateDirectory(await privateDirectory(staged, 'miktex'), 'config');
      for (const file of files) await fs.writeFile(path.join(directory, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
      try { await fs.rename(staged, install); }
      catch (error) { if (!(await fs.lstat(install).catch(() => null))?.isDirectory()) throw error; }
    } finally { await fs.rm(staged, { recursive: true, force: true }); }
  }
  const owned = await captureBuildDirectory(install);
  for (const file of files) {
    const stored = await readBuildFile(owned, path.join('miktex', 'config', file.name), 512_000);
    if (!file.bytes.equals(stored)) throw new Error('The private MiKTeX engine settings changed: ' + file.name);
  }
  return install;
}

// makefmt may report only a generic failure on stderr while saving the TeX
// engine's actual diagnostic in its private log directory.
async function makefmtFailure(logs: string[], engine: Engine) {
  for (const root of logs) {
    for (const directory of [path.join(root, 'makefmt', engine), root]) {
      const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
      const names = entries.filter(entry => entry.isFile() && (directory === root
        ? /^miktex-(?:makefmt|pdftex|xetex|luahbtex)[_][\d-]+\.out$/i.test(entry.name)
        : /^[\d-]+\.log$/i.test(entry.name))).map(entry => entry.name).sort().reverse().slice(0, 6);
      for (const name of names) {
        const bytes = await readRegularFile(path.join(directory, name), 4_000_000).catch(() => null);
        const line = bytes?.toString('utf8').split(/\r?\n/).find(value =>
          /^!|LaTeX Error:|I can't find file|File .+ not found|Emergency stop|Undefined control sequence/i.test(value.trim()));
        if (line) return line.trim().slice(0, 600);
      }
    }
  }
  return '';
}

export async function prepareMiKTeXFormat(engine: Engine, executable: string, env: NodeJS.ProcessEnv, run: Run, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const data = env.MIKTEX_USERDATA, packages = env.MIKTEX_USERROOTS, settingsRoot = env.MIKTEX_USERINSTALL;
  if (!data || !packages || !settingsRoot || !env.MIKTEX_USERSTARTUPFILE) throw new Error('Missing private MiKTeX configuration.');
  const bin = path.dirname(executable), directXe = engine === 'xelatex';
  const builder = path.join(bin, directXe ? 'miktex-xetex.exe' : 'miktex-makefmt.exe');
  const hashes = await Promise.all([
    fileStamp(path.join(bin, 'miktex-' + engines[engine] + '.exe')), fileStamp(builder),
    fileStamp(path.join(packages, 'tex', 'latex', 'base', 'latex.ltx')),
    fileStamp(path.join(packages, 'miktex', 'config', 'package-manifests.ini'), true),
    fileStamp(path.join(packages, 'miktex', 'config', 'packages.ini'), true),
    fileStamp(path.join(packages, 'tex', 'latex', 'latexconfig', engine + '.ini'), true),
  ]);
  const unicode = engine === 'pdflatex' ? null : await readMiKTeXFormatUnicode(packages);
  // The distribution sometimes ships distinct MiKTeX and generic variants
  // of the TeX startup file. Use the selected distribution's own search order.
  const lookupXe = async () => {
    const cwd = await fs.mkdtemp(path.join(data, 'xe-lookup-'));
    try {
      const args = ['--miktex-disable-installer', '--miktex-disable-maintenance', '--alias=xelatex',
        '--the-name-of-the-game=xetex', '--file-type=tex', 'xelatex.ini'];
      const { stdout } = await execute(texUtility(executable, 'findtexmf'), args,
        { cwd, env, signal, timeout: 5000, windowsHide: true, maxBuffer: 16_000 });
      return stdout.trim();
    } finally { await fs.rm(cwd, { recursive: true, force: true }); }
  };
  const kernelInputs = unicode && await unicodeFormatInputs(packages, directXe ? lookupXe : undefined).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(engine + ' format preparation lacks a required selected MiKTeX package file: ' + error.path);
  });
  const settings = await readEngineSettings(packages, engine);
  const settingsHashes = settings.map(file => [file.name, digest(file.bytes)]);
  const fingerprint = createHash('sha256').update(JSON.stringify([hashes, miktexFormatArgs(engine), unicode?.fingerprint, kernelInputs?.fingerprint, settingsHashes])).digest('hex').slice(0, 24);
  const root = await privateDirectory(data, 'formats');
  const formatRoot = await privateDirectory(root, fingerprint);
  const formatDir = ['miktex', 'data', 'le', engines[engine]];
  // MiKTeX 25.4 has helpers limited by the legacy Windows path length.
  // Keep their managed install out of the deeper format dump directory.
  const settingsKey = digest(JSON.stringify(settingsHashes)).slice(0, 24);
  const install = await privateEngineSettings(settingsRoot, settingsKey, settings);
  const formatAt = async (key?: string) => {
    const folder = key ? await privateDirectory(root, digest(fingerprint + key).slice(0, 24)) : formatRoot;
    let output = folder;
    for (const part of formatDir) output = await privateDirectory(output, part);
    return { root: folder, file: path.join(output, engine + '.fmt'), install };
  };
  const recordedNames = path.join(formatRoot, 'xe-inputs.json');
  let format;
  if (directXe) {
    try {
      const stored = await readBuildFile(await captureBuildDirectory(formatRoot), 'xe-inputs.json', 1_000_000);
      format = await formatAt(await xeDependencyKey(packages, JSON.parse(stored.toString('utf8'))));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  } else format = await formatAt();
  if (format && await present(format.file)) return format;

  // Each contender builds in its own empty directory. A stopped or failed
  // builder cannot publish a partial format or deprive another paper of one.
  const stage = await fs.mkdtemp(path.join(root, 'prepare-'));
  try {
    const scratch = await privateDirectory(stage, 'data');
    const config = await privateDirectory(stage, 'config');
    const cwd = await privateDirectory(stage, 'work');
    const logs = await privateDirectory(stage, 'logs');
    const buildEnv = { ...env, MIKTEX_USERINSTALL: install, MIKTEX_LOG_DIR: logs, MIKTEX_COMMONDATA: scratch, MIKTEX_USERDATA: scratch,
      MIKTEX_COMMONCONFIG: config, MIKTEX_USERCONFIG: config,
      TMP: cwd, TEMP: cwd, TMPDIR: cwd };
    const args = miktexFormatArgs(engine);
    const stagedXe = new Map<string, string>();
    if (unicode && kernelInputs) {
      const tables = directXe ? cwd : await privateDirectory(stage, 'unicode');
      await unicode.stageInto(tables);
      const inputs = await kernelInputs.stageInto(directXe ? cwd : stage);
      if (directXe) {
        for (const { copy, hash } of unicode.inputs) stagedXe.set(copy.toLowerCase(), hash);
        for (const [name, hash] of inputs.staged) stagedXe.set(name, hash);
      } else {
        args.splice(-1, 0, ...[tables, ...inputs.directories].map(dir => '--engine-option=--include-directory=' + dir));
      }
    }
    signal?.throwIfAborted();
    const result = await run(builder, args, cwd, buildEnv);
    signal?.throwIfAborted();
    if (result !== 0) {
      if (directXe) {
        const log = await readBuildFile(await captureBuildDirectory(cwd), 'xelatex.log', 4_000_000).catch(() => null);
        const detail = log?.toString('utf8').split(/\r?\n/).find(line => line.startsWith('!'))?.slice(0, 600)
          || (result === null ? 'XeTeX stopped without an exit code.' : 'XeTeX exited with code ' + result + '.');
        throw new Error('MiKTeX could not prepare XeLaTeX’s startup format. XeTeX stopped before reading the paper. ' +
          detail + ' See the build log. If this paper supports pdfLaTeX or LuaLaTeX, choose it in the LaTeX engine menu and compile again.');
      }
      const error = await makefmtFailure([logs, path.join(scratch, 'miktex', 'log')], engine);
      throw new Error('MiKTeX could not prepare ' + engine + '. ' + (error || 'Check its LaTeX base and engine packages. See the build log.'));
    }
    const generated = directXe ? path.join(cwd, 'xelatex.fmt') : path.join(scratch, ...formatDir, engine + '.fmt');
    if (!await present(generated)) throw new Error('MiKTeX did not create the expected private ' + engine + ' format.');
    let names: string[] | undefined;
    if (directXe) {
      const allowedSettings = [env.MIKTEX_USERSTARTUPFILE, ...settings.map(file => path.join(install, 'miktex', 'config', file.name))];
      names = await verifyXeFormatInputs(cwd, stagedXe, packages, allowedSettings, signal);
      format = await formatAt(await xeDependencyKey(packages, names));
    }
    if (!format) throw new Error('Missing private MiKTeX format destination.');
    signal?.throwIfAborted();
    try { await fs.link(generated, format.file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!await present(format.file)) throw new Error('The editor could not verify the published MiKTeX format.');
    if (names) await atomicWrite(recordedNames, JSON.stringify(names));
    return format;
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
}

// 25.4 tries an implicit makefmt with the installer enabled if ordinary
// maintenance is newer than a dump. The app explicitly checks and regenerates
// its own versioned dump. Only these passes with that pinned dump disregard
// the unrelated global maintenance clock.
export function pinnedMiKTeXEnvironment(engine: Engine, env: NodeJS.ProcessEnv, root: string) {
  // A normal package root supplies the dump through MiKTeX's standard engine-
  // specific directory. An include directory would also permit manuscript writes.
  const child: NodeJS.ProcessEnv = { ...env, MIKTEX_USERROOTS: root + ';' + env.MIKTEX_USERROOTS };
  for (const tag of ['', 'MIKTEX_', engine.toUpperCase() + '_', engines[engine].toUpperCase() + '_']) {
    child['MIKTEX_' + tag + 'CORE_LASTUSERMAINTENANCE'] = '0';
    child['MIKTEX_' + tag + 'CORE_LASTADMINMAINTENANCE'] = '0';
  }
  return child;
}

const execute = promisify(execFile);

// The current directory is first in MiKTeX's fmt search path. Check the
// engine's own lookup, from the manuscript cwd, immediately before every pass.
export async function verifyMiKTeXFormat(engine: Engine, executable: string, format: string, cwd: string,
  env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const args = ['--miktex-disable-installer', '--miktex-disable-maintenance', '--alias=' + engine,
    '--the-name-of-the-game=' + engines[engine], '--file-type=fmt', engine + '.fmt'];
  const message = 'MiKTeX did not resolve the prepared private ' + engine + ' format before the manuscript pass.';
  try {
    const { stdout } = await execute(texUtility(executable, 'findtexmf'), args, { cwd, env, signal, timeout: 5000, windowsHide: true, maxBuffer: 16_000 });
    const found = stdout.trim();
    if (found && await present(format) && !path.relative(format, await fs.realpath(path.resolve(cwd, found)))) return;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(message, { cause: error });
  }
  throw new Error(message);
}
