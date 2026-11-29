/*
 * Personal project for LaTeX writing and Codex-assisted revision.
 * Keep it simple, lean, and clean. Production-level completeness is not a goal;
 * unusual edge cases may be handled manually. Always preserve the manuscript.
 */
import { app, clipboard, dialog, shell } from 'electron';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { ProjectService } from './project-service.ts';
import { paperLocation, type PaperLocation } from './paper-location.ts';
import { TextImportService } from './text-import.ts';
import { textEncodings } from '../shared/text-import.ts';
import { DataCleanup } from './data-cleanup.ts';
import { ProjectCleanup } from './project-cleanup.ts';
import { sourceRequestSchema } from '../shared/contracts.ts';
import { ProjectFilesService } from './project-files.ts';
import { CompileService } from './compile-service.ts';
import { reviewSchema, replyActionSchema, commentSchema, engineSchema, effortSchema, fastModeSchema, historyBudgetSchema, preambleRequestSchema, paperInstructionsSchema, pdfRequestSchema, workspaceSchema, type Project } from '../shared/contracts.ts';
import { AttachmentService } from './attachment-service.ts';
import { ReferenceService } from './reference-service.ts';
import { pastedContextSchema } from '../shared/references.ts';
import { editPreferencesSchema } from '../shared/paper-guidance.ts';
import { attachmentSelectionsSchema, attachmentPreviewIdSchema } from '../shared/attachments.ts';
import { feedbackRequestSchema } from '../shared/feedback.ts';
import { prepareFeedbackSchema, resumeFeedbackSchema } from '../shared/feedback-batches.ts';
import { CodexService } from './codex-service.ts';
import { anchorRepairRequestSchema } from '../shared/anchor-repair.ts';
import { CodexClient } from './codex-client.ts';
import { codexHome } from './codex-home.ts';
import { ChangesPdfService } from './changes-pdf.ts';
import { readComparisonMarkers } from './comparison-markers.ts';
import { BuildInputHelp } from './build-input-help.ts';
import { buildInputLimitsSchema, buildInputPathsSchema } from '../shared/build-input-help.ts';
import { inspectSourceRecovery, paperForMarker, writeSourceCopy } from './source-export.ts';
import { ReviewRecovery } from './review-recovery.ts';
import { createDraftSource } from './runtime-storage.ts';
import { ToolSettingsService, validateExecutable } from './tool-settings.ts';
import { formatSetupDetails, toolSettingsSchema, type ToolSettings, type ToolSettingsState } from '../shared/tool-settings.ts';
import { verifiedCodexVersions } from './codex-policy.ts';
import { HelpChat } from './help-chat.ts';
import { chatInputSchema, chatScopeSchema } from '../shared/help-chat.ts';
import { normalizeChatImage } from './chat-images.ts';
import { atomicWrite, readRegularFile, readJSON, writeJSON } from './files.ts';
import { DebugStore } from './debug-store.ts';
import { UsageStore } from './usage-store.ts';
import { codexModelIdSchema } from '../shared/codex-models.ts';
import { debugSettingsSchema, debugInteractionSchema } from '../shared/debugging.ts';
import { chatImageSchema } from '../shared/help-chat.ts';
import { managedCodexLocation, managedCodexVersion, verifyManagedCodex } from './managed-codex.ts';
import { paperReviewSettingsSchema } from '../shared/contracts.ts';
import { sectionDraftSchema } from '../shared/section-review.ts';
import { defaultChangesEvery } from '../shared/changes-agent.ts';

import type { RecentProjectStore } from './recent-projects.ts';
import type { PaperWindows, PaperWindow } from './paper-windows.ts';

export function editorSession(slot: PaperWindow, windows: PaperWindows, runtime: string, recents: RecentProjectStore, storageNotices: string[], debug: DebugStore, usage: UsageStore) {
  const window = slot.window;
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const projects = new ProjectService(runtime, undefined, recents), compiler = new CompileService(projects, path.join(runtime, 'builds'), undefined, undefined, path.join(__dirname, 'tex-support', 'tcilatex.tex'));
  const projectCleanup = new ProjectCleanup(projects, runtime);
  const dataCleanup = new DataCleanup(projects, runtime, projectCleanup);
  let cleanupPapers: string[] = [];
  const textImports = new TextImportService();
  let cleanupLocked = false, cleanupBusy = false, cleanupArchive: string | null = null;
  const activeRequests = new Set<Promise<void>>();
  const attachments = new AttachmentService({ pdfModulePath: path.join(app.getAppPath(), 'node_modules/pdfjs-dist/legacy/build/pdf.mjs') });
  const references = new ReferenceService(projects, path.join(runtime, 'reference-folders'), attachments);
  const codex = new CodexService(projects, path.join(runtime, 'codex-context'), attachments, references);
  // Side Chat has its own request, cancellation and protocol directory. A paper
  // review can keep running while the author asks questions or requests edits.
  const chatClient = new CodexClient(path.join(runtime, 'chat-context'), undefined, undefined, undefined, codexHome(runtime));
  const codexClients = [codex.client, chatClient, codex.anchorClient];
  const usageScope = () => projects.current ? createHash('sha256').update(projects.current.path).digest('hex') : null;
  codex.client.usageScope = usageScope;
  codex.client.usageRecord = record => { void usage.record(record); };
  for (const client of codexClients) {
    client.usageStarted = (id, start) => usage.startComments(id, start);
    client.usageComments = (id, count) => { void usage.publishedComments(id, count); };
    client.usageReviewOutcome = (id, outcome) => { void usage.reviewOutcome(id, outcome); };
  }
  codex.client.debugRecord = record => {
    if (!debug.enabled) return;
    if (record.kind === 'screenshot') {
      const data = record.data as { id: string; purpose: string; url: string; index: number };
      const extension = data.url.startsWith('data:image/png;') ? 'png' : 'jpg';
      void debug.record('screenshot', `${data.purpose} input ${data.index + 1} · ${data.id}`, null, { bytes: Buffer.from(data.url.split(',')[1], 'base64'), extension });
    } else if (record.kind === 'event') void debug.recordEvent('Codex timing', record.data);
    else void debug.record(record.kind, 'Codex ' + record.kind, record.data);
  };
  for (const client of [chatClient, codex.anchorClient]) {
    client.usageScope = usageScope;
    client.usageRecord = codex.client.usageRecord;
    client.debugRecord = codex.client.debugRecord;
  }
  const buildHelp = new BuildInputHelp(projects, compiler, codex);
  const changesPdf = new ChangesPdfService(projects, compiler, codex, (bytes, ids, signal) =>
    readComparisonMarkers(bytes, ids, signal, path.join(app.getAppPath(), 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')));
  const tools = new ToolSettingsService(runtime, undefined, app.getAppPath());
  const helpChat = new HelpChat(projects, chatClient, path.join(runtime, 'help-chats'), async () => ({
    version: app.getVersion(), platform: process.platform, osVersion: process.getSystemVersion(),
    documentation: (await Promise.all(['USER_GUIDE.md','SETUP.md','FAQ.md','CHANGELOG.md'].map(async name => `## ${name}\n${(await readRegularFile(path.join(__dirname, 'help', name), 100000)).toString('utf8')}`))).join('\n\n')
  }), references);
  helpChat.reviewConversations = codex.conversations;
  let setupBusy = false, activeToolOperations = 0, writingEditorHelp = 0;
  let setupCatalog: CodexClient | null = null;
  let signInClient: CodexClient | null = null;
  let signInGeneration = 0;
  let setupCatalogBusy = false;
  let setupCatalogGeneration = 0;
  let debugCapture = Promise.resolve(), debugSuspended = false;
  const textInput = z.object({ projectId: z.string(), text: z.string().max(2000000) });
  function handle(channel: string, action: (...args: any[]) => unknown) {
    handlers.set(channel, async (...args) => {
      if (leavingPaper && !channel.startsWith('window:close-')) throw new Error('The paper is closing.');
      if (cleanupLocked && !channel.startsWith('data:') && !['project:cleanup-preview', 'project:cleanup-cancel', 'project:cleanup-confirm', 'project:cleanup-open-archive', 'window:close-ready', 'window:close-failed', 'setup:discard'].includes(channel)) throw new Error('Finish or cancel the cleanup preview before working on this paper.');
      const writesEditorHelp = (['codex:chat', 'chat:clear', 'chat:retry'].includes(channel) && args[0]?.projectId == null) || (channel === 'chat:recover' && args[0]?.action !== 'copy' && helpChat.hasUnsavedEditorHelp);
      const toolOperation = /^(codex:|build:)/.test(channel) && !['codex:cancel', 'build:cancel', 'codex:progress'].includes(channel);
      if (toolOperation && windows.changingSetup()) throw new Error('Wait for setup to finish before starting Codex or compilation.');
      if (writesEditorHelp) { windows.claimChat(slot); writingEditorHelp++; }
      if (toolOperation) activeToolOperations++;
      // Track the whole IPC operation, including file pickers/reads before a
      // service registers its own write. Cleanup blocks new requests, cancels
      // model/build work, then waits for every older handler to finish.
      let finishedRequest = () => {};
      const pendingRequest = new Promise<void>(resolve => { finishedRequest = resolve; });
      const trackRequest = !channel.startsWith('data:') && !channel.startsWith('project:cleanup-') && !channel.startsWith('window:close-') && channel !== 'project:close';
      if (trackRequest) activeRequests.add(pendingRequest);
      const began = performance.now();
      const timed = /^(codex:|build:(compile|changes|export)|project:(open|save|close|import))/.test(channel);
      try { const result = await action(...args);
        if (timed) void debug.recordEvent(channel, { outcome: 'complete', elapsedMs: performance.now() - began });
        return result;
      }
      catch (error) {
        if (!channel.startsWith('debug:')) void debug.recordEvent(channel, { outcome: 'error', elapsedMs: performance.now() - began, message: error instanceof Error ? error.message : String(error) });
        if (error instanceof z.ZodError) throw new Error('Invalid review or request data: ' + error.issues.slice(0, 3).map(issue => `${issue.path.join('.') || 'value'}: ${issue.message}`).join(' '));
        if (error instanceof SyntaxError) throw new Error('The JSON file could not be read. Check its syntax; the original file was preserved.');
        throw error;
      }
      finally {
        if (writesEditorHelp && --writingEditorHelp === 0 && !helpChat.hasUnsavedEditorHelp) windows.releaseChat(slot);
        if (toolOperation) activeToolOperations--;
        activeRequests.delete(pendingRequest); finishedRequest();
      }
    });
  }
  handle('debug:state', () => debug.state());
  handle('usage:state', () => usage.state(usageScope()));
  handle('usage:comment-ready', input => { const p = z.object({ requestId: z.string().uuid(), delivery: z.enum(['automatic', 'manual']) }).parse(input); return usage.commentReady(p.requestId, p.delivery); });
  handle('usage:configure', async input => { await usage.configure(z.boolean().parse(input)); return usage.state(usageScope()); });
  handle('usage:limits', async () => {
    reserveSetup();
    try { return await codex.client.accountLimits(); } finally { setupBusy = false; }
  });
  handle('debug:interaction', input => { const event = debugInteractionSchema.parse(input); void debug.recordEvent('Interaction', event); });
  handle('debug:configure', input => debug.configure(debugSettingsSchema.parse(input)));
  handle('debug:delete', ids => debug.remove(z.union([z.literal('all'), z.array(z.string().uuid()).max(500)]).parse(ids)));
  handle('debug:open', async () => { const state = await debug.state(); if (!state.entries.length && !state.settings.enabled) throw new Error('Enable debugging before opening its folder.'); const error = await shell.openPath(state.directory); if (error) throw new Error(error); });
  handle('changes:settings', async value => {
    const file = path.join(runtime, 'changes-settings.json'), schema = z.object({ every: z.number().int().min(1).max(50) }).strict();
    if (value !== undefined) { const settings = schema.parse({ every: value }); await writeJSON(file, settings); return settings; }
    try { return schema.parse(await readJSON(file, 2000)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { every: defaultChangesEvery }; throw e; }
  });
  async function restoreWorkspace(p: Project | null) {
    windows.refreshTitles();
    if (p && storageNotices.length) p.notices.push(...storageNotices);
    if (p?.workspace?.pdfBuildId) try { p.restoredPdf = await compiler.restore(p.id, p.workspace.pdfBuildId); }
    catch { p.notices.push('The previous PDF could not be verified, including caches from older editor versions. Compile to regenerate it. Source, comments, recovery and saved reading position are kept.'); }
    return p;
  }
  async function openDocument(file: string | PaperLocation, locate = false) {
    if (opening) return null;
    opening = true;
    const previous = slot.location;
    try {
      const selected = typeof file === 'string' ? await paperLocation(await fs.realpath(file)) : await paperLocation(file.path, file.directory, file.fileIdentity);
      const current = projects.current;
      let samePaper = false;
      if (current?.path === selected.path) {
        try { await projects.location(current.id); samePaper = true; }
        catch (error) { if (!locate) throw error; }
      }
      if (!await windows.claim(slot, selected, locate && !!current && !samePaper)) return null;
      if (samePaper) { windows.focus(slot); return null; }
      const preview = await textImports.prepare(selected);
      if (preview) return preview;
      await helpChat.settle();
      const project = await projects.open(selected);
      windows.releaseChat(slot);
      return restoreWorkspace(project);
    } catch (error) { slot.paper = projects.current?.path ?? null; slot.location = previous; throw error; }
    finally { opening = false; }
  }
  let opening = false, leavingPaper = false;
  async function reloadDocument(id: string) {
    return restoreWorkspace(await projects.reload(id, location => windows.claim(slot, location)));
  }
  handle('window:new', () => windows.newWindow());
  handle('project:recent', () => projects.recentProjects.list());
  handle('project:open-recent', async id => openDocument(await recents.resolveLocation(z.string().regex(/^[a-f0-9]{64}$/).parse(id))));
  handle('project:open', async (value?: unknown) => {
    const locate = z.boolean().optional().parse(value);
    const result = await dialog.showOpenDialog(window!, { title: locate ? 'Locate paper' : 'Open a LaTeX or text document', properties: ['openFile'], filters: [{ name: 'LaTeX or text document', extensions: ['tex', 'txt'] }] });
    if (result.canceled) return null;
    return openDocument(result.filePaths[0], locate);
  });
  handle('project:import-text', async input => {
    const { id, encoding } = z.object({ id: z.string().uuid(), encoding: z.enum(textEncodings) }).strict().parse(input);
    const defaultPath = textImports.defaultPath(id);
    const result = await dialog.showSaveDialog(window!, { title: 'Save a new UTF-8 copy', defaultPath, filters: [{ name: 'UTF-8 source copy', extensions: [path.extname(defaultPath).slice(1)] }] });
    if (result.canceled || !result.filePath) return null;
    const file = await textImports.save(id, encoding, result.filePath);
    try {
      slot.paper = null;
      const location = await paperLocation(file);
      if (!await windows.claim(slot, location)) return null;
      const project = await projects.open(location);
      windows.releaseChat(slot);
      project.notices.push('Opened the UTF-8 copy. The original file was kept unchanged.');
      return restoreWorkspace(project);
    } catch (e) { slot.paper = projects.current?.path ?? null; throw new Error(`The UTF-8 copy was saved at ${file}, but could not be opened: ${e instanceof Error ? e.message : String(e)}`); }
  });
  handle('project:cancel-text-import', id => { textImports.cancel(z.string().uuid().parse(id)); slot.paper = projects.current?.path ?? null; });
  handle('project:resume', async () => {
    // On reload restore only this window. Only the first window on launch uses the last-paper pointer.
    const initial = slot.initial, restoreLast = slot.restoreLast;
    slot.initial = null; slot.restoreLast = false;
    if (projects.current) {
      const id = projects.current.id;
      try { return await reloadDocument(id); }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes('Locate paper…')) throw error;
        return projects.retainedProject(id, error.message);
      }
    }
    const file = initial ?? (restoreLast ? await recents.last() : null);
    return file ? openDocument(file) : null;
  });
  handle('project:draft', async () => {
    const result = await dialog.showSaveDialog(window!, { title: 'Choose a folder for the new paper', defaultPath: path.join(app.getPath('documents'), 'new-paper.tex'), filters: [{ name: 'LaTeX or text source', extensions: ['tex', 'txt'] }] });
    if (result.canceled || !result.filePath) return null;
    return openDocument(await createDraftSource(result.filePath, app.getAppPath()));
  });
  async function toolSettingsState(): Promise<ToolSettingsState> {
    const saved = await tools.load();
    const managed = managedCodexLocation(app.getAppPath());
    return { settings: saved.settings, defaults: tools.defaults(), identity: setupIdentity(), runtimePath: runtime, notices: [...storageNotices, ...saved.notices], verifiedCodexVersions: [...verifiedCodexVersions], managedCodex: { version: managed.version, path: managed.path } };
  }
  const setupIdentity = () => ({ editorVersion: app.getVersion(), platform: process.platform, osVersion: process.getSystemVersion() });
  function reserveSetup() {
    if (windows.toolsBusy()) throw new Error('Finish or cancel active Codex, compilation, and PDF navigation before changing or checking setup.');
    setupBusy = true;
  }
  handle('setup:get', toolSettingsState);
  handle('setup:review-model', async input => {
    const model = codexModelIdSchema.nullable().parse(input); reserveSetup();
    try {
      const { settings } = await tools.load();
      const saved = await tools.save({ ...settings, codexModel: model });
      windows.setTools(saved);
      return toolSettingsState();
    } finally { setupBusy = false; }
  });
  handle('help:copy-review-prompt', input => { clipboard.writeText(z.string().min(1).max(20000).parse(input)); });
  handle('setup:choose', async input => {
    const tool = z.enum(['codex', 'latexmk']).parse(input);
    reserveSetup();
    try {
      return await tools.choose(tool, async () => {
        const name = tool === 'latexmk' && process.platform === 'win32' ? 'MiKTeX pdflatex.exe or TeX Live latexmk.exe' : tool;
        const result = await dialog.showOpenDialog(window!, { title: `Choose ${name}`, properties: ['openFile', 'showHiddenFiles'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      });
    } finally { setupBusy = false; }
  });
  handle('setup:discard', () => tools.discardSelections());
  handle('setup:save', async input => {
    const parsed = toolSettingsSchema.parse(input); reserveSetup();
    try {
      const saved = await tools.save(parsed);
      // All tool requests are excluded across the await above. Apply both paths
      // together, retaining the compiler's already verified PDF snapshots.
      windows.setTools(saved);
      return toolSettingsState();
    } finally { setupBusy = false; }
  });
  handle('setup:check', async input => {
    const parsed = toolSettingsSchema.parse(input); reserveSetup();
    try { return await tools.check(parsed); } finally { setupBusy = false; }
  });
  handle('setup:models', async input => {
    if (setupBusy || setupCatalogBusy) throw new Error('Wait for the current setup or model check.');
    // Catalog reads use a separate connection and never change running requests.
    setupCatalogBusy = true;
    const generation = setupCatalogGeneration;
    try {
      const parsed = await tools.authorize(input);
      if (parsed.codexSource === 'managed') await verifyManagedCodex(app.getAppPath());
      else await validateExecutable(parsed.codexPath);
      if (generation !== setupCatalogGeneration) throw new Error('Codex model check cancelled.');
      setupCatalog = new CodexClient(path.join(runtime, 'setup-models'), parsed.codexPath, parsed.codexSource === 'managed' ? managedCodexVersion : undefined, parsed.codexSource === 'managed' ? app.getAppPath() : undefined, codexHome(runtime));
      return await setupCatalog.listModels();
    } finally { setupCatalog = null; setupCatalogBusy = false; }
  });
  handle('setup:sign-in', async input => {
    reserveSetup();
    const generation = signInGeneration;
    try {
      const parsed = await tools.authorize(input);
      if (parsed.codexSource === 'managed') await verifyManagedCodex(app.getAppPath());
      else await validateExecutable(parsed.codexPath);
      if (generation !== signInGeneration) throw new Error('Codex sign-in cancelled.');
      signInClient = new CodexClient(path.join(runtime, 'setup-sign-in'), parsed.codexPath, parsed.codexSource === 'managed' ? managedCodexVersion : undefined, parsed.codexSource === 'managed' ? app.getAppPath() : undefined, codexHome(runtime));
      await signInClient.signIn(url => shell.openExternal(url));
    } finally { signInClient = null; setupBusy = false; }
  });
  function cancelSignIn() { signInGeneration++; return signInClient?.cancel(); }
  handle('setup:cancel-sign-in', cancelSignIn);
  handle('setup:copy-details', async input => {
    const parsed = toolSettingsSchema.parse(input); reserveSetup();
    try {
      const check = await tools.check(parsed), details = formatSetupDetails(setupIdentity(), check);
      clipboard.writeText(details);
      return { details, check };
    } finally { setupBusy = false; }
  });
  handle('source:export', async input => {
    const parsed = z.object({ name: z.string().max(500), text: z.string().max(8000000), format: z.enum(['tex', 'txt']).optional() }).parse(input);
    const extension = parsed.format ?? (parsed.name.toLowerCase().endsWith('.txt') ? 'txt' : 'tex');
    const name = path.basename(parsed.name).replace(/\.(?:tex|txt)$/i, '') + '-copy.' + extension;
    const result = await dialog.showSaveDialog(window!, { title: 'Export source to a new file', defaultPath: name, filters: [{ name: 'Source copy', extensions: [extension] }] });
    if (result.canceled || !result.filePath) return null;
    try { await writeSourceCopy(result.filePath, parsed.text); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('That file already exists. Choose a new filename; export never overwrites an existing file.'); throw error; }
    return result.filePath;
  });
  const reviewRecovery = new ReviewRecovery();
  handle('source:recover', async () => {
    reviewRecovery.clear();
    const result = await dialog.showOpenDialog(window!, { title: 'Recover a paper or select its document.json if the source is missing', properties: ['openFile'],
      filters: [{ name: 'Paper or recovery marker (document.json)', extensions: ['tex', 'txt', 'json'] }] });
    if (result.canceled) return null;
    const selected = result.filePaths[0];
    const file = path.basename(selected) === 'document.json' ? await paperForMarker(selected) : selected;
    const found = await inspectSourceRecovery(file);
    const verified = await reviewRecovery.offer(file);
    if (verified.offer) found.reviewOffer = verified.offer;
    if (verified.notice) found.notices.push(verified.notice);
    return found;
  });
  handle('source:restore-review', async token => {
    if (opening || slot.paper || projects.current) throw new Error('Return to Home and inspect recovery before restoring this review.');
    const id = z.string().uuid().parse(token), file = reviewRecovery.paperFor(id);
    opening = true;
    let claimed = false;
    try {
      claimed = await windows.claim(slot, await paperLocation(file));
      if (!claimed) throw new Error('Close this paper in its other window before restoring its review.');
      return await reviewRecovery.confirm(id);
    } finally {
      if (claimed) { slot.paper = null; slot.location = undefined; }
      opening = false;
    }
  });
  handle('project:demo', async () => {
    const dir = path.join(runtime, 'papers', `sample-${randomUUID().slice(0, 8)}`);
    await fs.mkdir(path.join(dir, '.modern-editor'), { recursive: true });
    await fs.copyFile(path.join(__dirname, 'fixtures/sample/main.tex'), path.join(dir, 'main.tex'));
    const review = reviewSchema.parse(JSON.parse(await fs.readFile(path.join(__dirname, 'fixtures/sample/review.json'), 'utf8')));
    await fs.writeFile(path.join(dir, '.modern-editor/review.json'), JSON.stringify(review, null, 2));
    return openDocument(path.join(dir, 'main.tex'));
  });
  handle('project:persist', input => projects.persist(input));
  handle('project:save', async input => {
    const result = await projects.save(input);
    // An atomic Save replaces the inode used to recognize hard-link aliases.
    try { const location = await projects.location(input.projectId); if (slot.paper === location.path) slot.location = location; }
    catch { /* The Save completed; a later claim will check the saved location again. */ }
    return result;
  });
  handle('project:engine', input => { const p = z.object({ projectId: z.string(), engine: engineSchema }).parse(input); return projects.setEngine(p.projectId, p.engine); });
  handle('project:review-model', (id, input) => {
    const { model } = z.object({ model: codexModelIdSchema.nullable().optional() }).strict().parse(input);
    return projects.setReviewModel(z.string().parse(id), model);
  });
  handle('project:review-settings', async input => {
    const p = z.object({ projectId: z.string(), settings: paperReviewSettingsSchema }).strict().parse(input);
    await projects.setPaperReviewSettings(p.projectId, p.settings);
  });
  handle('project:effort', input => { const p = z.object({ projectId: z.string(), effort: effortSchema }).parse(input); return projects.setEffort(p.projectId, p.effort); });
  handle('project:fast-mode', input => { const p = z.object({ projectId: z.string(), fastMode: fastModeSchema }).parse(input); return projects.setFastMode(p.projectId, p.fastMode); });
  handle('project:instructions', input => { const p = z.object({ projectId: z.string(), instructions: paperInstructionsSchema }).parse(input); return projects.setPaperInstructions(p.projectId, p.instructions); });
  handle('project:guidance', input => { const p = z.object({ projectId: z.string(), instructions: paperInstructionsSchema, preferences: editPreferencesSchema }).strict().parse(input); return projects.setPaperGuidance(p.projectId, p.instructions, p.preferences); });
  handle('project:workspace', input => { const p = z.object({ projectId: z.string(), workspace: workspaceSchema }).parse(input); return projects.setWorkspace(p.projectId, p.workspace); });
  const versionInput = z.object({ projectId:z.string(), versionId:z.string().regex(/^[a-f0-9]{64}$/) });
  handle('comparison:history', id => projects.versionHistory(z.string().parse(id)));
  handle('comparison:versions', id => projects.comparisonVersions(z.string().parse(id)));
  handle('comparison:initial-paste', input => { const p = textInput.strict().parse(input); return projects.captureInitialPaste(p.projectId, p.text); });
  handle('comparison:select', input => { const p = z.object({ projectId: z.string(), versionId: z.string().uuid() }).strict().parse(input); return projects.selectComparisonVersion(p.projectId, p.versionId); });
  handle('comparison:saved', input => { const p = versionInput.parse(input); return projects.compareSavedVersion(p.projectId,p.versionId); });
  handle('comparison:delete', input => { const p = versionInput.parse(input); return projects.deleteSavedVersion(p.projectId,p.versionId); });
  handle('comparison:budget', input => { const p = z.object({ projectId:z.string(), bytes:historyBudgetSchema }).parse(input); return projects.setHistoryBudget(p.projectId,p.bytes); });
  handle('comparison:pin', input => { const p = textInput.extend({ name: z.string().trim().min(1).max(200) }).parse(input); return projects.pinBaseline(p.projectId, p.name, p.text); });
  handle('comparison:choose', async id => {
    const projectId = z.string().parse(id); projects.get(projectId);
    const result = await dialog.showOpenDialog(window!, { title: 'Choose the original or an older version', properties: ['openFile'], filters: [{ name: 'LaTeX or text source', extensions: ['tex', 'txt'] }] });
    return result.canceled ? null : projects.baselineFromFile(projectId, result.filePaths[0]);
  });
  handle('project:reload', id => reloadDocument(z.string().parse(id)));
  handle('review:import', async input => {
    const parsed = textInput.parse(input); projects.get(parsed.projectId);
    const result = await dialog.showOpenDialog(window!, { title: 'Import comments from JSON', properties: ['openFile'], filters: [{ name: 'JSON review', extensions: ['json'] }] });
    return result.canceled ? null : projects.import(result.filePaths[0], parsed.projectId, parsed.text);
  });
  const changesInput = z.object({ projectId: z.string(), before: z.string().max(2000000), after: z.string().max(2000000), name: z.string().max(200), engine: engineSchema, presentation: z.enum(['markup', 'clean']).optional(), proposalId: z.string().max(200).optional(), interactive: z.boolean().optional(), layouts: z.record(z.string(), z.enum(['inline', 'paired'])).refine(v => Object.keys(v).length <= 100).optional(), arrangementId: z.string().uuid().optional(), selectedPaths: buildInputPathsSchema.optional() }).strict();
  handle('build:changes', input => changesPdf.build(changesInput.parse(input)));
  handle('build:changes-presentation', input => { const p = z.object({ projectId: z.string(), artifactId: z.string().uuid(), presentation: z.enum(['markup', 'clean']) }).strict().parse(input); return changesPdf.present(p.projectId, p.artifactId, p.presentation); });
  handle('codex:changes-plan', input => changesPdf.smartPlan(changesInput.parse(input), message => window?.webContents.send('codex:progress', message)));
  handle('codex:changes-visual', value => {
    const p = z.object({ projectId: z.string(), artifactId: z.string().uuid(), screenshots: z.array(z.object({ page: z.number().int().min(1).max(10000), dataUrl: chatImageSchema.shape.dataUrl }).strict()).min(1).max(3) }).strict().parse(value);
    const screenshots = p.screenshots.map(s => ({ page: s.page, dataUrl: normalizeChatImage({ id: randomUUID(), name: `comparison-page-${s.page}.png`, dataUrl: s.dataUrl }).dataUrl }));
    return changesPdf.checkVisual(p.projectId, p.artifactId, screenshots, message => window?.webContents.send('codex:progress', message));
  });
  handle('build:changes-inspect', input => { const p = z.object({ projectId: z.string(), artifactId: z.string().uuid() }).strict().parse(input); return changesPdf.inspect(p.projectId, p.artifactId); });
  handle('build:change-location', input => { const p = z.object({ projectId: z.string(), artifactId: z.string().uuid(), changeId: z.string().max(40) }).strict().parse(input); return changesPdf.locate(p.projectId, p.artifactId, p.changeId); });
  handle('build:arrange-preview', input => changesPdf.prepare(changesInput.parse(input)));
  handle('codex:arrange-changes', value => { const p = z.object({ input: changesInput, previewId: z.string().uuid() }).strict().parse(value); return changesPdf.arrange(p.input, p.previewId, message => window?.webContents.send('codex:progress', message)); });
  handle('build:compile', input => { const p = textInput.extend({ engine: engineSchema, purpose: z.enum(['paper', 'proposal']).optional(), selectedPaths: buildInputPathsSchema.optional(), limits: buildInputLimitsSchema.optional() }).strict().parse(input); return compiler.compile(p.projectId, p.text, p.engine, p.selectedPaths, p.limits, p.purpose); });
  handle('build:help-preview', input => { const p = textInput.strict().parse(input); return buildHelp.prepare(p.projectId, p.text); });
  handle('codex:build-help', input => { const p = textInput.extend({ previewId: z.string().uuid() }).strict().parse(input); return buildHelp.ask(p.projectId, p.text, p.previewId, message => window?.webContents.send('codex:progress', message)); });
  handle('build:inspect', input => { const p = textInput.extend({ buildId: z.string() }).parse(input); return compiler.inspect(p.projectId, p.buildId, p.text); });
  handle('build:validate', input => { const p = textInput.extend({ buildId: z.string() }).parse(input); return compiler.validate(p.projectId, p.buildId, p.text); });
  handle('build:pdf', id => compiler.pdf(z.string().parse(id)));
  const projectFiles = new ProjectFilesService(projects, compiler, references, path.join(runtime, 'help-chats'));
  handle('project:files', id => projectFiles.list(z.string().parse(id)));
  handle('project:file-action', async raw => {
    const p = z.object({ projectId: z.string(), id: z.string().uuid(), action: z.enum(['reveal', 'copy']) }).strict().parse(raw);
    const file = await projectFiles.resolve(p.projectId, p.id);
    if (p.action === 'copy') clipboard.writeText(file); else shell.showItemInFolder(file);
  });
  handle('build:export-pdf', async raw => {
    const p = z.object({ projectId: z.string(), buildId: z.string().uuid() }).strict().parse(raw);
    const snapshot = await compiler.exportPdf(p.projectId, p.buildId);
    const suffix = snapshot.purpose === 'comparison' ? '-changes' : snapshot.purpose === 'proposal' ? '-preview' : '';
    const result = await dialog.showSaveDialog(window!, { title: 'Save the displayed PDF snapshot', defaultPath: snapshot.name + suffix + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (result.canceled || !result.filePath) return null;
    projects.get(p.projectId);
    if (path.extname(result.filePath).toLowerCase() !== '.pdf') throw new Error('Choose a filename ending in .pdf.');
    await atomicWrite(result.filePath, snapshot.bytes);
    shell.showItemInFolder(result.filePath);
    return { path: result.filePath, purpose: snapshot.purpose, sourceHash: snapshot.sourceHash };
  });
  handle('build:locate', input => compiler.locatePdf(pdfRequestSchema.parse(input)));
  handle('build:locate-source', input => compiler.locateSource(sourceRequestSchema.parse(input)));
  handle('build:export-changes-source', async raw => {
    const p = z.object({ projectId: z.string(), artifactId: z.string().uuid() }).strict().parse(raw);
    const snapshot = changesPdf.exportSource(p.projectId, p.artifactId);
    const name = path.basename(snapshot.name, path.extname(snapshot.name)) + '-changes.tex';
    const result = await dialog.showSaveDialog(window!, { title: 'Save comparison LaTeX to a new file', defaultPath: name, filters: [{ name: 'LaTeX source', extensions: ['tex'] }] });
    if (result.canceled || !result.filePath) return null;
    projects.get(p.projectId);
    if (path.extname(result.filePath).toLowerCase() !== '.tex') throw new Error('Choose a filename ending in .tex.');
    try { await writeSourceCopy(result.filePath, snapshot.text); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('That file already exists. Choose a new filename; export never overwrites an existing file.'); throw error; }
    shell.showItemInFolder(result.filePath);
    return result.filePath;
  });
  handle('build:cancel', () => { buildHelp.cancel(); changesPdf.cancel(); compiler.cancel(); });
  handle('build:clear-old', ids => compiler.clearOldBuilds(z.array(z.string().uuid()).max(20).parse(ids)));
  handle('attachments:list', id => { const projectId = z.string().parse(id); projects.get(projectId); return attachments.inventory(projectId); });
  handle('attachments:choose', async input => {
    const p = z.object({ projectId: z.string(), folder: z.boolean() }).strict().parse(input); projects.get(p.projectId);
    const result = await dialog.showOpenDialog(window!, { title: p.folder ? 'Choose a folder to list references' : 'Choose local reference files', properties: p.folder ? ['openDirectory'] : ['openFile', 'multiSelections'], ...(p.folder ? {} : { filters: [{ name: 'Reference documents', extensions: ['pdf','tex','md','txt'] }] }) });
    return result.canceled ? null : attachments.grant(p.projectId, result.filePaths);
  });
  handle('attachments:preview', input => { const p = z.object({ projectId: z.string(), selections: attachmentSelectionsSchema }).strict().parse(input); projects.get(p.projectId); return attachments.preview(p.projectId, p.selections); });
  handle('attachments:remove', input => { const p = z.object({ projectId: z.string(), id: z.string().uuid() }).strict().parse(input); projects.get(p.projectId); return attachments.remove(p.projectId, p.id); });
  handle('attachments:clear', id => attachments.clear(z.string().parse(id)));
  handle('references:state', id => references.state(z.string().parse(id)));
  handle('references:project-folder', raw => { const p = z.object({ projectId: z.string(), enabled: z.boolean() }).strict().parse(raw); return references.setProjectFolder(p.projectId, p.enabled); });
  const contextIdSchema = z.object({ projectId: z.string(), id: z.string().uuid() }).strict();
  handle('references:paste', raw => { const p = z.object({ projectId: z.string(), input: pastedContextSchema }).strict().parse(raw); return references.paste(p.projectId, p.input); });
  handle('references:inspect-paste', raw => { const p = contextIdSchema.parse(raw); return references.inspectPaste(p.projectId, p.id); });
  handle('references:rename-paste', raw => { const p = contextIdSchema.extend({ name: pastedContextSchema.shape.name }).parse(raw); return references.renamePaste(p.projectId, p.id, p.name); });
  handle('references:copy-paste', async raw => { const p = contextIdSchema.parse(raw); clipboard.writeText((await references.inspectPaste(p.projectId, p.id)).text); });
  handle('references:add', async input => {
    const p = z.object({ projectId: z.string(), folder: z.boolean() }).strict().parse(input); projects.get(p.projectId);
    const result = await dialog.showOpenDialog(window!, { title: p.folder ? 'Attach a reference folder for this paper' : 'Attach reference files for this paper', properties: p.folder ? ['openDirectory'] : ['openFile', 'multiSelections'], ...(p.folder ? {} : { filters: [{ name: 'Reference documents', extensions: ['pdf','tex','md','markdown','txt'] }] }) });
    return result.canceled ? null : references.add(p.projectId, result.filePaths);
  });
  handle('references:change', input => { const p = z.object({ projectId: z.string(), id: z.string().uuid(), enabled: z.boolean().nullable() }).strict().parse(input); return references.change(p.projectId, p.id, p.enabled); });
  handle('references:sources', id => references.history(z.string().parse(id)));
  handle('codex:feedback', input => codex.convertFeedback(feedbackRequestSchema.parse(input), message => window?.webContents.send('codex:progress', message)));
  handle('feedback:prepare', input => codex.prepareFeedback(prepareFeedbackSchema.parse(input)));
  handle('codex:feedback-resume', input => codex.resumeFeedback(resumeFeedbackSchema.parse(input), message => window?.webContents.send('codex:progress', message)));
  handle('feedback:list', id => codex.feedback.list(z.string().parse(id)));
  handle('codex:reconnect-review', input => codex.conversations.reconnect(z.string().parse(input)));
  handle('codex:conversation', input => codex.conversations.state(z.string().parse(input)));
  handle('codex:conversation-history', input => { const p = z.object({ projectId: z.string(), conversationId: z.string().uuid(), offset: z.number().int().min(0).max(1000).default(0) }).strict().parse(input); return codex.conversations.history(p.projectId, p.conversationId, p.offset); });
  handle('codex:conversation-turn', input => { const p = z.object({ projectId: z.string(), conversationId: z.string().uuid(), requestId: z.string().uuid() }).strict().parse(input); return codex.conversations.inspect(p.projectId, p.conversationId, p.requestId); });
  handle('codex:conversation-exchange', input => { const p = z.object({ projectId: z.string(), conversationId: z.string().uuid(), requestId: z.string().uuid() }).strict().parse(input); return codex.conversations.exchange(p.projectId, p.conversationId, p.requestId); });
  handle('sections:saved', id => codex.savedSectionReview(z.string().parse(id)));
  handle('sections:begin', (id, draft) => codex.beginSectionReview(z.string().parse(id), sectionDraftSchema.parse(draft)));
  handle('sections:fresh-saved', (id, runId) => codex.freshSectionReview(z.string().parse(id), z.string().uuid().parse(runId)));
  handle('codex:review', input => { const p = textInput.extend({ sectionRunId: z.string().uuid().optional(), reassessCommentId: z.string().min(1).max(200).optional(), from: z.number().int().nonnegative(), to: z.number().int().nonnegative(), changesSince: z.string().regex(/^[a-f0-9]{64}$/).optional(), instructions: z.string().max(10000), conversationMode: z.enum(['continue', 'fresh']).optional(), localEditsOnly: z.boolean().optional(), autoAddComments: z.boolean().optional(), attachmentPreviewId: attachmentPreviewIdSchema.optional(), requestId: z.string().uuid().optional() }).parse(input);
    return codex.review(p, message => window?.webContents.send('codex:progress', message), () => window?.webContents.send('codex:review-result', p.projectId));
  });
  handle('codex:reply', input => { const p = textInput.extend({ comment: commentSchema, message: z.string().min(1).max(10000), attachmentPreviewId: attachmentPreviewIdSchema.optional(), requestId: z.string().uuid().optional(), deeper: z.boolean().optional(), action: replyActionSchema.optional() }).parse(input); return codex.reply(p, message => window?.webContents.send('codex:progress', message)); });
  handle('codex:repair-anchors', input => codex.repairAnchors(anchorRepairRequestSchema.parse(input), message => window?.webContents.send('anchors:progress', message)));
  handle('anchors:cancel', () => codex.cancelAnchorRepair());
  handle('codex:waiting', id => codex.results.list(z.string().parse(id)));
  handle('codex:request-results', input => { const p = z.object({ projectId: z.string(), requestIds: z.array(z.string().uuid()).min(1).max(500) }).strict().parse(input); return codex.results.forRequests(p.projectId, p.requestIds); });
  handle('chat:pending', () => helpChat.pending());
  handle('chat:pending-reply', id => helpChat.pendingReply(z.string().regex(/^[a-f0-9]{64}$/).parse(id)));
  handle('chat:recover', async input => {
    const p = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(['retry', 'copy', 'discard']) }).strict().parse(input);
    if (p.action === 'copy') { clipboard.writeText(JSON.stringify(helpChat.pendingReply(p.id), null, 2)); return; }
    await helpChat.recover(p.id, p.action);
  });
  handle('chat:state', input => helpChat.state(chatScopeSchema.parse(input)));
  handle('chat:clear', input => helpChat.clear(chatScopeSchema.parse(input)));
  handle('chat:retry', input => helpChat.retry(chatScopeSchema.parse(input)));
  handle('chat:preview', input => {
    const parsed = chatInputSchema.parse(input);
    parsed.images = parsed.images.map(normalizeChatImage);
    return helpChat.preview(parsed);
  });
  handle('codex:chat', input => {
    const parsed = chatScopeSchema.extend({ previewId: z.string().uuid() }).strict().parse(input);
    return helpChat.send({ projectId: parsed.projectId }, parsed.previewId, message => window?.webContents.send('chat:progress', message), projectId => window?.webContents.send('codex:review-result', projectId));
  });
  handle('chat:cancel', () => helpChat.cancel());
  handle('codex:acknowledge', input => { const p = z.object({ projectId: z.string(), resultId: z.string().uuid(), outcome: z.enum(['adopted', 'dismissed']) }).parse(input); return codex.results.acknowledge(p.projectId, p.resultId, p.outcome); });
  handle('codex:cancel', () => { buildHelp.cancel(); changesPdf.cancel(); return codex.cancel(); });
  handle('codex:preamble', input => codex.preamble(preambleRequestSchema.parse(input), message => window?.webContents.send('codex:progress', message)));
  function cancelSetupCatalog() { setupCatalogGeneration++; return setupCatalog?.cancel(); }
  async function settleWindowWork() {
    debugSuspended = true;
    try {
    changesPdf.cancel();
    await Promise.all([compiler.stop(), helpChat.cancel(), codex.cancel(), codex.cancelAnchorRepair(), references.stop(), attachments.stop(), cancelSetupCatalog(), cancelSignIn()]);
    // A finished model process can still have an answer being validated/written.
    await Promise.all([changesPdf.settle(), codex.settle(), helpChat.settle(), references.settle()]); await projects.settle();
    await debugCapture; await debug.settle();
    } finally { debugSuspended = false; }
  }
  handle('project:close', async id => {
    const projectId = z.string().parse(id); projects.get(projectId);
    leavingPaper = true;
    try {
      await settleWindowWork(); await Promise.all([...activeRequests]);
      await projects.close(projectId, windows.otherPaper(slot)); slot.paper = null;
      windows.refreshTitles();
    } finally { leavingPaper = false; }
  });
  const cleanupOptions = z.object({ mode: z.enum(['temporary', 'forget']), days: z.union([z.literal(7), z.literal(30), z.literal(90)]) }).strict();
  handle('project:cleanup-reserve', () => windows.reserveCleanup(slot));
  async function dataOperation<T>(action: () => Promise<T>) {
    if (cleanupBusy) throw new Error('Wait for cleanup inspection to finish.');
    windows.reserveCleanup(slot);
    cleanupBusy = true; cleanupLocked = true;
    try { await settleWindowWork(); await Promise.all([...activeRequests]); return await action(); }
    finally { cleanupBusy = false; debugSuspended = true; }
  }
  handle('data:list', input => { const options = cleanupOptions.parse(input); return dataOperation(() => dataCleanup.list(options.mode, options.days)); });
  handle('data:choose', input => {
    const options = cleanupOptions.parse(input);
    return dataOperation(async () => {
      const result = await dialog.showOpenDialog(window!, { title: 'Choose a paper to inspect its ME data', properties: ['openFile'], filters: [{ name: 'Source documents', extensions: ['tex', 'txt'] }] });
      if (result.canceled || !result.filePaths[0]) return null;
      dataCleanup.add(await fs.realpath(result.filePaths[0]), true);
      return dataCleanup.list(options.mode, options.days);
    });
  });
  handle('data:preview', input => {
    const options = cleanupOptions.extend({ ids: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(100) }).parse(input);
    return dataOperation(async () => { const preview = await dataCleanup.preview(options.ids, options.mode, options.days); cleanupPapers = preview.papers ?? []; return preview; });
  });
  handle('data:confirm', input => {
    const id = z.string().uuid().parse(input);
    if (!cleanupLocked) throw new Error('Preview the files before cleanup.');
    return dataOperation(async () => {
      const result = await projectCleanup.confirm('selected-papers', id); cleanupArchive = result.archivePath;
      for (const paper of cleanupPapers) references.forgetCached(paper);
      return result;
    });
  });
  handle('project:cleanup-preview', async id => {
    const projectId = z.string().parse(id); projects.get(projectId);
    if (cleanupBusy) throw new Error('Cleanup is already finishing.');
    windows.reserveCleanup(slot);
    cleanupLocked = true; cleanupBusy = true;
    try { await settleWindowWork(); await Promise.all([...activeRequests]); return await projectCleanup.preview(projectId); }
    finally { cleanupBusy = false; debugSuspended = true; }
  });
  handle('project:cleanup-cancel', () => {
    if (cleanupBusy) throw new Error('Cleanup is already finishing.');
    projectCleanup.cancel(); cleanupLocked = false; debugSuspended = false; windows.releaseCleanup(slot);
  });
  handle('project:cleanup-confirm', async input => {
    const value = z.object({ projectId: z.string(), previewId: z.string().uuid() }).strict().parse(input);
    if (!cleanupLocked || cleanupBusy) throw new Error('Preview the files before clearing editing data.');
    cleanupBusy = true;
    try {
      const paper = projects.get(value.projectId).path;
      const result = await projectCleanup.confirm(value.projectId, value.previewId);
      cleanupArchive = result.archivePath;
      references.forgetCached(paper);
      try { await projects.close(value.projectId); }
      catch (error) { projects.current = null; result.warning = [result.warning, `The last-opened pointer could not be cleared: ${String(error)} The source may reopen on restart.`].filter(Boolean).join(' '); }
      slot.paper = null;
      windows.refreshTitles();
      return result;
    } finally { cleanupBusy = false; }
  });
  handle('project:cleanup-open-archive', async () => { if (cleanupArchive) { const error = await shell.openPath(cleanupArchive); if (error) throw new Error(error); } });
  async function finishClose() {
    if (cleanupBusy) throw new Error('Wait for cleanup to finish before closing the window.');
    projectCleanup.cancel(); cleanupLocked = false;
    await settleWindowWork();
    await Promise.all([...activeRequests]);
    const remaining = windows.otherPaper(slot);
    if (slot.closing && !windows.isQuitting && projects.current && remaining) {
      await recents.replaceLast(projects.current.path, remaining);
    }
  }
  handle('window:close-ready', async () => { if (slot.closing) { await finishClose(); windows.ready(slot); } });
  handle('window:close-failed', message => windows.failed(slot, z.string().max(4000).parse(message)));
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) tools.discardSelections(); });
  window.webContents.on('render-process-gone', () => {
    slot.crashed = true; tools.discardSelections();
    void finishClose().then(() => { if (slot.closing) windows.ready(slot); }).catch(e => { if (slot.closing) windows.failed(slot, String(e)); });
  });
  window.webContents.on('did-finish-load', () => { slot.crashed = false; });
    // Capture only this app's visible content, never the desktop or other apps.
    let capturing = false, lastCapture = 0;
    const debugTimer = setInterval(() => { if (capturing || debugSuspended) return; debugCapture = (async () => {
      if (debugSuspended || capturing || window.isDestroyed() || !window.isFocused() || !window.isVisible() || window.isMinimized() || slot.closing) return;
      capturing = true;
      try {
        const generation = debug.captureGeneration;
        const state = await debug.state();
        if (generation !== debug.captureGeneration || debugSuspended || !state.settings.enabled || !state.settings.screenshots || Date.now() - lastCapture < state.settings.screenshotSeconds * 1000) return;
        lastCapture = Date.now();
        const pixels = await window.webContents.capturePage();
        const bytes = pixels.resize({ width: Math.min(pixels.getSize().width, 1600) }).toJPEG(85);
        await debug.recordWindowScreenshot(generation, bytes);
      } catch { /* Debug capture must never interrupt editing or closing. */ }
      finally { capturing = false; }
    })(); }, 10000);

  window.once('closed', () => { clearInterval(debugTimer); tools.discardSelections(); });
  return { handlers, openPaper: () => projects.current?.path, setTools(saved: ToolSettings) {
      compiler.setLatexmk(saved.latexmkPath);
      for (const client of codexClients) {
        client.setBinary(saved.codexPath, saved.codexSource === 'managed' ? managedCodexVersion : undefined, saved.codexSource === 'managed' ? app.getAppPath() : undefined);
        client.setModel(saved.codexModel ?? null);
      }
    }, changingSetup: () => setupBusy, toolsBusy: () => setupBusy || setupCatalogBusy || activeToolOperations > 0 || compiler.isBusy || codexClients.some(client => client.isBusy), prepareAfterCrash: finishClose };
}
