import { startOwnedProcess, stopOwnedProcess } from './windows-codex-job.ts';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { Build, BuildValidation, Engine, PdfRequest, PdfLocation, SourceRequest, SourceLocation } from '../shared/contracts.ts';
import { defaultLatexmk, isMiKTeX, texLookup, texUtility } from './tex-toolchain.ts';
import { compiledPosition, syncTexLocation, syncTexSource, currentSourceLine } from './pdf-navigation.ts';
import type { ProjectService } from './project-service.ts';
import { digest, readRegularFile, privateDirectory } from './files.ts';
import { createBuildRecord, readBuildRecord, assertBuildRecord, readBuildFile, type BuildRecordWriter } from './build-records.ts';
import { classifyBuildLog } from './diagnostics.ts';
import { compilerEnvironment, toolchainPaths, recordedInputs, within, type RecordedInput, type Toolchain } from './compile-inputs.ts';
import { rememberPdf, restorePdf } from './pdf-workspace-cache.ts';
import { planBuildInputs, readBuildInput, assertBuildDirectory, captureBuildDirectory, type BuildDirectoryIdentity, type BuildInputLimits, type BuildInputPlan } from './build-input-plan.ts';
import { prepareMiKTeXLuaFonts } from './miktex-lua-fonts.ts';
import { prepareMiKTeXPdfFontMap } from './miktex-pdf-font-map.ts';
import { prepareLuaFormatWitness } from './miktex-lua-format-witness.ts';
import { runLuaFontStage } from './miktex-lua-modules.ts';
import { runMiKTeXPasses } from './miktex-compile.ts';
import { pinnedMiKTeXEnvironment, prepareMiKTeXFormat, verifyMiKTeXFormat } from './miktex-format.ts';
import { prepareBitmapGraphics } from './bitmap-graphics.ts';

type Input = { relative: string; hash: string };
type Record = { build: Build; projectId: string; text: string; inputs: Input[]; preparedInputs?: Input[]; preparedSourceHash?: string; directory: string; output: BuildDirectoryIdentity; pdf: string; pdfHash?: string; syncTexInput?: string; external: RecordedInput[]; tciSupport?: { path: string; hash: string }; restored?: boolean; selectedPaths?: string[]; limits?: BuildInputLimits };
const execute = promisify(execFile);
export class CompileService {
  private running: { cancel: () => void } | null = null;
  private busy = false;
  private cancelled = false;
  private stopped: (() => void)[] = [];
  private records = new Map<string, Record>();
  private validations = new Map<string, { controller: AbortController; task: Promise<BuildValidation> }>();
  private navigation = new Map<AbortController, Promise<PdfLocation | SourceLocation>>();
  private preparation: AbortController | null = null;
  readonly projects: ProjectService;
  readonly cache: string;
  private executable: string;
  get latexmk() { return this.executable; }
  get isBusy() { return this.busy || this.navigation.size > 0 || this.validations.size > 0; }
  setLatexmk(latexmk: string) {
    if (this.isBusy) throw new Error('Finish compilation and PDF navigation before changing TeX executables.');
    this.executable = latexmk;
  }
  readonly timeoutMs: number;
  readonly tciLatexPath: string | undefined;
  constructor(projects: ProjectService, cache: string, latexmk = defaultLatexmk(), timeoutMs = 120000, tciLatexPath?: string) { this.projects = projects; this.cache = cache; this.executable = latexmk; this.timeoutMs = timeoutMs; this.tciLatexPath = tciLatexPath; }
  private async prepareTexCache(base = this.cache) {
    const parent = await captureBuildDirectory(path.dirname(path.resolve(base)));
    const cache = await privateDirectory(parent.path, path.basename(base));
    const texCache = await privateDirectory(cache, 'texmf-cache');
    await privateDirectory(texCache, 'home');
    await privateDirectory(texCache, 'tmp');
    return texCache;
  }
  private async prepareInputs(projectId: string, text: string, selectedPaths?: string[], limits?: BuildInputLimits,
    signal = new AbortController().signal, resolvedStandardInputs?: Set<string>): Promise<BuildInputPlan> {
    const project = this.projects.get(projectId);
    const expectedIdentity = await this.projects.assertDirectory(projectId);
    const known = new Map<string, Promise<boolean>>();
    const prepareLookup = async () => {
      // Planning may stop before a build is accepted. Keep its lookup profile
      // separate so a rejected plan never creates a manuscript build directory.
      const cache = await this.prepareTexCache(this.cache + '-lookup'), env = compilerEnvironment(this.latexmk, cache);
      return { env, roots: await toolchainPaths(this.latexmk, env, signal), cwd: cache };
    };
    let toolchain: ReturnType<typeof prepareLookup> | undefined;
    const standardFileExists = async (name: string) => {
      if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u.test(name)) return false;
      if (!known.has(name)) {
        if (known.size >= 256) return false;
        known.set(name, (async () => {
          if (name.toLowerCase() === 'tcilatex.tex' && this.tciLatexPath) {
            try { const stat = await fs.lstat(this.tciLatexPath); if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8_000_000) return true; } catch {}
          }
          toolchain ??= prepareLookup();
          const { env, roots, cwd } = await toolchain;
          const lookup = texLookup(this.latexmk, name);
          let found: string;
          try {
            const result = await execute(lookup.file, lookup.args, { env, cwd, signal, timeout: 5000, windowsHide: true, maxBuffer: 16_000 });
            found = result.stdout.trim();
          } catch (error) {
            if (signal.aborted) throw new Error('Compilation cancelled.');
            const failure = error as { code?: string | number; stderr?: string; stdout?: string };
            if (failure.code === 1 && !failure.stderr?.trim() && !failure.stdout?.trim()) return false;
            throw new Error(`TeX file lookup for ${name} failed (${path.basename(lookup.file)}, ${failure.code ?? 'no exit code'}).`);
          }
          if (!found) return false;
          const actual = await fs.realpath(path.resolve(cwd, found));
          if (!roots.files.includes(actual) && !roots.directories.some(directory => within(directory, actual))) {
            throw new Error(`TeX found ${name} outside the verified installation directories.`);
          }
          resolvedStandardInputs?.add(actual);
          return true;
        })());
      }
      return known.get(name)!;
    };
    return planBuildInputs({ rootDir: path.dirname(project.path), rootName: project.name, text, selectedPaths, limits, signal, standardFileExists, expectedIdentity });
  }
  async planInputs(projectId: string, text: string, selectedPaths?: string[], limits?: BuildInputLimits): Promise<BuildInputPlan> {
    if (this.busy) throw new Error('Finish compilation before preparing a file selection.');
    if (text.length > 2_000_000) throw new Error('Source exceeds the supported size.');
    this.cancelValidations();
    this.busy = true; this.cancelled = false; this.preparation = new AbortController();
    try {
      await this.projects.assertUnchanged(projectId);
      return await this.prepareInputs(projectId, text, selectedPaths, limits, this.preparation.signal);
    } finally { this.preparation = null; this.busy = false; this.stopped.splice(0).forEach(resolve => resolve()); }
  }
  async compile(projectId: string, text: string, engine: Engine, selectedPaths?: string[], limits?: BuildInputLimits, purpose: 'paper' | 'proposal' | 'comparison' = 'paper'): Promise<Build> {
    if (this.busy) throw new Error('A compilation is already running.');
    if (text.length > 2000000) throw new Error('Source exceeds the supported size.');
    this.cancelValidations();
    this.busy = true;
    this.cancelled = false;
    this.preparation = new AbortController();
    let storage: BuildRecordWriter | undefined;
    let luaFonts: Awaited<ReturnType<typeof prepareMiKTeXLuaFonts>> | undefined;
    try {
      const project = this.projects.get(projectId);
      await this.projects.assertUnchanged(projectId);
      const expectedIdentity = await this.projects.assertDirectory(projectId);
      const preparationStarted = Date.now();
      const luaPackageInputs = engine === 'lualatex' && isMiKTeX(this.latexmk) ? new Set<string>() : undefined;
      const plan = await this.prepareInputs(projectId, text, selectedPaths, limits, this.preparation.signal, luaPackageInputs);
      if (plan.status === 'needs-selection') {
        return { purpose, id: randomUUID(), engine, success: false, clean: false, dependenciesVerified: false, sourceHash: digest(text),
          diagnostics: [{ severity: 'error', message: plan.reason }, ...plan.issues.map(message => ({ severity: 'warning' as const, message }))],
          log: [plan.reason, ...plan.issues].join('\n'), elapsedMs: Date.now() - preparationStarted, inputPreparation: plan };
      }
      const id = randomUUID(), directory = path.join(this.cache, id);
      storage = await createBuildRecord(this.cache, id, project.path, text);
      const inputs: Input[] = [];
      const rootDir = path.dirname(project.path);
      let copiedBytes = 0;
      for (const input of plan.files) {
        if (this.cancelled) throw new Error('Compilation cancelled.');
        const rel = input.relative;
        const bytes = rel === project.name ? Buffer.from(text) : await readBuildInput(rootDir, rel, plan.limits.maxBytes, expectedIdentity);
        copiedBytes += bytes.length;
        if (bytes.length !== input.size || input.hash && digest(bytes) !== input.hash) throw new Error(`Build input changed after dependency planning: ${rel}. Compile again.`);
        if (copiedBytes > plan.limits.maxBytes) throw new Error('Build inputs grew beyond the approved size limit. Compile again.');
        const target = path.join(directory, rel);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await fs.writeFile(target, bytes, { mode: 0o600, flag: 'wx' });
        inputs.push({ relative: rel, hash: digest(bytes) });
      }
      if (this.cancelled) throw new Error('Compilation cancelled.');
      await this.projects.assertDirectory(projectId);
      if (!inputs.some(i => i.relative === project.name)) throw new Error('The root source was not included in the snapshot.');
      const preparedInputs = await prepareBitmapGraphics(directory, plan.bitmapGraphics ?? [], this.preparation.signal, plan.limits.maxBytes - copiedBytes);
      const snapshotInputs = new Map(inputs.map(input => [input.relative, input]));
      for (const input of preparedInputs) snapshotInputs.set(input.relative, input);
      // SWP 5.5 support belongs only in the build snapshot. A paper's own
      // root-level copy always wins, including case variants on macOS.
      let tciSupport: Record['tciSupport'];
      if (this.tciLatexPath && !inputs.some(i => i.relative.toLowerCase() === 'tcilatex.tex')) {
        const bytes = await readRegularFile(this.tciLatexPath, 8000000);
        await fs.writeFile(path.join(directory, 'tcilatex.tex'), bytes, { flag: 'wx', mode: 0o600 });
        tciSupport = { path: this.tciLatexPath, hash: digest(bytes) };
      }
      if (this.cancelled) throw new Error('Compilation cancelled.');
      const flags = { pdflatex: '-pdf', lualatex: '-lualatex', xelatex: '-xelatex' };
      const args = ['-norc', flags[engine], '-synctex=1', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-latexoption=-recorder', '-latexoption=-no-shell-escape', './' + project.name];
      const started = Date.now();
      const preparedImages = new Set((plan.bitmapGraphics ?? []).map(image => image.input)).size;
      let output = preparedImages ? `Prepared ${preparedImages} BMP image(s) as PNG in the temporary build. Original source and images unchanged.\n` : '';
      const texCache = await this.prepareTexCache();
      const env = compilerEnvironment(this.latexmk, texCache);
      // Compatibility for older LuaTeX; openin_any has no effect in TeX Live 2026.
      // These flags are not an OS sandbox or a filesystem-read boundary.
      env.openin_any = engine === 'lualatex' && !isMiKTeX(this.latexmk) ? 'r' : 'p';
      const toolchain: Toolchain = await toolchainPaths(this.latexmk, env, this.preparation.signal).catch(() => ({ directories: [], files: [] }));
      if (this.cancelled) throw new Error('Compilation cancelled.');
      await this.projects.assertDirectory(projectId);
      await assertBuildRecord(storage);
      const cwd = directory, buildDirectory = storage.output;
      let cancelled = false, timedOut = false, stopStage: (() => void) | undefined;
      const capture = (chunk: string) => { output = (output + chunk).slice(-200000); };
      const cancel = () => { cancelled = true; stopStage?.(); };
      const run = async (executable: string, engineArgs: string[], stageDirectory = cwd, stageEnv = env, onOutput?: (chunk: string) => void) => {
        if (cancelled || this.cancelled) return null;
        const owned = process.platform === 'win32' ? startOwnedProcess(executable, engineArgs, stageDirectory, stageEnv) : undefined;
        const child = owned ?? spawn(executable, engineArgs, { cwd: stageDirectory, detached: true, shell: false, env: stageEnv, stdio: ['ignore', 'pipe', 'pipe'] });
        owned?.stdin.end();
        let shutdown: Promise<void> | undefined, shutdownError: unknown;
        stopStage = () => {
          stopStage = undefined;
          if (owned) shutdown = stopOwnedProcess(owned).catch(error => { shutdownError = error; });
          else this.terminate(child);
        };
        child.stdout!.setEncoding('utf8'); child.stderr!.setEncoding('utf8');
        child.stdout!.on('data', capture); child.stderr!.on('data', capture);
        if (onOutput) { child.stdout!.on('data', onOutput); child.stderr!.on('data', onOutput); }
        let code: number | null;
        try { code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
        finally {
          stopStage = undefined;
          if (owned) await shutdown;
          else this.terminateDescendants(child);
        }
        if (shutdownError) throw shutdownError;
        if (owned && code === 0x4d450001) throw new Error('Windows could not confirm the compiler job exited cleanly.');
        return code;
      };
      this.running = { cancel };
      const watchdog = setTimeout(() => { timedOut = true; cancel(); }, this.timeoutMs);
      let code: number | null, direct: Awaited<ReturnType<typeof runMiKTeXPasses>> | undefined;
      try {
        if (isMiKTeX(this.latexmk)) {
          try {
            const format = await prepareMiKTeXFormat(engine, this.latexmk, env, (file, flags, dir, childEnv) => {
              capture('\nPreparing the private MiKTeX ' + engine + ' format.\n');
              return run(file, flags, dir, childEnv);
            }, this.preparation!.signal);
            let installedSettings: NodeJS.ProcessEnv = { ...env, MIKTEX_USERINSTALL: format.install };
            if (engine === 'pdflatex') {
              installedSettings = await prepareMiKTeXPdfFontMap(this.latexmk, installedSettings, format.root, (file, flags, dir, childEnv) => {
                capture('\nPreparing the private pdfTeX font map.\n');
                return run(file, flags, dir, childEnv);
              }, this.preparation!.signal);
            }
            if (engine === 'lualatex') {
              capture('\nPreparing the private LuaLaTeX font index.\n');
              luaFonts = await prepareMiKTeXLuaFonts(this.latexmk, installedSettings, buildDirectory, this.preparation.signal,
                run, { resolvedInputs: Array.from(luaPackageInputs ?? []) });
            }
            const engineEnv = pinnedMiKTeXEnvironment(engine, luaFonts?.env ?? installedSettings, format.root);
            const formatWitness = engine === 'lualatex' ? await prepareLuaFormatWitness(format.file, engineEnv) : undefined;
            direct = await runMiKTeXPasses({ engine, format: format.file, source: project.name, directory,
              copied: new Set([...snapshotInputs.keys()].map(name => path.normalize(name))),
              run: async (tool, stageArgs) => {
                capture('\nMiKTeX ' + tool + '\n');
                if (tool === 'lualatex' && luaFonts && formatWitness) {
                  const luaArgs = [...luaFonts.includes, ...stageArgs];
                  return formatWitness.run(async passEnv => {
                    await verifyMiKTeXFormat(engine, this.latexmk, format.file, cwd, passEnv, this.preparation!.signal);
                    return runLuaFontStage('manuscript engine', onOutput => run(texUtility(this.latexmk, tool), luaArgs, cwd, passEnv, onOutput));
                  });
                }
                if (tool !== 'bibtex') await verifyMiKTeXFormat(engine, this.latexmk, format.file, cwd, engineEnv, this.preparation!.signal);
                return run(texUtility(this.latexmk, tool), stageArgs, cwd, tool === 'bibtex' ? env : engineEnv);
              },
              read: (name, limit) => readBuildFile(buildDirectory, name, limit),
              findStyle: async name => {
                try {
                  const lookup = texLookup(this.latexmk, name);
                  const { stdout } = await execute(lookup.file, lookup.args, { cwd, env, signal: this.preparation!.signal, timeout: 5000, windowsHide: true, maxBuffer: 16000 });
                  const file = await fs.realpath(stdout.trim());
                  return toolchain.files.includes(file) || toolchain.directories.some(root => within(root, file)) ? file : null;
                } catch { return null; }
              } });
          } catch (error) {
            direct = { code: 1, reason: error instanceof Error ? error.message : String(error), extraInputs: [] };
          }
          code = direct.code;
          if (direct.reason) capture('\n' + direct.reason + '\n');
        } else code = await run(this.latexmk, args);
      } finally { clearTimeout(watchdog); this.running = null; }
      await storage.writeLog(output);
      const stem = project.name.replace(/\.(?:tex|txt)$/i, ''), pdf = path.join(directory, stem + '.pdf');
      let pdfHash: string | undefined;
      try { const data = await readBuildFile(storage.output, stem + '.pdf', 100000000); if (data.subarray(0, 5).toString() === '%PDF-') pdfHash = digest(data); } catch {}
      let log = output, logReadable = true;
      try { log = (await readBuildFile(storage.output, stem + '.log', 8000000)).toString('utf8'); }
      catch { logReadable = false; }
      const { diagnostics, blockingWarnings } = classifyBuildLog(log);
      if (direct?.reason) diagnostics.unshift({ severity: 'error', message: direct.reason });
      if (!logReadable) diagnostics.unshift({ severity: 'warning', message: 'The complete compiler log could not be checked within the 8 MB regular-file limit.' });
      let dependenciesVerified = false, external: RecordedInput[] = [];
      try {
        const recorded = await recordedInputs(directory, stem, toolchain, texCache, storage.output, directory, direct?.extraInputs);
        external = recorded.external;
        if (luaFonts) external.push(...await luaFonts.verifiedInputs());
        if (recorded.unsupported.length) throw new Error('Unsupported external input: ' + recorded.unsupported.slice(0, 8).join(', ') + '. Copy manuscript resources into the paper folder and use relative paths.');
        for (const input of [...snapshotInputs.values()].filter(i => !i.relative.endsWith('.bbl'))) {
          if (digest(await readBuildFile(storage.output, input.relative, 200 * 1024 * 1024)) !== input.hash) throw new Error(`Compilation changed the copied input ${input.relative}.`);
        }
        dependenciesVerified = plan.unresolvedIssues.length === 0;
        if (plan.unresolvedIssues.length) diagnostics.unshift({ severity: 'warning', message: 'This explicitly selected preview has unresolved dependency commands. Its inputs cannot support checked acceptance. ' + plan.unresolvedIssues.slice(0, 3).join(' ') });
      } catch (error) { diagnostics.unshift({ severity: 'warning', message: `PDF dependencies are not verified. ${String(error)}` }); }
      if (cancelled || this.cancelled) diagnostics.unshift({ severity: 'error', message: timedOut ? 'Compilation exceeded its time limit and was stopped. Check the engine and build log.' : 'Compilation cancelled.' });
      const success = code === 0 && !!pdfHash && !cancelled && !this.cancelled;
      if (!success && !diagnostics.some(d => d.severity === 'error')) diagnostics.push({ severity: 'error', message: 'LaTeX did not produce a successful PDF. See the build log.' });
      const build: Build = { purpose, id, engine, success, clean: success && !blockingWarnings && dependenciesVerified && logReadable, dependenciesVerified, sourceHash: digest(text), diagnostics: diagnostics.slice(0, 50), log: output.slice(-30000), elapsedMs: Date.now() - started,
        inputSelection: { mode: plan.mode, fileCount: plan.files.length, totalBytes: plan.totalBytes, ...(plan.unresolvedIssues.length ? { unresolvedIssues: plan.unresolvedIssues } : {}) } };
      await assertBuildRecord(storage);
      this.records.set(id, { build, projectId, text, inputs, preparedInputs, preparedSourceHash: snapshotInputs.get(project.name)!.hash, directory, output: storage.output, pdf, pdfHash, tciSupport, external, selectedPaths: selectedPaths ? plan.files.map(file => file.relative) : undefined, limits });
      // This optional snapshot is only for reopening the reader. Failure does
      // not turn a valid compilation into a failed source edit.
      if (success && purpose === 'paper') try { await rememberPdf(storage, build, pdfHash); }
      catch { build.diagnostics.push({ severity: 'warning', message: 'This PDF could not be retained for workspace restoration. It remains available in this session.' }); }
      return build;
    } finally {
      try { try { await luaFonts?.close(); } finally { await storage?.close(); } }
      finally { this.preparation = null; this.busy = false; this.stopped.splice(0).forEach(resolve => resolve()); }
    }
  }
  private terminate(child: ChildProcess) {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    const timer = setTimeout(() => this.terminateDescendants(child), 1500); timer.unref();
  }
  private terminateDescendants(child: ChildProcess) {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
  private cancelValidations() { for (const value of this.validations.values()) value.controller.abort(); }
  cancel() { this.cancelValidations(); this.cancelled = true; this.preparation?.abort(); this.running?.cancel(); }
  async stop() { this.cancel(); for (const controller of this.navigation.keys()) controller.abort(); await Promise.allSettled([...this.navigation.values(), ...[...this.validations.values()].map(value => value.task)]); if (this.busy) await new Promise<void>(resolve => this.stopped.push(resolve)); }
  async validate(projectId: string, buildId: string, text: string) {
    return this.records.get(buildId)?.build.purpose !== 'comparison' && (await this.inspect(projectId, buildId, text)).status === 'valid';
  }
  inspect(projectId: string, buildId: string, text: string): Promise<BuildValidation> {
    if (this.busy) return Promise.resolve({ status: 'deferred' });
    const key = `${projectId}:${buildId}:${digest(text)}`;
    const existing = this.validations.get(key);
    if (existing && !existing.controller.signal.aborted) return existing.task;
    if (this.validations.size >= 4) return Promise.resolve({ status: 'deferred' });
    const controller = new AbortController();
    const task = this.inspectInputs(projectId, buildId, text, controller.signal)
      .finally(() => { if (this.validations.get(key)?.task === task) this.validations.delete(key); });
    this.validations.set(key, { controller, task });
    return task;
  }
  private async inspectInputs(projectId: string, buildId: string, text: string, signal: AbortSignal): Promise<BuildValidation> {
    const record = this.records.get(buildId);
    if (!record || record.restored || record.projectId !== projectId || !record.build.success || !record.build.dependenciesVerified) return { status: 'unavailable' };
    if (record.text !== text) return { status: 'changed' };
    const stopped = () => { if (signal.aborted) throw new Error('Validation deferred.'); };
    try {
      await this.pdf(buildId); stopped();
      const project = this.projects.get(projectId);
      await this.projects.assertUnchanged(projectId); stopped();
      const expectedIdentity = await this.projects.assertDirectory(projectId); stopped();
      if (record.tciSupport && digest(await readRegularFile(record.tciSupport.path, 8000000)) !== record.tciSupport.hash) return { status: 'changed' };
      for (const input of record.external) { stopped(); if (digest(await readRegularFile(input.path, 64000000)) !== input.hash) return { status: 'changed' }; }
      for (const input of record.preparedInputs ?? []) { stopped(); if (digest(await readBuildFile(record.output, input.relative, 200_000_000)) !== input.hash) return { status: 'changed' }; }
      const plan = await this.prepareInputs(projectId, text, record.selectedPaths, record.limits, signal); stopped();
      if (plan.status !== 'ready' || plan.unresolvedIssues.length) return { status: 'changed' };
      if (JSON.stringify(plan.files.map(file => file.relative)) !== JSON.stringify(record.inputs.map(input => input.relative))) return { status: 'changed' };
      for (const input of record.inputs) {
        stopped();
        const hash = input.relative === project.name ? digest(text) : digest(await readBuildInput(path.dirname(project.path), input.relative, 200_000_000, expectedIdentity));
        if (hash !== input.hash) return { status: 'changed' };
      }
      stopped();
      return { status: 'valid' };
    } catch { return { status: signal.aborted ? 'deferred' : 'unavailable' }; }
  }
  async pdf(buildId: string) {
    const record = this.records.get(buildId);
    if (!record?.build.success || record.projectId !== this.projects.current?.id || !record.pdfHash) throw new Error('That successful PDF is no longer available. Compile again.');
    const bytes = await readBuildFile(record.output, path.basename(record.pdf), 100000000);
    if (digest(bytes) !== record.pdfHash) throw new Error('The cached PDF changed. Compile again or refresh the comparison.');
    return new Uint8Array(bytes);
  }
  availablePdfs(projectId: string) {
    this.projects.get(projectId);
    return [...this.records.values()].filter(r => r.projectId === projectId && r.build.success).slice(-20).reverse().map(r => ({
      path: r.pdf, name: (r.build.purpose === 'comparison' ? 'Changes PDF' : r.build.purpose === 'proposal' ? 'Proposal preview' : 'Paper PDF') + ' · ' + r.build.id.slice(0,8)
    }));
  }
  async exportPdf(projectId: string, buildId: string) {
    const paper = this.projects.get(projectId), record = this.records.get(buildId);
    if (!record || record.projectId !== projectId || !record.build.success) throw new Error('This PDF is no longer available for this paper. Compile or refresh it again.');
    return { name: path.basename(paper.name, path.extname(paper.name)), bytes: await this.pdf(buildId), purpose: record.build.purpose ?? 'paper', sourceHash: record.build.sourceHash };
  }
  async restore(projectId: string, buildId: string) {
    const project = this.projects.get(projectId), snapshot = await restorePdf(this.cache, project.path, buildId);
    this.projects.get(projectId);
    this.records.set(buildId, { ...snapshot, projectId, inputs: [], external: [], restored: true });
    return { build: snapshot.build, text: snapshot.text };
  }
  locatePdf(input: PdfRequest): Promise<PdfLocation> {
    if (this.navigation.size >= 4) return Promise.resolve({ kind: 'unavailable', reason: 'A PDF position is still being located. Try again in a moment.' });
    const controller = new AbortController(), task = this.locateSnapshot(input, controller.signal);
    this.navigation.set(controller, task);
    return task.finally(() => this.navigation.delete(controller));
  }
  locateSource(input: SourceRequest): Promise<SourceLocation> {
    if (this.navigation.size >= 4) return Promise.resolve({ kind: 'unavailable', reason: 'A PDF position is still being located. Try again in a moment.' });
    const controller = new AbortController(), task = this.locateSourceSnapshot(input, controller.signal);
    this.navigation.set(controller, task);
    return task.finally(() => this.navigation.delete(controller));
  }
  private async locateSourceSnapshot(input: SourceRequest, signal: AbortSignal): Promise<SourceLocation> {
    const project = this.projects.get(input.projectId), record = this.records.get(input.buildId);
    if (!record || record.projectId !== project.id || !record.build.success)
      return { kind: 'compile', reason: 'Compile this draft to create a PDF with source positions.' };
    if (record.build.purpose === 'comparison')
      return { kind: 'unavailable', reason: 'Use a change marker to inspect comparison text. Source jumps use the ordinary PDF.' };
    if (!record.build.dependenciesVerified)
      return { kind: 'unavailable', reason: 'This PDF has unverified inputs. Resolve its build warnings before using source navigation.' };
    try {
      await this.pdf(input.buildId);
      const source = path.join(record.directory, project.name), stem = project.name.replace(/\.(?:tex|txt)$/i, '');
      if (digest(await readBuildFile(record.output, project.name, 8000000)) !== (record.preparedSourceHash ?? record.build.sourceHash)) throw new Error('The compiled source snapshot changed.');
      await readBuildFile(record.output, stem + '.synctex.gz', 32000000);
      const hit = await syncTexSource(texUtility(this.latexmk, 'synctex'), record.pdf, input, record.directory, signal, path.join(this.cache, 'texmf-cache'));
      if (!hit) return { kind: 'unavailable', reason: 'LaTeX provided no source position here. Try nearby typeset text.' };
      // Only the open root document is editable. Do not open a path from SyncTeX
      // or confuse an included file's line numbers with the current document.
      const exactRoot = record.syncTexInput
        ? path.resolve(path.dirname(record.syncTexInput), hit.input) === record.syncTexInput
        : await fs.realpath(path.resolve(record.directory, hit.input)) === await fs.realpath(source);
      if (!exactRoot)
        return { kind: 'unavailable', reason: 'This passage belongs to an included file. Open that file separately; navigation currently covers the open root source.' };
      const position = currentSourceLine(input.text, record.text, hit.line);
      return 'kind' in position ? position : { kind: 'mapped', buildId: input.buildId, ...position };
    } catch (error) {
      return { kind: 'unavailable', reason: 'The source position could not be read. Recompile, or check the local SyncTeX utility. ' + String(error).slice(0, 300) };
    }
  }
  private async locateSnapshot(input: PdfRequest, signal: AbortSignal): Promise<PdfLocation> {
    const project = this.projects.get(input.projectId), record = this.records.get(input.buildId);
    if (!record || record.projectId !== project.id || !record.build.success) return { kind: 'compile', reason: 'Compile this draft to create a PDF with source positions.' };
    if (!record.build.dependenciesVerified) return { kind: 'unavailable', reason: 'This PDF has unverified inputs. Resolve its build warnings before using source navigation.' };
    const position = compiledPosition(input.text, record.text, input.from, input.to);
    if ('kind' in position) return position;
    try {
      await this.pdf(input.buildId);
      const source = path.join(record.directory, project.name), stem = project.name.replace(/\.(?:tex|txt)$/i, '');
      if (digest(await readBuildFile(record.output, project.name, 8000000)) !== (record.preparedSourceHash ?? record.build.sourceHash)) throw new Error('The compiled source snapshot changed.');
      await readBuildFile(record.output, stem + '.synctex.gz', 32000000);
      const location = await syncTexLocation(texUtility(this.latexmk, 'synctex'), record.syncTexInput ?? source, record.pdf, position, record.directory, signal, path.join(this.cache, 'texmf-cache'));
      return location ? { kind: 'mapped', buildId: record.build.id, ...location } : { kind: 'unavailable', reason: 'LaTeX provided no visible PDF position for this line. Try nearby typeset text.' };
    } catch (error) {
      return { kind: 'unavailable', reason: 'The PDF position could not be read. Recompile, or check that the local SyncTeX utility is installed. ' + String(error).slice(0, 300) };
    }
  }
  async clearOldBuilds(keepIds: string[] = []) {
    const paper = this.projects.current?.path;
    if (!paper) throw new Error('Open a paper before clearing its older builds.');
    if (this.busy) throw new Error('Finish or stop compilation before clearing build files.');
    this.busy = true;
    try {
      const recent = [...this.records.values()].slice(-5).map(r => r.build.id);
      const latestGood = [...this.records.values()].reverse().find(r => r.build.success && (r.build.purpose ?? 'paper') === 'paper')?.build.id;
      const keep = new Set([...keepIds, ...recent, ...(latestGood ? [latestGood] : [])]);
      let removed = 0;
      for (const entry of await fs.readdir(this.cache, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name) || keep.has(entry.name)) continue;
        let storage;
        try {
          storage = await readBuildRecord(this.cache, entry.name);
          if (storage.marker.owner !== paper) continue;
        } catch { continue; } // Legacy, linked or unverified builds are preserved.
        await assertBuildRecord(storage);
        await fs.rm(storage.output.path, { recursive: true });
        // Do not revisit the now-removed job to verify the host directory.
        await assertBuildDirectory(storage.root.path, storage.root);
        await assertBuildDirectory(storage.records.path, storage.records);
        await fs.rm(storage.records.path, { recursive: true });
        this.records.delete(entry.name); removed++;
      }
      return { removed, retained: this.records.size };
    } finally { this.busy = false; this.stopped.splice(0).forEach(resolve => resolve()); }
  }
}
