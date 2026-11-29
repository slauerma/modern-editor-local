// Personal editor: explicit local executables; setup checks never start a model or sign-in flow.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { toolSettingsSchema, type ToolSettings, type SetupCheck, type ToolCheck, type SetupTool } from '../shared/tool-settings.ts';
import { readJSON, writeJSON } from './files.ts';
import { verifiedCodexVersions, verifyCodexVersion } from './codex-policy.ts';
import { codexVersion } from '../shared/codex-version.ts';
import { managedCodexLocation, managedCodexVersion, verifyManagedCodex } from './managed-codex.ts';
import { defaultLatexmk, isMiKTeX, resolveWindowsCompiler, texUtility, texUtilityArgs, windowsTexEnvironment } from './tex-toolchain.ts';
import { defaultReviewSettings } from '../shared/codex-options.ts';

const execute = promisify(execFile);

export const defaultToolSettings: ToolSettings = {
  codexSource: 'managed',
  codexPath: managedCodexLocation().path,
  latexmkPath: defaultLatexmk(),
  codexModel: defaultReviewSettings.model
};

function validateExecutablePath(file: string) {
  if (!path.isAbsolute(file) || /[\0\r\n]/.test(file)) throw new Error('Choose an absolute executable path.');
}

export async function validateExecutable(file: string): Promise<string> {
  validateExecutablePath(file);
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error(`Choose an executable file: ${file}`);
  await fs.access(file, fs.constants.X_OK);
  // Keep the selected path: TeX's texbin links keep sibling utilities together.
  return file;
}

export class ToolSettingsService {
  readonly directory: string;
  readonly file: string;
  private readonly timeoutMs: number;
  readonly applicationDirectory: string;
  private selectionGeneration = 0;
  private readonly selectedPaths = { codexPath: new Set<string>(), latexmkPath: new Set<string>() };
  constructor(directory: string, timeoutMs = 4000, applicationDirectory = process.cwd()) {
    this.directory = directory; this.file = path.join(directory, 'tool-settings.json'); this.timeoutMs = timeoutMs;
    this.applicationDirectory = applicationDirectory;
  }
  resolve(input: unknown): ToolSettings {
    const settings = toolSettingsSchema.parse(input);
    // Older Windows pilot builds saved the Mac default in otherwise valid settings.
    if (process.platform === 'win32') settings.latexmkPath = resolveWindowsCompiler(settings.latexmkPath, defaultToolSettings.latexmkPath);
    // Missing means no saved choice. Explicit null still follows the CLI default.
    if (settings.codexModel === undefined) settings.codexModel = defaultReviewSettings.model;
    // Migrate the old automatic desktop path; deliberately selected custom paths stay custom.
    if (settings.codexSource === 'managed' || (!settings.codexSource && settings.codexPath === '/Applications/ChatGPT.app/Contents/Resources/codex')) {
      return { ...settings, codexSource: 'managed', codexPath: managedCodexLocation(this.applicationDirectory).path };
    }
    return settings;
  }
  defaults(): ToolSettings { return this.resolve(defaultToolSettings); }
  discardSelections(): void {
    this.selectionGeneration++;
    this.selectedPaths.codexPath.clear(); this.selectedPaths.latexmkPath.clear();
  }
  // Only main supplies this picker. Renderer text is never executable authority.
  async choose(tool: 'codex' | 'latexmk', pick: () => Promise<string | null>): Promise<string | null> {
    const generation = this.selectionGeneration, file = await pick();
    if (!file || generation !== this.selectionGeneration) return null;
    if (process.platform === 'win32' && tool === 'latexmk') {
      const name = path.win32.basename(file).toLowerCase();
      if (isMiKTeX(file) ? name !== 'pdflatex.exe' : name !== 'latexmk.exe')
        throw new Error('Choose MiKTeX’s pdflatex.exe or TeX Live’s latexmk.exe.');
    }
    const selected = await validateExecutable(file);
    if (generation !== this.selectionGeneration) return null;
    this.selectedPaths[tool === 'codex' ? 'codexPath' : 'latexmkPath'].add(selected);
    return selected;
  }
  async authorize(input: unknown): Promise<ToolSettings> {
    const settings = this.resolve(input), current = (await this.load()).settings;
    for (const key of ['codexPath', 'latexmkPath'] as const) {
      validateExecutablePath(settings[key]);
      const builtin = key === 'codexPath' ? settings.codexSource === 'managed' : settings[key] === this.defaults()[key];
      const saved = settings[key] === current[key] && (key !== 'codexPath' || current.codexSource !== 'managed');
      if (!builtin && !saved && !this.selectedPaths[key].has(settings[key])) {
        throw new Error(`Use Choose… in Settings to select the ${key === 'codexPath' ? 'Codex' : 'latexmk'} executable before using or saving it.`);
      }
    }
    return settings;
  }
  async load(): Promise<{ settings: ToolSettings; notices: string[] }> {
    try {
      const previous = toolSettingsSchema.parse(await readJSON(this.file, 16000)), settings = this.resolve(previous);
      return { settings, notices: !previous.codexSource && settings.codexSource === 'managed' ? ['Codex now uses the editor-managed CLI. Choose Custom executable in Settings to use another installation.'] : [] };
    }
    catch (error) {
      return { settings: this.defaults(), notices: (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : ['Saved executable settings could not be read. Defaults are shown; the existing settings file was preserved.'] };
    }
  }
  async save(input: unknown): Promise<ToolSettings> {
    const settings = await this.authorize(input), current = (await this.load()).settings;
    // An unavailable, unchanged tool must not prevent configuring the other.
    // Changed paths are checked before either setting is written; availability
    // and supported versions are still checked when the tool is used.
    for (const key of ['codexPath', 'latexmkPath'] as const) {
      validateExecutablePath(settings[key]);
      if (settings[key] !== current[key] || (key === 'codexPath' && settings.codexSource !== current.codexSource)) {
        if (key === 'codexPath' && settings.codexSource === 'managed') await verifyManagedCodex(this.applicationDirectory);
        else await validateExecutable(settings[key]);
      }
    }
    await writeJSON(this.file, settings, 16000);
    this.discardSelections();
    return settings;
  }
  async check(input: unknown, only?: SetupTool): Promise<SetupCheck> {
    const settings = await this.authorize(input), texDirectory = path.dirname(settings.latexmkPath);
    const probeDirectory = path.join(this.directory, 'setup-check');
    await fs.mkdir(probeDirectory, { recursive: true, mode: 0o700 });
    // These version commands get no account credentials or inherited TeX startup settings.
    const env = { PATH: [texDirectory, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: probeDirectory, CODEX_HOME: probeDirectory, LANG: 'C' };
    const miktex = isMiKTeX(settings.latexmkPath);
    const lookups = miktex ? ['bibtex', 'initexmf', 'findtexmf'] as const : ['kpsewhich'] as const;
    const specs: { tool: SetupTool; file: string; args: string[]; required: boolean }[] = [
      { tool: 'codex', file: settings.codexPath, args: ['--version'], required: true },
      ...(miktex ? [] : [{ tool: 'latexmk' as const, file: settings.latexmkPath, args: ['-norc', '-v'], required: true }]),
      ...(['pdflatex', 'lualatex', 'xelatex', 'synctex', ...lookups] as const).map(tool => ({
        tool, file: texUtility(settings.latexmkPath, tool), required: !['lualatex', 'xelatex'].includes(tool),
        args: texUtilityArgs(settings.latexmkPath, tool, ['--version'])
      }))
    ];
    const checks: ToolCheck[] = [];
    for (const spec of specs) {
      if (only && spec.tool !== only) continue;
      let version: string | null = null;
      try {
        if (spec.tool === 'codex' && settings.codexSource === 'managed') await verifyManagedCodex(this.applicationDirectory);
        await validateExecutable(spec.file);
        const probeEnv = process.platform === 'win32' && spec.tool === 'codex' ? {
          ...env, SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot, TEMP: probeDirectory,
          TMP: probeDirectory, USERPROFILE: probeDirectory, PATH: path.dirname(spec.file)
        } : process.platform === 'win32' ? windowsTexEnvironment(settings.latexmkPath, probeDirectory, probeDirectory) : env;
        const result = await execute(spec.file, spec.args, { cwd: probeDirectory, env: probeEnv, timeout: this.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16000, windowsHide: true });
        const output = (result.stdout + '\n' + result.stderr).trim();
        version = output.split(/\r?\n/).find(line => line.trim())?.slice(0, 500) ?? null;
        if (!version) throw new Error('The executable returned no version information.');
        if (spec.tool === 'codex') {
          const number = codexVersion(output, 'cli');
          if (number) version = `codex-cli ${number}`;
          verifyCodexVersion(number ? `modern_codex_editor/${number}` : undefined);
          if (settings.codexSource === 'managed' && number !== managedCodexVersion) throw new Error(`The editor-managed CLI must be version ${managedCodexVersion}. Repeat the locked dependency installation from Help → Setup.`);
        }
        checks.push({ tool: spec.tool, path: spec.file, required: spec.required, ok: true, version, message: spec.tool === 'codex' ? `Supported CLI version. Review restrictions are verified again before every review. Tested version: ${verifiedCodexVersions.join(', ')}.` : 'Local executable responded. Compilation is checked separately when you compile a paper.' });
      } catch (error) {
        const detail = error as NodeJS.ErrnoException & { killed?: boolean };
        const message = detail.killed ? 'The version check timed out and its process was stopped.' : detail.code === 'ENOENT' ? 'Executable not found. Choose its installed location.' : detail.code === 'EACCES' ? 'This file is not executable or access was denied.' : String(error).slice(0, 1000);
        checks.push({ tool: spec.tool, path: spec.file, required: spec.required, ok: false, version, message });
      }
    }
    return { checks, ready: checks.length > 0 && checks.every(check => !check.required || check.ok) };
  }
}
