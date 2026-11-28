import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { Build, BuildValidation, Engine, PdfRequest, PdfLocation, SourceRequest, SourceLocation } from '../shared/contracts.ts';
import { compiledPosition, syncTexLocation, syncTexSource, currentSourceLine } from './pdf-navigation.ts';
import type { ProjectService } from './project-service.ts';
import { digest, readRegularFile, privateDirectory } from './files.ts';
import { createBuildRecord, readBuildRecord, assertBuildRecord, readBuildFile, type BuildRecordWriter } from './build-records.ts';
import { classifyBuildLog } from './diagnostics.ts';
import { compilerEnvironment, toolchainPaths, recordedInputs, within, type RecordedInput } from './compile-inputs.ts';
import { rememberPdf, restorePdf } from './pdf-workspace-cache.ts';
import { planBuildInputs, readBuildInput, assertBuildDirectory, type BuildDirectoryIdentity, type BuildInputLimits, type BuildInputPlan } from './build-input-plan.ts';
import { prepareBitmapGraphics } from './bitmap-graphics.ts';

type Input = { relative: string; hash: string };
type Record = { build: Build; projectId: string; text: string; inputs: Input[]; preparedInputs?: Input[]; preparedSourceHash?: string; directory: string; output: BuildDirectoryIdentity; pdf: string; pdfHash?: string; external: RecordedInput[]; tciSupport?: { path: string; hash: string }; restored?: boolean; selectedPaths?: string[]; limits?: BuildInputLimits };
const execute = promisify(execFile);
export class CompileService {
  private running: { child: ChildProcess; cancelled: boolean } | null = null;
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
  constructor(projects: ProjectService, cache: string, latexmk = '/Library/TeX/texbin/latexmk', timeoutMs = 120000, tciLatexPath?: string) { this.projects = projects; this.cache = cache; this.executable = latexmk; this.timeoutMs = timeoutMs; this.tciLatexPath = tciLatexPath; }
  private async prepareInputs(projectId: string, text: string, selectedPaths?: string[], limits?: BuildInputLimits, signal = new AbortController().signal): Promise<BuildInputPlan> {
    const project = this.projects.get(projectId), texCache = path.join(this.cache, 'texmf-cache');
    const expectedIdentity = await this.projects.assertDirectory(projectId);
    const env = compilerEnvironment(this.latexmk, texCache), known = new Map<string, Promise<boolean>>();
    let toolchain: ReturnType<typeof toolchainPaths> | undefined;
    const standardFileExists = async (name: string) => {
      if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u.test(name)) return false;
      if (!known.has(name)) {
        if (known.size >= 256) return false;
        known.set(name, (async () => {
          if (name.toLowerCase() === 'tcilatex.tex' && this.tciLatexPath) {
            try { const stat = await fs.lstat(this.tciLatexPath); if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8_000_000) return true; } catch {}
          }
          try {
            toolchain ??= toolchainPaths(this.latexmk, env, signal);
            const roots = await toolchain;
            const result = await execute(path.join(path.dirname(this.latexmk), 'kpsewhich'), [name], { env, signal, timeout: 5000, maxBuffer: 16_000 });
            const actual = await fs.realpath(result.stdout.trim());
            return roots.files.includes(actual) || roots.directories.some(directory => within(directory, actual));
          } catch { if (signal.aborted) throw new Error('Compilation cancelled.'); return false; }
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
    try {
      const project = this.projects.get(projectId);
      await this.projects.assertUnchanged(projectId);
      const expectedIdentity = await this.projects.assertDirectory(projectId);
      const preparationStarted = Date.now();
      const plan = await this.prepareInputs(projectId, text, selectedPaths, limits, this.preparation.signal);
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
      const texCache = path.join(this.cache, 'texmf-cache');
      await privateDirectory(this.cache, 'texmf-cache');
      await privateDirectory(texCache, 'home'); await privateDirectory(texCache, 'tmp');
      const env = compilerEnvironment(this.latexmk, texCache);
      // Compatibility for older LuaTeX; openin_any has no effect in TeX Live 2026.
      // These flags are not an OS sandbox or a filesystem-read boundary.
      env.openin_any = engine === 'lualatex' ? 'r' : 'p';
      const toolchain = await toolchainPaths(this.latexmk, env, this.preparation.signal).catch(() => ({ directories: [], files: [] }));
      if (this.cancelled) throw new Error('Compilation cancelled.');
      await this.projects.assertDirectory(projectId);
      await assertBuildRecord(storage);
      const child = spawn(this.latexmk, args, { cwd: directory, shell: false, detached: process.platform !== 'win32', env, stdio: ['ignore', 'pipe', 'pipe'] });
      const running = { child, cancelled: false, timedOut: false }; this.running = running;
      // Decode streams incrementally: a Unicode character can span two output chunks.
      child.stdout!.setEncoding('utf8'); child.stderr!.setEncoding('utf8');
      const capture = (chunk: string) => { output = (output + chunk).slice(-200000); };
      child.stdout!.on('data', capture); child.stderr!.on('data', capture);
      const watchdog = setTimeout(() => { running.cancelled = true; running.timedOut = true; this.terminate(child); }, this.timeoutMs);
      let code: number | null;
      try { code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
      finally { clearTimeout(watchdog); this.running = null; this.terminateDescendants(child); }
      await storage.writeLog(output);
      const stem = project.name.replace(/\.(?:tex|txt)$/i, ''), pdf = path.join(directory, stem + '.pdf');
      let pdfHash: string | undefined;
      try { const data = await readBuildFile(storage.output, stem + '.pdf', 100000000); if (data.subarray(0, 5).toString() === '%PDF-') pdfHash = digest(data); } catch {}
      let log = output, logReadable = true;
      try { log = (await readBuildFile(storage.output, stem + '.log', 8000000)).toString('utf8'); }
      catch { logReadable = false; }
      const { diagnostics, blockingWarnings } = classifyBuildLog(log);
      if (!logReadable) diagnostics.unshift({ severity: 'warning', message: 'The complete compiler log could not be checked within the 8 MB regular-file limit.' });
      let dependenciesVerified = false, external: RecordedInput[] = [];
      try {
        const recorded = await recordedInputs(directory, stem, toolchain, texCache, storage.output);
        external = recorded.external;
        if (recorded.unsupported.length) throw new Error('Unsupported external input: ' + recorded.unsupported.slice(0, 8).join(', ') + '. Copy manuscript resources into the paper folder and use relative paths.');
        for (const input of [...snapshotInputs.values()].filter(i => !i.relative.endsWith('.bbl'))) {
          if (digest(await readBuildFile(storage.output, input.relative, 200 * 1024 * 1024)) !== input.hash) throw new Error(`Compilation changed the copied input ${input.relative}.`);
        }
        dependenciesVerified = plan.unresolvedIssues.length === 0;
        if (plan.unresolvedIssues.length) diagnostics.unshift({ severity: 'warning', message: 'This explicitly selected preview has unresolved dependency commands. Its inputs cannot support checked acceptance. ' + plan.unresolvedIssues.slice(0, 3).join(' ') });
      } catch (error) { diagnostics.unshift({ severity: 'warning', message: `PDF dependencies are not verified. ${String(error)}` }); }
      if (running.cancelled || this.cancelled) diagnostics.unshift({ severity: 'error', message: running.timedOut ? 'Compilation exceeded its time limit and was stopped. Check the engine and build log.' : 'Compilation cancelled.' });
      const success = code === 0 && !!pdfHash && !running.cancelled && !this.cancelled;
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
      try { await storage?.close(); }
      finally { this.preparation = null; this.busy = false; this.stopped.splice(0).forEach(resolve => resolve()); }
    }
  }
  private terminate(child: ChildProcess) {
    if (!child.pid) return;
    try { process.platform === 'win32' ? child.kill('SIGTERM') : process.kill(-child.pid, 'SIGTERM'); } catch {}
    const timer = setTimeout(() => this.terminateDescendants(child), 1500); timer.unref();
  }
  private terminateDescendants(child: ChildProcess) {
    if (!child.pid || process.platform === 'win32') return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
  private cancelValidations() { for (const value of this.validations.values()) value.controller.abort(); }
  cancel() { this.cancelValidations(); this.cancelled = true; this.preparation?.abort(); if (this.running) { this.running.cancelled = true; this.terminate(this.running.child); } }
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
      const hit = await syncTexSource(path.join(path.dirname(this.latexmk), 'synctex'), record.pdf, input, record.directory, signal);
      if (!hit) return { kind: 'unavailable', reason: 'LaTeX provided no source position here. Try nearby typeset text.' };
      // Only the open root document is editable. Do not open a path from SyncTeX
      // or confuse an included file's line numbers with the current document.
      if (await fs.realpath(path.resolve(record.directory, hit.input)) !== await fs.realpath(source))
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
      const location = await syncTexLocation(path.join(path.dirname(this.latexmk), 'synctex'), source, record.pdf, position, record.directory, signal);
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
