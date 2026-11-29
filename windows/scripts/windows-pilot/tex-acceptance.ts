// Bundle with esbuild beside the shipping desktop main process and its helpers.
// All acceptance actions use the same project, compile, navigation, proposal
// and Changes PDF code as the editor. No Codex calls are made.
import fs from 'node:fs/promises';
import { AttachmentService } from '../../src/main/attachment-service.ts';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ProjectService } from '../../src/main/project-service.ts';
import { CompileService } from '../../src/main/compile-service.ts';
import { buildRecordsRoot, readBuildFile } from '../../src/main/build-records.ts';
import { captureBuildDirectory } from '../../src/main/build-input-plan.ts';
import { prepareRuntimeStorage } from '../../src/main/runtime-storage.ts';
import { minimalEnvironment } from './pilot-env.cjs';
import { ToolSettingsService } from '../../src/main/tool-settings.ts';
import { ChangesPdfService } from '../../src/main/changes-pdf.ts';
import { readComparisonMarkers } from '../../src/main/comparison-markers.ts';
import { compilerEnvironment, flsInputs, within } from '../../src/main/compile-inputs.ts';
import { layoutPdfPages, pdfDocumentHeight, pdfPositionAtScroll, pdfScrollPosition } from '../../src/renderer/pdf-reader.ts';
import { discoverWindowsMiKTeX, isMiKTeX, miktexProfilePaths, texLookup } from '../../src/main/tex-toolchain.ts';
import { windowsTexRegistration } from '../../src/main/windows-tex-registry.ts';
import { restorePdf } from '../../src/main/pdf-workspace-cache.ts';
import { digest } from '../../src/main/files.ts';
import { commentSchema, type Build } from '../../src/shared/contracts.ts';
import { proposalPreview } from '../../src/shared/proposal-preview.ts';
import { sampleBitmap, article, bibliography, anchor, proposal, deck, interrupt, unicodeArticle, unicodeLine } from './tex-fixtures.ts';
import { windowsTexHints } from './tex-discovery.ts';
import { recordedLuaUnicodeModules } from './lua-unicode-evidence.ts';
import { coldXeFormatEvidence, texPilotCaseFailure, texPilotDiagnostic } from './tex-pilot-diagnostic.ts';

const execute = promisify(execFile);
const modulePath = path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs');
function check(v: unknown, code: string): asserts v { if (!v) throw Object.assign(new Error(code), { check: code }); }
const exists = (file: string) => fs.stat(file).then(s => s.isFile(), () => false);
const commonCases = ['compile-article', 'bibliography', 'synctex-both-directions', 'proposal-pdf', 'changes-pdf', 'beamer-bmp', 'cancel-and-last-good', 'native-pdf-viewer'];
const packageCases = ['changes-pdf', 'beamer-bmp', 'native-pdf-viewer'];
const headless = process.argv[2] === '--miktex-headless';
const luaOnly = headless && process.argv[3] === '--lua-only';
const headlessCases = ['compile-article','bibliography','synctex-both-directions','proposal-pdf','changes-pdf',
  'beamer-bmp','cancel-and-last-good','pdf-attachment','xelatex-unicode','lualatex-unicode',
  'representative-paper','representative-swp-deck'];
const executable = (bin: string, tool: string) => path.join(bin, tool + (process.platform === 'win32' ? '.exe' : ''));
const plain = article.replace('A distinct second page cites the synthetic note~\\cite{pilot}.','A distinct second page validates navigation.')
  .replace('\\bibliographystyle{plain}\n\\bibliography{references}\n','');
type Details = Record<string, unknown>;
type Case = { name: string; status: string; elapsedMs?: number; evidence?: Details; reason?: string; missing?: string[] };

async function privateFormatHash(directory: string, engine: 'pdflatex'|'xelatex'|'lualatex') {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const matches: string[] = [];
  const formatEngine = { pdflatex:'pdftex', xelatex:'xetex', lualatex:'luahbtex' }[engine];
  for (const entry of entries.filter(item => item.isDirectory())) {
    const file = path.join(directory, entry.name, 'miktex', 'data', 'le', formatEngine, engine + '.fmt');
    if (await exists(file)) matches.push(file);
  }
  check(matches.length <= 1, engine + '-private-format-ambiguous');
  if (!matches.length) return null;
  const bytes = await fs.readFile(matches[0]);
  check(bytes.length > 0, engine + '-empty-private-format');
  return digest(bytes);
}

async function withPdf<T>(bytes: Uint8Array, action: (pdf: any, api: any) => Promise<T>) {
  const api = await import(pathToFileURL(modulePath).href);
  const task = api.getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true, useSystemFonts: false,
    disableFontFace: true, useWorkerFetch: false, useWasm: false, enableXfa: false, isEvalSupported: false });
  try { return await action(await task.promise, api); } finally { await task.destroy(); }
}
async function pageText(pdf: any, index: number) {
  const page = await pdf.getPage(index), content = await page.getTextContent();
  return content.items.map((item: any) => item.str || '').join(' ').replace(/\s+/g, ' ');
}

// Reuse the guest's measured viewer dimensions with the pages produced in this run.
// Chromium exposes integral scroll extents; clamp each jump as the viewport does.
async function fitPageNavigation(pdf: any) {
  const width = 500, height = 767, padding = 20 + 76;
  const sizes = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    const { width, height } = (await pdf.getPage(page)).getViewport({ scale: 1 });
    sizes.push({ width, height });
  }
  const pages = layoutPdfPages(sizes, width, 1, height - 40);
  const maxScroll = Math.max(0, Math.round(pdfDocumentHeight(pages, height - padding) + padding) - height);
  const requested = [...pages.map(p => p.page), ...pages.slice(0, -1).reverse().map(p => p.page)];
  const observed = requested.map(page => {
    const jump = pdfScrollPosition(pages, { page, zoom: 1, fit: 'page', flow: true }, height, padding);
    const top = Math.min(maxScroll, Math.max(0, Math.round(jump)));
    return pdfPositionAtScroll(pages, top, 0, 0, 1, 'page').page;
  });
  check(requested.every((page, i) => observed[i] === page), 'fit-page-navigation-mismatch');
  return { contentWidth:width, viewportHeight:height, pageSequence:observed };
}

async function paperFontEvidence(builds: string, entry: string, build: Build) {
  const folder = path.join(builds, build.id);
  const directory = await captureBuildDirectory(folder);
  const recorder = await readBuildFile(directory, 'main.fls', 8_000_000);
  const engineLog = await readBuildFile(directory, 'main.log', 8_000_000);
  const files = [...flsInputs(recorder.toString('utf8'), folder)];
  const profile = miktexProfilePaths(entry, path.join(builds, 'texmf-cache', 'home'));
  // MiKTeX appends helper launches across all passes here, including any first
  // pass that would have disappeared from the final manuscript transcript.
  const nativeLog = await exists(path.join(profile.MIKTEX_LOG_DIR, 'pdflatex.log'))
    ? await readBuildFile(await captureBuildDirectory(profile.MIKTEX_LOG_DIR), 'pdflatex.log', 8_000_000) : undefined;
  const pdftexMaps = files.filter(file => path.basename(file).toLowerCase() === 'pdftex.map');
  const formats = path.join(profile.MIKTEX_USERDATA, 'formats');
  return {
    privatePdftexMapUsed:pdftexMaps.some(file => within(path.join(builds, 'texmf-cache'), file)),
    preparedFormatMapUsed:pdftexMaps.some(file => within(formats, file)),
    distributionPdftexMapUsed:pdftexMaps.some(file => within(profile.MIKTEX_USERROOTS, file)),
    type1LatinModernFonts:files.map(file => path.basename(file)).filter(name => /^lm.*\.pfb$/i.test(name)).sort(),
    bitmapFontCount:files.filter(file => /\.(?:\d+)?pk$/i.test(file)).length,
    nativePdftexLogRead:!!nativeLog,
    makePkReported:/\bmiktex-makepk\b/i.test([build.log, engineLog, nativeLog].join('\n'))
  };
}
async function figurePixels(pdf: any, api: any, pageNumber = 1) {
  const page = await pdf.getPage(pageNumber), ops = await page.getOperatorList();
  for (let i = 0; i < ops.fnArray.length; i++) {
    const op = ops.fnArray[i], [operand] = ops.argsArray[i] || [];
    let image;
    if (op === api.OPS.paintInlineImageXObject) image = operand;
    else if (op === api.OPS.paintImageXObject) {
      const store = operand.startsWith('g_') ? page.commonObjs : page.objs;
      image = await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Image object unavailable')), 5000);
        store.get(operand, (value: unknown) => { clearTimeout(timer); resolve(value); });
      });
    }
    if (image?.width !== 8 || image.height !== 4 || !image.data) continue;
    const stride = image.data.length / 32;
    if (stride !== 3 && stride !== 4) continue;
    const rgb = (x: number, y: number) => [...image.data.subarray((y * 8 + x) * stride, (y * 8 + x) * stride + 3)];
    const [tl, tr, bl, br] = [rgb(1,0), rgb(6,0), rgb(1,3), rgb(6,3)];
    check(tl[2] > tl[0] + 50 && bl[2] > bl[0] + 50 && tr[0] > tr[2] + 50 && br[0] > br[2] + 50 &&
      bl[1] > tl[1] + 25 && br[1] > tr[1] + 25, 'embedded-bmp-quadrants-differ');
    return { width: 8, height: 4, fourQuadrantColorsVerified: true };
  }
  check(false, 'bmp-image-not-embedded-in-pdf');
}
function good(b: Build, code: string) {
  if (b.success && b.clean && b.dependenciesVerified) return;
  const diagnostics = b.diagnostics.map(item => item.message).join(' ');
  throw Object.assign(new Error(diagnostics + '\n' + b.log.slice(-30000)), { check:code,
    buildEvidence:{ engine:b.engine, successfulExitAndPdf:b.success, dependenciesVerified:!!b.dependenciesVerified,
      clean:b.clean, observedStages:observedStages(b) } });
}
function errorText(error: any) {
  return [error?.message || String(error), error?.stdout, error?.stderr]
    .filter(value => typeof value === 'string' && value).map(value => value.slice(-45000)).join('\n');
}
function observedStages(build: Build) {
  return [...build.log.matchAll(/^MiKTeX (pdflatex|bibtex|xelatex|lualatex)\r?$/gm)].map(m => m[1]);
}
async function verifyAttachment(projectId: string, file: string, expected: RegExp) {
  const service = new AttachmentService({ pdfModulePath: modulePath });
  try {
    const { items } = await service.grant(projectId, [file]);
    check(items.length === 1, 'pdf-attachment-grant-failed');
    const preview = await service.preview(projectId, [{ id: items[0].id, pages: '2' }]);
    const excerpt = preview.excerpts[0];
    check(preview.excerpts.length === 1 && excerpt.location === 'PDF page 2 of 2' &&
      expected.test(excerpt.text.replace(/\s+/g, ' ')) && !excerpt.text.includes(anchor), 'pdf-attachment-page-selection-failed');
    await service.resolve(projectId, preview.id);
  } finally { await service.stop(); }
}
async function nativePdf(work: string, id: string, custom: string | undefined, fixture: 'article'|'slide'): Promise<Details> {
  check(!headless, 'desktop-launch-disabled-in-headless-mode');
  const home=path.join(work,'ui-'+fixture+'-home'), runtime=path.join(work,'ui-'+fixture+'-runtime'), appDir=path.dirname(__dirname);
  check(process.versions.electron && JSON.parse(await fs.readFile(path.join(appDir,'package.json'),'utf8')).main === 'tex-ui-main.cjs',
    'packaged-electron-required-for-ui');
  await fs.mkdir(home);
  const env: NodeJS.ProcessEnv = minimalEnvironment(home, process.platform, process.env);
  for (const dir of [env.HOME,env.TEMP,env.LOCALAPPDATA,env.APPDATA]) if (dir) await fs.mkdir(dir,{recursive:true});
  if (custom) {
    await prepareRuntimeStorage({directory:runtime, isolated:true});
    const settings = new ToolSettingsService(runtime,10000,appDir);
    await settings.choose('latexmk',async()=>custom);
    await settings.save({...settings.defaults(),latexmkPath:custom});
  }
  Object.assign(env,{MODERN_EDITOR_RUNTIME_DIR:runtime, ME_TEX_WORK:work, ME_TEX_RUN:id, ME_TEX_FIXTURE:fixture,
    CODEX_HOME:path.join(home,'unused-codex-home'), CODEX_SQLITE_HOME:path.join(home,'unused-codex-home'),
    HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', ALL_PROXY:'http://127.0.0.1:1', NO_PROXY:''});
  const child=spawn(process.execPath,[appDir],{env,cwd:work,stdio:'ignore',detached:process.platform!=='win32'});
  let expired=false;
  const timer=setTimeout(()=>{
    expired=true;
    if(!child.pid)return;
    if(process.platform==='win32') execFile(path.join(env.SystemRoot!,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],
      {windowsHide:true,timeout:10000},error=>{if(error && child.exitCode===null)child.kill();});
    else {try{process.kill(-child.pid,'SIGKILL');}catch{/* exited during watchdog cleanup */}}
  },220000);
  let code;
  try { code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);}); }
  finally { clearTimeout(timer); }
  check(!expired,'native-viewer-watchdog');
  const r=JSON.parse(await fs.readFile(path.join(work,'native-'+fixture+'-pdf.json'),'utf8'));
  if (typeof r.failure === 'string' && /^[a-z-]{1,80}$/.test(r.failure)) {
    const diagnostics = await fs.readFile(path.join(work,'native-'+fixture+'-compile.log'),'utf8').catch(() => '');
    throw Object.assign(new Error(diagnostics || r.failure), {check:r.failure});
  }
  const expected = fixture === 'article' ? r.articleTextVerified : r.slideTitleVerified && r.fourQuadrantsInOrder;
  check(code===0 && r.runId===id && r.pid===child.pid && r.renderedCanvas && expected &&
    r.normalQuit && r.sourceSha256 === digest(fixture==='article'?plain:deck),'native-canvas-not-verified');
  return {fixture, ...(fixture === 'article' ? { renderedArticleText:true } : { renderedSlideTitle:true, fourQuadrantsInOrder:true }),
    canvasWidth:r.width, canvasHeight:r.height, compileShortcut:r.compileShortcut, normalQuit:true};
}
async function run() {
  if (process.argv[2] === '--inventory') {
    const directory = process.argv[3];
    check(directory && path.isAbsolute(directory) && process.platform === 'win32', 'windows-inventory-directory-required');
    const { diagnostics } = await windowsTexHints(false);
    const status = diagnostics.registeredPathsRead ? 'INVENTORY_READ' : 'INVENTORY_UNAVAILABLE';
    await fs.writeFile(path.join(directory,'result.json'), JSON.stringify({ status, diagnostics }, null, 2), { flag:'wx' });
    console.log(status);
    return;
  }
  const packageChecks = process.argv[2] === '--miktex-package-checks';
  const requestedMiKTeX = headless || packageChecks || process.argv[2] === '--miktex';
  const [work, supplied] = process.argv.slice(luaOnly ? 4 : requestedMiKTeX ? 3 : 2);
  if (luaOnly && process.platform === 'win32') check(supplied, 'select-disposable-miktex-for-lua-check');
  if (requestedMiKTeX && supplied) {
    check(process.platform === 'win32' && path.isAbsolute(supplied) && isMiKTeX(supplied) &&
      path.basename(supplied).toLowerCase() === 'pdflatex.exe' && await exists(supplied), 'select-local-miktex-pdflatex');
  }
  const names = requestedMiKTeX ? [...commonCases,'pdf-attachment','native-article-pdf','xelatex-unicode','lualatex-unicode'] : commonCases;
  const selectedCases = headless ? (luaOnly ? ['lualatex-unicode'] : headlessCases)
    : packageChecks ? ['compile-article', ...packageCases] : names;
  let custom = supplied;
  check(work && path.isAbsolute(work) && (!custom || path.isAbsolute(custom)), 'absolute-local-paths-required');
  if (!(await fs.stat(work).catch(() => null))) await fs.mkdir(work);
  check((await fs.lstat(work)).isDirectory() && !(await fs.readdir(work)).length, 'fresh-output-directory-required');
  const test = packageChecks ? 'Modern Editor MiKTeX package checks with prepared formats'
    : requestedMiKTeX ? 'Modern Editor Windows MiKTeX compilation' : 'Modern Editor real TeX acceptance';
  const result = path.join(work, 'result.json'), report = { test, runId: randomUUID(),
    ...(packageChecks && { setupCase: 'compile-article', targetCases: packageCases }),
    ...(headless && { headless:true, excludedDesktopCases:['native-pdf-viewer','native-article-pdf'] }),
    platform: process.platform, architecture: process.arch, osRelease: os.release(), status: 'INCOMPLETE', stage: 'setup',
    started: new Date().toISOString(), finished: '', runnerSha256: digest(await fs.readFile(__filename)),
    toolSelection: custom ? 'explicit' : 'editor-default', tools: {} as Record<string, boolean>,
    texDistribution: '', compilerDriver: '', cases: [] as Case[], failure: '' };
  const record = async () => {
    await fs.writeFile(result + '.new', JSON.stringify(report, null, 2), { mode: 0o600 }); await fs.rename(result + '.new', result);
  };
  await record();
  const projects = new ProjectService(path.join(work, 'runtime')), builds = path.join(work, 'builds');
  let compiler: CompileService | undefined, changes: ChangesPdfService | undefined;
  const localErrors: Record<string,string> = {};
  try {
    check(['darwin','win32'].includes(process.platform), 'unsupported-test-platform');
    Object.assign(report,{ mainSha256:digest(await fs.readFile(path.join(__dirname,'main.cjs'))),
      uiDriverSha256:digest(await fs.readFile(path.join(__dirname,'..','tex-ui-main.cjs'))) });
    await prepareRuntimeStorage({ directory: path.join(work, 'runtime'), isolated: true });
    const settings = new ToolSettingsService(path.join(work, 'runtime'), 10000, path.dirname(__dirname));
    let tools = (await settings.load()).settings;
    if (process.platform === 'win32' && requestedMiKTeX && !custom) {
      report.stage = 'discover-registered-miktex';
      const installed = discoverWindowsMiKTeX();
      if (!installed) {
        const registration = windowsTexRegistration();
        const reason = registration ? 'registered-miktex-absent-or-ambiguous' : 'windows-registry-query-failed';
        report.failure = reason;
        Object.assign(report,{failureStage:report.stage});
        for (const name of selectedCases) report.cases.push({ name, status:'SKIP', reason, missing:['unique registered MiKTeX engine'] });
        report.status = registration ? 'MISSING_TEX' : 'FAIL'; return;
      }
      if (path.win32.relative(installed,tools.latexmkPath) === '') report.toolSelection = 'editor-default-miktex';
      else { custom = installed; report.toolSelection = 'registered-miktex'; }
    } else if (process.platform === 'win32' && !custom && !isMiKTeX(tools.latexmkPath)) {
      const bin = path.dirname(tools.latexmkPath);
      const core = await Promise.all(['latexmk','pdflatex','kpsewhich'].map(name => exists(executable(bin,name))));
      if (!core.every(Boolean)) {
        const hints = await windowsTexHints(process.env.ME_OFFER_REGISTERED_TEX === '1');
        Object.assign(report,{ windowsDiscovery:hints.diagnostics });
        if (hints.selected) { custom = hints.selected; report.toolSelection = 'confirmed-registered-tex-live'; }
      }
    }
    if (custom && await exists(custom)) {
      report.stage = 'select-registered-tool';
      const selected = await settings.choose('latexmk', async () => custom);
      check(selected === custom, 'selected-tex-path-not-accepted');
      tools = await settings.save({ ...tools, latexmkPath: custom });
    }
    const entry = custom || tools.latexmkPath, bin = path.dirname(entry), nativeMiKTeX = isMiKTeX(entry);
    check(!requestedMiKTeX || process.platform !== 'win32' || nativeMiKTeX, 'registered-miktex-required');
    report.compilerDriver = nativeMiKTeX ? 'native-miktex-engines' : 'tex-live-latexmk';
    const binaries: Record<string,string> = { latexmk: nativeMiKTeX ? executable(bin,'latexmk') : entry, pdflatex: executable(bin, 'pdflatex'), bibtex: executable(bin, 'bibtex'),
      kpsewhich: executable(bin, 'kpsewhich'), synctex: executable(bin, 'synctex') };
    if (requestedMiKTeX) {
      binaries.xelatex = executable(bin,'xelatex'); binaries.lualatex = executable(bin,'lualatex');
    }
    if (nativeMiKTeX) {
      binaries.findtexmf = executable(bin,'findtexmf'); binaries.initexmf = executable(bin,'initexmf');
    }
    for (const [tool, file] of Object.entries(binaries)) report.tools[tool] = await exists(file);
    const core = nativeMiKTeX ? ['pdflatex','findtexmf','initexmf'] as const : ['latexmk','pdflatex','kpsewhich'] as const;
    const baseMissing = core.filter(n => !report.tools[n]);
    if (baseMissing.length) {
      for (const name of selectedCases) report.cases.push({ name, status: 'SKIP', reason: 'existing-tex-tools-required', missing: baseMissing });
      report.status = 'MISSING_TEX'; return;
    }
    report.stage = nativeMiKTeX ? 'query-miktex-configuration' : 'prepare-tex-environment';
    const probeCache = path.join(work,'probe-cache');
    for (const name of ['home','tmp']) await fs.mkdir(path.join(probeCache,name),{recursive:true});
    const env = compilerEnvironment(entry, probeCache);
    if (nativeMiKTeX) {
      check(env.MIKTEX_MPM_AUTOINSTALL === 'f', 'miktex-autoinstall-must-be-disabled');
      Object.assign(report, { automaticInstallDisabled:true });
    }
    // Use the Settings probe for the same executable the compiler receives.
    let version = '';
    for (const tool of core) {
      report.stage = 'check-'+tool+'-version';
      const probe = await settings.check(tools, tool);
      if (!probe.ready || !probe.checks[0]?.ok) throw Object.assign(new Error(probe.checks[0]?.message || 'Tool probe unavailable'),{check:tool+'-version-check-failed'});
      if (tool === 'pdflatex') version = probe.checks[0].version || '';
    }
    if (nativeMiKTeX) {
      report.stage = 'verify-miktex-engine';
      check(/MiKTeX/i.test(version), 'registered-engine-is-not-miktex');
      report.texDistribution = version.match(/MiKTeX(?:-pdfTeX)?(?:\s+[\d.]+)?/i)?.[0] || 'MiKTeX';
    } else {
      check(/TeX Live/i.test(version), 'supported-tex-live-distribution-required');
      report.texDistribution = version.match(/TeX Live(?:\s+\d{4})?/i)?.[0] || 'TeX Live';
    }
    compiler = new CompileService(projects, builds, entry, 120000, path.join(__dirname, 'tex-support', 'tcilatex.tex'));
    const c = compiler;
    changes = new ChangesPdfService(projects, c, undefined, (bytes, ids, signal) => readComparisonMarkers(bytes, ids, signal, modulePath));
    const changesService = changes;
    const dir = path.join(work, 'test paper'), file = path.join(dir, 'paper.tex');
    await fs.mkdir(dir); await fs.writeFile(file, plain, { flag: 'wx' });
    await fs.writeFile(path.join(dir, 'references.bib'), bibliography, { flag: 'wx' });
    const p = await projects.open(file);
    let baseline: Build | undefined, originalPdf: string | undefined;
    const formats = nativeMiKTeX && requestedMiKTeX && !packageChecks
      ? path.join(miktexProfilePaths(entry, path.join(builds,'texmf-cache','home')).MIKTEX_USERDATA,'formats') : null;
    let firstPdfFormat: string | null = null;
    const packages = new Map<string, boolean>();
    async function trial(name: string, required: string[], needsBaseline: boolean, action: () => Promise<Details>) {
      if (!selectedCases.includes(name)) return;
      report.stage = name; await record();
      const start = Date.now(), item: Case = { name, status: 'FAIL' }; console.log('Checking ' + name);
      let passedPrerequisites: string[] | undefined;
      try {
        const missing: string[] = [];
        for (const tool of required) {
          if (tool in report.tools) { if (!report.tools[tool]) missing.push(tool); continue; }
          if (!packages.has(tool)) {
            try {
              const lookup = texLookup(entry,tool);
              const found = await execute(lookup.file, lookup.args, { env, cwd: work, timeout: 10000, windowsHide: true });
              packages.set(tool, Boolean(found.stdout.trim()));
            } catch (e: any) {
              const output = (String(e.stderr || '') + '\n' + String(e.stdout || '')).trim();
              if (e.code !== 1 || (output && !/(?:no file found|(?:requested file|file .{1,100}) (?:was not|could not be|not) found)/i.test(output))) {
                throw Object.assign(e,{check:'tex-file-lookup-failed'});
              }
              packages.set(tool, false);
            }
          }
          if (!packages.get(tool)) missing.push(tool);
        }
        if (missing.length) Object.assign(item, { status: 'SKIP', reason: 'tex-component-missing', missing, evidence:{ phase:'prerequisite-check' } });
        else if (needsBaseline && (!baseline || !originalPdf)) Object.assign(item, { status: 'SKIP', reason: 'requires-passing-article', evidence:{ phase:'baseline-check' } });
        else {
          passedPrerequisites = required;
          item.evidence = await action(); item.status = 'PASS';
        }
      } catch (e: any) {
        const message = errorText(e);
        const details = texPilotDiagnostic(message,e.code);
        Object.assign(item, texPilotCaseFailure(details, e.check || name + '-failed', passedPrerequisites, e.buildEvidence));
        localErrors[name] = message.slice(-3000);
      }
      item.elapsedMs = Date.now() - start; report.cases.push(item); await record();
    }
    await trial(names[0], ['article.cls'], false, async () => {
      if (formats) check(await privateFormatHash(formats, 'pdflatex') === null, 'article-format-already-existed');
      baseline = await c.compile(p.id, plain, 'pdflatex'); good(baseline, 'article-build-or-dependencies-failed');
      const bytes = await c.pdf(baseline.id);
      await withPdf(bytes, async pdf => { check(pdf.numPages === 2 && (await pageText(pdf, 1)).includes(anchor) &&
        (await pageText(pdf, 2)).includes('distinct second page'), 'article-pdf-content-mismatch'); });
      check(await c.validate(p.id, baseline.id, plain), 'article-build-not-current');
      if (formats) {
        firstPdfFormat = await privateFormatHash(formats, 'pdflatex');
        check(firstPdfFormat, 'article-private-format-missing');
      }
      originalPdf = digest(bytes); return { pages: 2, pdfSha256: originalPdf, dependenciesVerified: true,
        ...(firstPdfFormat && { newlyPreparedFormatSha256:firstPdfFormat }),
        ...(nativeMiKTeX ? {observedStages:observedStages(baseline)} : {}) };
    });
    await trial(names[1], ['article.cls','bibtex','plain.bst'], false, async () => {
      const b = await c.compile(p.id, article, 'pdflatex'); good(b, 'bibliography-build-or-dependencies-failed');
      const bbl = await fs.readFile(path.join(builds, b.id, 'paper.bbl'), 'utf8');
      check(bbl.includes('\\bibitem{pilot}'), 'bibtex-entry-missing');
      const bytes = await c.pdf(b.id); await withPdf(bytes, async pdf => {
        const text = await pageText(pdf, 2);
        check(/synthetic note\s*\[1\]/i.test(text) && /verification of synthetic citations/i.test(text), 'resolved-citation-or-bibliography-missing');
      });
      await verifyAttachment(p.id,path.join(builds,b.id,'paper.pdf'),/verification of synthetic citations/i);
      if (formats && firstPdfFormat) check(await privateFormatHash(formats, 'pdflatex') === firstPdfFormat, 'private-format-changed');
      return { resolvedCitation: '[1]', bibliographyEntry: true, attachedPage: 2, pdfSha256: digest(bytes),
        ...(formats && firstPdfFormat && { reusedFormatSha256:firstPdfFormat }),
        ...(nativeMiKTeX ? {observedStages:observedStages(b)} : {}) };
    });
    await trial(names[2], ['synctex'], true, async () => {
      const b = baseline!, from = plain.indexOf(anchor);
      const forward = await c.locatePdf({ projectId:p.id, buildId:b.id, text:plain, from, to:from+anchor.length });
      check(forward.kind === 'mapped' && forward.page === 1, 'forward-navigation-mismatch');
      const back = await c.locateSource({ projectId:p.id, buildId:b.id, text:plain, page:forward.page,
        x:forward.x+forward.width/2, y:forward.y+forward.height/2 });
      check(back.kind === 'mapped' && plain.slice(back.from, back.to).includes(anchor), 'inverse-navigation-mismatch');
      return { page: forward.page, sourceLine: back.line, roundTripMatched: true };
    });
    await trial(names[3], ['synctex'], true, async () => {
      const original = 'The second sentence is provisional.', from = plain.indexOf(original);
      const comment = commentSchema.parse({ id:'draft-revision', title:'Revise wording', explanation:'Use the revised sentence.',
        original, replacement: proposal, from, to:from+original.length, validity:'current' });
      const candidate = proposalPreview(plain, comment);
      const b = await c.compile(p.id, candidate.text, 'pdflatex', undefined, undefined, 'proposal'); good(b, 'proposal-build-failed');
      check(b.purpose === 'proposal' && await c.validate(p.id, b.id, candidate.text), 'proposal-validation-failed');
      const hit = await c.locatePdf({ projectId:p.id, buildId:b.id, text:candidate.text, from:candidate.from, to:candidate.to });
      check(hit.kind === 'mapped' && hit.page === 1, 'proposal-location-mismatch');
      const bytes = await c.pdf(b.id); await withPdf(bytes, async pdf => check((await pageText(pdf, 1)).includes(proposal), 'proposal-pdf-text-missing'));
      check(digest(await c.pdf(baseline!.id)) === originalPdf && await fs.readFile(file,'utf8') === plain, 'proposal-changed-original');
      return { presentation:'proposal', page:hit.page, paperPreserved:true, pdfSha256:digest(bytes) };
    });
    await trial(names[4], ['xcolor.sty','hyperref.sty','ulem.sty'], true, async () => {
      const after = plain.replace('is provisional.', 'is precise.');
      const markup = await changesService.build({ projectId:p.id, before:plain, after, name:'Start', engine:'pdflatex' });
      const evidence: Details[] = [];
      for (const artifact of [markup, await changesService.present(p.id, markup.id, 'clean')]) {
        check(artifact.build && artifact.changes.length === 1 && artifact.changes[0].layout !== 'omitted', 'changes-layout-unavailable');
        good(artifact.build,'changes-build-failed');
        const hit = await changesService.locate(p.id, artifact.id, artifact.changes[0].id);
        check(hit.kind === 'mapped' && hit.page === 1 && hit.width > 0 && hit.height > 0, 'changes-pdf-marker-unavailable');
        const bytes = await c.pdf(artifact.build.id); await withPdf(bytes, async pdf => check((await pageText(pdf,1)).includes('precise'), 'changes-text-missing'));
        evidence.push({ presentation:artifact.presentation, markerPage:hit.page, pdfSha256:digest(bytes) });
      }
      check(digest(await c.pdf(baseline!.id)) === originalPdf && await fs.readFile(file,'utf8') === plain, 'comparison-changed-original');
      return { presentations:evidence, paperPreserved:true };
    });
    await trial(names[5], ['beamer.cls','graphicx.sty'], false, async () => {
      const here = path.join(work,'disposable slide deck'), source = path.join(here,'slides.tex'), image = path.join(here,'figures','grid.bmp');
      await fs.mkdir(path.dirname(image), { recursive:true }); const bitmap = sampleBitmap();
      await fs.writeFile(image,bitmap); await fs.writeFile(source,deck);
      const deckProjects = new ProjectService(path.join(work,'slide-runtime')), opened = await deckProjects.open(source);
      const slides = new CompileService(deckProjects,builds,entry,120000,path.join(__dirname,'tex-support','tcilatex.tex'));
      try {
        const b = await slides.compile(opened.id,deck,'pdflatex'); good(b,'beamer-build-or-dependencies-failed');
        const fullLog = await fs.readFile(path.join(buildRecordsRoot(builds), b.id, 'editor-build.log'), 'utf8');
        check(fullLog.includes('Prepared 1 BMP image(s) as PNG'), 'bmp-preparation-not-observed');
        const bytes = await slides.pdf(b.id);
        const pixels = await withPdf(bytes, async (pdf, api) => {
          check(pdf.numPages === 1 && (await pageText(pdf,1)).includes('Bitmap verification'), 'slide-title-or-count-wrong');
          return figurePixels(pdf,api);
        });
        check(await fs.readFile(source,'utf8') === deck && (await fs.readFile(image)).equals(bitmap), 'original-slide-or-bmp-modified');
        return { pdfSha256:digest(bytes), ...pixels, originalsPreserved:true };
      } finally { await slides.stop(); }
    });
    await trial(names[6], [], true, async () => {
      const old = new Set(await fs.readdir(builds));
      let settled = false; const started = Date.now();
      const pending = c.compile(p.id, interrupt, 'pdflatex').finally(() => { settled = true; });
      void pending.catch(() => {}); // The final await below reports early compiler errors.
      // Observe pdfTeX's own readiness marker. A mere busy flag could mean that
      // dependency scanning was cancelled before any real TeX child existed.
      let output: string | undefined;
      try {
        while (!settled && !output && Date.now()-started < 55000) {
          for (const entry of await fs.readdir(builds)) {
            if (!old.has(entry) && await exists(path.join(builds,entry,'heartbeat.txt'))) { output = path.join(builds,entry); break; }
          }
          if (!output) await delay(75);
        }
      } finally { c.cancel(); }
      const b = await pending;
      check(output && !b.success && b.diagnostics.some(d => d.message === 'Compilation cancelled.'), 'real-compiler-cancellation-unconfirmed');
      const heartbeat = await fs.readFile(path.join(output,'heartbeat.txt'),'utf8');
      await delay(900);
      check(heartbeat === await fs.readFile(path.join(output,'heartbeat.txt'),'utf8') && !await exists(path.join(output,'finished.txt')),
        'cancelled-tex-child-kept-running');
      const restored = await restorePdf(builds,file,baseline!.id);
      check(!c.isBusy && restored.pdfHash === originalPdf && restored.text === plain && digest(await c.pdf(baseline!.id)) === originalPdf,
        'last-good-pdf-lost');
      return { liveEngineObserved:true, heartbeatStopped:true, ownerShutdownConfirmed:process.platform === 'win32',
        lastGoodPdfSha256:originalPdf, lastGoodRestored:true };
    });
    await trial(names[7], ['beamer.cls','graphicx.sty'], false, () => nativePdf(work, report.runId, custom, 'slide'));
    if (requestedMiKTeX) {
      await trial('pdf-attachment', [], true, async () => {
        await verifyAttachment(p.id,path.join(builds,baseline!.id,'paper.pdf'),/distinct second page validates navigation/i);
        return { selectedPage:2, pageCount:2, pageOneExcluded:true };
      });
      await trial('native-article-pdf', ['article.cls'], false, async () => {
        const dir = path.join(work,'ui article');
        await fs.mkdir(dir); await fs.writeFile(path.join(dir,'paper.tex'),plain,{flag:'wx'});
        return nativePdf(work,report.runId,custom,'article');
      });
      for (const engine of ['xelatex','lualatex'] as const) {
        await trial(engine+'-unicode',[engine,'article.cls','fontspec.sty','lmroman10-regular.otf'],false,async () => {
          const dir = path.join(work,engine+' paper'), source = path.join(dir,'paper.tex');
          await fs.mkdir(dir); await fs.writeFile(source,unicodeArticle,{flag:'wx'});
          const opened = await projects.open(source);
          if (formats) check(await privateFormatHash(formats, engine) === null, engine + '-format-already-existed');
          const b = await c.compile(opened.id,unicodeArticle,engine); good(b,engine+'-build-or-dependencies-failed');
          const bytes = await c.pdf(b.id);
          await withPdf(bytes, async pdf => {
            check(pdf.numPages === 1 && (await pageText(pdf,1)).normalize('NFC').includes(unicodeLine),engine+'-unicode-text-mismatch');
          });
          check(await c.validate(opened.id,b.id,unicodeArticle) && await fs.readFile(source,'utf8') === unicodeArticle,engine+'-source-or-dependencies-changed');
          const preparedFormat = formats ? await privateFormatHash(formats, engine) : null;
          if (formats) check(preparedFormat, engine + '-private-format-missing');
          let nativeEvidence = nativeMiKTeX ? {observedStages:observedStages(b)} : undefined;
          if (formats && engine === 'xelatex') {
            const fullLog = await fs.readFile(path.join(buildRecordsRoot(builds), b.id, 'editor-build.log'), 'utf8');
            const cold = coldXeFormatEvidence(fullLog);
            check(cold, 'xelatex-cold-format-builder-or-manuscript-passes-unverified');
            nativeEvidence = cold;
          }
          return { engine, pages:1, unicodeTextVerified:true, dependenciesVerified:true, pdfSha256:digest(bytes),
            ...(nativeMiKTeX && engine === 'lualatex' && await recordedLuaUnicodeModules(path.join(builds, b.id), env.MIKTEX_USERROOTS!)),
            ...(preparedFormat && { newlyPreparedFormatSha256:preparedFormat }),
            ...nativeEvidence };
        });
      }
    }
    for (const sample of [
      { name:'representative-paper', folder:'Paper', main:'main.tex', files:['main.tex','sections/appendix.tex','figures/allocation.pdf','references.bib'],
        before:'the allocation is monotone.', after:'the allocation is weakly increasing.', pages:2, required:['bibtex','plain.bst','lmodern.sty'] },
      { name:'representative-swp-deck', folder:'SWP deck', main:'allocation-slides.tex', files:['allocation-slides.tex','grid.bmp'],
        before:'The allocation is provisional.', after:'The allocation is final.', pages:4, required:['beamer.cls','graphicx.sty'] }
    ]) {
      await trial(sample.name,sample.required,false,async () => {
        const bundled = path.join(__dirname,'..','pilot-examples',sample.folder);
        const folder = path.join(work,sample.folder), runtime = path.join(work,sample.name+'-runtime');
        const source = path.join(folder,sample.main);
        for (const name of sample.files) {
          const dest = path.join(folder,name);
          await fs.mkdir(path.dirname(dest),{recursive:true});
          await fs.copyFile(path.join(bundled,name),dest,fs.constants.COPYFILE_EXCL);
        }
        const original = await fs.readFile(source,'utf8');
        const editing = new ProjectService(runtime), project = await editing.open(source);
        check(project.text.split(sample.before).length === 2,'expected-edit-anchor-missing');
        const edited = project.text.replace(sample.before,sample.after);
        await editing.save({projectId:project.id,text:edited,review:project.review});
        await editing.close(project.id);
        const reopening = new ProjectService(runtime), reopened = await reopening.open(source);
        check(reopened.text === edited,'saved-edit-did-not-reopen');
        // A fresh editor doesn't get the format or font maps built by the earlier article.
        const coldPaper = sample.name === 'representative-paper';
        const sampleBuilds = coldPaper ? path.join(work,'first-paper-builds') : builds;
        if (coldPaper) await fs.mkdir(sampleBuilds);
        const compile = new CompileService(reopening,sampleBuilds,entry,120000,path.join(__dirname,'tex-support','tcilatex.tex'));
        try {
          const started = Date.now();
          const build = await compile.compile(reopened.id,reopened.text,'pdflatex');
          const compileMs = Date.now() - started;
          let fontEvidence;
          if (coldPaper && nativeMiKTeX) {
            try { fontEvidence = await paperFontEvidence(sampleBuilds, entry, build); }
            catch (error) { if (build.success) throw error; }
          }
          const coldEvidence = coldPaper ? { firstCompileInNewProfile:true, compileMs, fontEvidence } : {};
          try { good(build,'representative-compile-failed'); }
          catch (error: any) { Object.assign(error.buildEvidence, coldEvidence); throw error; }
          if (fontEvidence && (!fontEvidence.preparedFormatMapUsed || !fontEvidence.type1LatinModernFonts.length ||
            fontEvidence.bitmapFontCount > 0 || fontEvidence.makePkReported))
            throw Object.assign(new Error('Cold paper did not use private map and scalable Latin Modern fonts throughout.'),
              {check:'cold-paper-font-fallback', buildEvidence:coldEvidence});
          const bytes = await compile.pdf(build.id);
          const evidence = await withPdf(bytes,async (pdf,api) => {
            check(pdf.numPages === sample.pages,'representative-page-count');
            const first = await pageText(pdf,1), last = await pageText(pdf,sample.pages);
            check(first.includes(sample.after) && !first.includes(sample.before),'representative-pdf-edit');
            if (sample.name === 'representative-paper') {
              check(/Figure\s+1/.test(first) && /record\s*\[1\]/i.test(first) &&
                /Section\s+1/.test(last) && /Proposition\s+1/.test(last) &&
                /synthetic bibliography record/i.test(last),'representative-paper-references');
              const ops = await (await pdf.getPage(1)).getOperatorList();
              check(ops.fnArray.includes(api.OPS.paintFormXObjectBegin),'representative-pdf-figure');
              return {bibliographyResolved:true, appendixReferencesResolved:true, embeddedPdfFigure:true,
                fitPageNavigation:await fitPageNavigation(pdf)};
            }
            check(/Equation\s+\(?1\)?/.test(last),'representative-deck-equation');
            return {equationResolved:true, ...await figurePixels(pdf,api,3), fitPageNavigation:await fitPageNavigation(pdf)};
          });
          check(await compile.validate(reopened.id,build.id,edited),'representative-dependencies-changed');
          check(await fs.readFile(source,'utf8') === original.replace(sample.before,sample.after),'source-bytes-outside-edit-changed');
          for (const name of sample.files.filter(name => name !== sample.main))
            check((await fs.readFile(path.join(bundled,name))).equals(await fs.readFile(path.join(folder,name))),'companion-file-changed');
          return {savedEditReopened:true, pages:sample.pages, dependenciesVerified:true, pdfSha256:digest(bytes), ...evidence, ...coldEvidence};
        } finally { await compile.stop(); await reopening.close(reopened.id); }
      });
    }
    check(await fs.readFile(file,'utf8') === plain, 'original-source-changed');
    check(selectedCases.every(name => report.cases.some(item => item.name === name)), 'acceptance-case-missing');
    report.status = report.cases.some(x => x.status === 'FAIL') ? 'FAIL' : report.cases.some(x => x.status === 'SKIP') ?
      'MISSING_TEX' : process.platform === 'win32' ? 'PASS' : 'MAC_REHEARSAL_PASS';
  } catch (e: any) {
    report.status = 'FAIL'; report.failure = e.check || 'setup-or-run-failed';
    const message = errorText(e);
    Object.assign(report,{failureStage:report.stage, failureDetail:texPilotDiagnostic(message,e.code)});
    localErrors[report.stage] = message.slice(-3000);
  }
  finally {
    try { changes?.cancel(); await changes?.settle(); await compiler?.stop(); }
    catch (error) { report.status = 'FAIL'; report.failure = 'compiler-shutdown-failed'; localErrors.shutdown=String(error).slice(0,1000); }
    for (const name of selectedCases) if (!report.cases.some(item => item.name === name))
      report.cases.push({ name, status:'SKIP', reason:'setup-or-earlier-run-failed' });
    if (Object.keys(localErrors).length) await fs.writeFile(path.join(work,'local-diagnostics.json'),JSON.stringify(localErrors,null,2));
    report.stage = 'complete'; report.finished = new Date().toISOString(); await record(); console.log(report.status);
    if (!['PASS','MAC_REHEARSAL_PASS'].includes(report.status)) process.exitCode = report.status === 'MISSING_TEX' ? 2 : 1;
  }
}
run().catch(error => { console.error(error.check || 'Could not create or finish the local acceptance run.'); process.exitCode = 1; });
