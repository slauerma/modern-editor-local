import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { discoverWindowsMiKTeX, localTexFile, miktexBinPattern, windowsTexRegistration } from './windows-tex-registry.ts';

export { discoverWindowsMiKTeX };

export const macLatexmk = '/Library/TeX/texbin/latexmk';
type TexUtility = 'kpsewhich' | 'pdflatex' | 'xelatex' | 'lualatex' | 'synctex' | 'bibtex' | 'initexmf' | 'findtexmf';

function systemRoot(env: NodeJS.ProcessEnv) {
  const value = env.SystemRoot || env.SYSTEMROOT || env.WINDIR || 'C:\\Windows';
  if (!/^[a-z]:[\\/]/i.test(value) || /[;\r\n\0]/.test(value)) throw new Error('The Windows system directory is unavailable.');
  return path.win32.normalize(value);
}

// Search the standard system-drive TeX Live tree only. A different installation
// is selected explicitly with Choose in Settings. With no installation, display
// the expected path so setup can explain which executable is missing.
export function windowsLatexmk(env: NodeJS.ProcessEnv, list = (dir: string) => fs.readdirSync(dir),
  installed = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true,
  year = new Date().getFullYear()) {
  const tree = path.win32.join(path.win32.parse(systemRoot(env)).root, 'texlive');
  const executable = (edition: string) => path.win32.join(tree, edition, 'bin', 'windows', 'latexmk.exe');
  let editions: string[] = [];
  try { editions = list(tree).filter(name => /^\d{4}$/.test(name)).sort().reverse(); }
  catch { /* A nonstandard installation can be selected in Settings. */ }
  for (const edition of editions) {
    try { if (installed(executable(edition))) return executable(edition); } catch { /* Check the next edition. */ }
  }
  return executable(String(year));
}
export function defaultLatexmk() {
  if (process.platform !== 'win32') return macLatexmk;
  const live = windowsLatexmk(process.env);
  return fs.existsSync(live) ? live : discoverWindowsMiKTeX() ?? live;
}

export function isMiKTeX(executable: string, platform = process.platform) {
  return platform === 'win32' && miktexBinPattern.test(path.win32.dirname(executable));
}

export function resolveWindowsCompiler(previous: string, fallback: string, env = process.env, installed = fs.existsSync) {
  if (previous === macLatexmk) return fallback;
  const root = path.win32.parse(systemRoot(env)).root;
  if (isMiKTeX(fallback, 'win32') && /^texlive\\\d{4}\\bin\\windows\\latexmk\.exe$/i.test(path.win32.relative(root, previous)) && !installed(previous)) return fallback;
  if (isMiKTeX(previous, 'win32') && path.win32.basename(previous).toLowerCase() === 'latexmk.exe') return texUtility(previous, 'pdflatex', 'win32');
  return previous;
}

export function texLookup(executable: string, name: string, platform = process.platform) {
  // findtexmf normally searches only installed files. Never supply --must-exist
  // (package installation) or --start (open the matching file).
  if (isMiKTeX(executable, platform)) {
    if (!name || name.startsWith('-') || /[\0\r\n]/.test(name)) throw new Error('Invalid TeX lookup name.');
    return { file: texUtility(executable, 'findtexmf', platform), args: ['--miktex-disable-installer', '--miktex-disable-maintenance', name] };
  }
  return { file: texUtility(executable, 'kpsewhich', platform), args: [name] };
}

export function texUtility(executable: string, name: TexUtility, platform = process.platform) {
  return platform === 'win32' ? path.win32.join(path.win32.dirname(executable), name + '.exe')
    : path.posix.join(path.posix.dirname(executable), name);
}

export function texUtilityArgs(executable: string, tool: TexUtility, args: string[], platform = process.platform) {
  // MiKTeX's application wrapper processes these switches before the utility sees
  // its arguments. Without them a fresh profile can start database and font-map maintenance.
  if (isMiKTeX(executable, platform) && ['pdflatex', 'xelatex', 'lualatex', 'bibtex', 'findtexmf', 'synctex'].includes(tool)) {
    return ['--miktex-disable-installer', '--miktex-disable-maintenance', '--miktex-disable-diagnose', ...args];
  }
  return args;
}

// Do not copy the user's PATH, TeX startup variables, Perl configuration or
// SyncTeX viewer/editor commands. latexmk can use TeX Live's bundled Perl.
export function windowsTexEnvironment(executable: string, home: string, temporary: string, system = process.env,
  profile = privateMiKTeXProfile): NodeJS.ProcessEnv {
  const root = systemRoot(system), system32 = path.win32.join(root, 'System32');
  const pathEntries = [path.win32.dirname(executable), system32, root];
  const env: NodeJS.ProcessEnv = { SystemRoot: root, WINDIR: root, SystemDrive: path.win32.parse(root).root.slice(0, 2),
    ComSpec: path.win32.join(system32, 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: pathEntries.join(';'), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: temporary, TMP: temporary, TMPDIR: temporary, LANG: 'en_US.UTF-8' };
  if (isMiKTeX(executable, 'win32')) {
    // MiKTeX checks each program's variables before its ini/registry options.
    // The unqualified variables alone can have lower priority than saved settings.
    const options = { MPM_AUTOINSTALL: 'f', CORE_SHELLCOMMANDMODE: 'Forbidden',
      CORE_ALLOWUNSAFEINPUTFILES: 'false', CORE_ALLOWUNSAFEOUTPUTFILES: 'false' };
    const tags = ['', 'MIKTEX', 'PDFLATEX', 'PDFTEX', 'LUALATEX', 'LUATEX', 'LUAHBTEX', 'XELATEX', 'XETEX', 'BIBTEX', 'FINDTEXMF'];
    for (const tag of tags) for (const [option, value] of Object.entries(options)) {
      env['MIKTEX_' + (tag ? tag + '_' : '') + option] = value;
    }
    Object.assign(env, profile(executable, home));
  }
  return env;
}

// Start every selected installation, including a Portable tree chosen in Settings,
// with the editor's own startup configuration. MiKTeX Portable uses its startup
// file and config root instead of the ordinary account's registry and SWP roots.
export function miktexProfilePaths(executable: string, home: string) {
  const bin = path.win32.dirname(executable);
  if (!miktexBinPattern.test(bin) || !/^[a-z]:[\\/]/i.test(bin) || /[;%<>|\"?*:\x00-\x1f]/.test(bin.slice(2)))
    throw new Error('Choose pdflatex.exe from a local MiKTeX installation in Settings.');
  const packages = bin.replace(miktexBinPattern, '');
  if (packages.length <= 3) throw new Error('Choose a MiKTeX installation below a local drive root.');
  const id = createHash('sha256').update(packages.toLowerCase()).digest('hex').slice(0, 20);
  const base = path.win32.join(home, 'mx-' + id);
  const install = path.win32.join(base, 'i'), config = path.win32.join(base, 'config'), data = path.win32.join(base, 'd');
  const startup = path.win32.join(config, 'miktex', 'config', 'miktexstartup.ini');
  return { MIKTEX_COMMONSTARTUPFILE: startup, MIKTEX_USERSTARTUPFILE: startup,
    MIKTEX_COMMONCONFIG: config, MIKTEX_USERCONFIG: config, MIKTEX_COMMONDATA: data, MIKTEX_USERDATA: data,
    MIKTEX_COMMONINSTALL: install, MIKTEX_USERINSTALL: install, MIKTEX_USERROOTS: packages,
    MIKTEX_LOG_DIR: path.win32.join(base, 'logs'), XDG_CACHE_HOME: path.win32.join(base, 'cache') };
}

function privateMiKTeXProfile(executable: string, home: string) {
  const fixed = windowsTexRegistration()?.fixed ?? [];
  if (!fixed.some(drive => drive.toLowerCase() === path.win32.parse(executable).root.toLowerCase()) || !localTexFile(executable))
    throw new Error('Select pdflatex.exe from an installed MiKTeX tree on a local Windows drive.');
  const roots = miktexProfilePaths(executable, home);
  if (!localTexFile(path.join(roots.MIKTEX_USERROOTS, 'tex', 'latex', 'base', 'latex.ltx')))
    throw new Error('The selected MiKTeX tree lacks its own LaTeX core. Choose a complete local MiKTeX installation in Settings.');
  if (!fs.lstatSync(home).isDirectory() || path.relative(fs.realpathSync(home), home))
    throw new Error('The editor’s MiKTeX profile must be a local, regular directory.');
  const base = path.dirname(roots.MIKTEX_USERDATA);
  const startup = roots.MIKTEX_USERSTARTUPFILE;
  const directories = [base, roots.MIKTEX_USERDATA, roots.MIKTEX_USERINSTALL, roots.MIKTEX_USERCONFIG,
    path.dirname(path.dirname(startup)), path.dirname(startup), roots.MIKTEX_LOG_DIR, roots.XDG_CACHE_HOME];
  for (const directory of directories) {
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('The editor’s MiKTeX profile contains a linked directory.');
  }
  const contents = '[Auto]\r\nConfig=Portable\r\n';
  // Publish a complete file atomically; two editor windows may open together.
  if (!fs.existsSync(startup)) {
    const staged = path.join(fs.mkdtempSync(path.join(base, 'startup-')), 'startup.ini');
    try {
      fs.writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 });
      try { fs.linkSync(staged, startup); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    } finally { fs.rmSync(path.dirname(staged), { recursive: true, force: true }); }
  }
  const stat = fs.lstatSync(startup);
  if (!stat.isFile() || stat.size !== Buffer.byteLength(contents) || fs.readFileSync(startup, 'utf8') !== contents)
    throw new Error('The editor’s private MiKTeX startup file has changed. Select a fresh editor profile.');
  return roots;
}

export function miktexSupportDirectories(env: NodeJS.ProcessEnv) {
  const subdirs = ['tex', 'fonts', 'bibtex', 'miktex/config', 'miktex/data', 'pdftex', 'dvipdfmx', 'dvips', 'web2c'];
  const keys = ['USERROOTS', 'USERINSTALL', 'COMMONINSTALL', 'USERCONFIG', 'COMMONCONFIG', 'USERDATA', 'COMMONDATA'];
  const roots = new Set(keys.map(key => env['MIKTEX_' + key]).filter((dir): dir is string => !!dir));
  return [...roots].flatMap(dir => subdirs.map(name => path.win32.join(dir, name)));
}
export function kpseRootsArgument(platform = process.platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  return '-expand-path=' + ['$TEXMFDIST', '$TEXMFLOCAL', '$TEXMFSYSVAR', '$TEXMFSYSCONFIG'].join(delimiter);
}
export function systemFontDirectories(platform = process.platform, env = process.env) {
  if (platform === 'win32') return [path.win32.join(systemRoot(env), 'Fonts')];
  return ['/System/Library/Fonts', '/Library/Fonts'];
}
