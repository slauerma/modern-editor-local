import { checkMissingReview, finishPublishedReview } from './review-recovery.ts';
import { reviewSections, savedSectionReviewSchema, sectionDraftSchema, type SectionDraft, type SavedSectionReview } from '../shared/section-review.ts';
import { codexModelIdSchema } from '../shared/codex-models.ts';
import { ChangeJournal } from './change-journal.ts';
import { legacyContextFiles, RecentProjectStore } from './recent-projects.ts';
import { paperLocation, type FileIdentity, type PaperLocation } from './paper-location.ts';
import { fileIdentity, fileIdentitySchema } from './file-identity.ts';
import { comparisonVersions, keepComparisonVersion, readComparisonVersion } from './comparison-versions.ts';
import { listVersions, savedVersion, deleteVersion, setVersionBudget, pruneVersions, recordSaveCheckpoints, completeSaveCheckpoints, originalSaveVersion } from './version-history.ts';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { bufferSchema, reviewSchema, commentSchema, engineSchema, effortSchema, fastModeSchema, baselineSchema, paperInstructionsSchema, workspaceSchema } from '../shared/contracts.ts';
import { defaultPaperReviewSettings, paperReviewSettingsSchema, type PaperReviewSettings } from '../shared/contracts.ts';
import type { Project, Review, BufferInput, Engine, Effort, Baseline, WorkspaceState } from '../shared/contracts.ts';
import { editPreferencesSchema, defaultEditPreferences, type EditPreferences } from '../shared/paper-guidance.ts';
import { prepareDocumentState, readStateFile } from './document-state.ts';
import { adoptComment, anchorReview } from '../shared/review.ts';
import { assertRecoveryFits, serializeJSON } from '../shared/persistence.ts';
import { atomicWrite, digest, exists, finishWindowsSourceSave, normalize, privateDirectory, readJSON, readRegularFile, windowsSourceSave, writeJSON } from './files.ts';
import { editedSourceBytes } from './source-bytes.ts';
import { assertBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';

type Recovery = { schemaVersion: 1; baseDiskHash: string; targetDiskHash?: string; windowsOriginal?: FileIdentity; text: string; review: Review; revision?: number };
async function readProjectSource(file: string, identity: BuildDirectoryIdentity, selectedFile?: FileIdentity) {
  await assertBuildDirectory(path.dirname(file), identity);
  const stat = await fs.lstat(file, { bigint: true });
  await assertBuildDirectory(path.dirname(file), identity);
  const bytes = await readRegularFile(file, 2000000, selectedFile ?? stat);
  await assertBuildDirectory(path.dirname(file), identity);
  return bytes;
}
async function readRecovery(file: string, rootFile: string): Promise<Recovery | null> {
  if (!(await exists(file))) return null;
  const saved = await readJSON(file) as Recovery;
  const review = reviewSchema.parse(saved.review);
  if (saved.schemaVersion !== 1 || typeof saved.text !== 'string' || saved.text.length > 2000000 ||
      !/^[a-f0-9]{64}$/.test(saved.baseDiskHash) || (saved.targetDiskHash !== undefined && !/^[a-f0-9]{64}$/.test(saved.targetDiskHash)) || review.rootFile !== rootFile ||
      (saved.windowsOriginal !== undefined && !fileIdentitySchema.safeParse(saved.windowsOriginal).success) ||
      (saved.revision !== undefined && (!Number.isSafeInteger(saved.revision) || saved.revision < 0))) throw new Error('Invalid saved recovery data.');
  return { ...saved, review };
}
function recoveryIdentity(bytes: Buffer) {
  try {
    const saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (saved.schemaVersion === 1 && typeof saved.text === 'string' && /^[a-f0-9]{64}$/.test(saved.baseDiskHash) &&
        (saved.revision === undefined || Number.isSafeInteger(saved.revision) && saved.revision >= 0) && reviewSchema.safeParse(saved.review).success) {
      // Keep every source, proposal, note, decision and message field, including
      // unknown fields. Only these two writer-generated bookkeeping values vary
      // on an otherwise unchanged Save. Archive bytes themselves stay untouched.
      return digest(JSON.stringify({ ...saved, revision: undefined, review: { ...saved.review, updatedAt: undefined } }));
    }
  } catch { /* Preserve malformed records byte-for-byte with their own identity. */ }
  return digest(bytes);
}
function draftIdentity(review: Review, sourceHash = review.sourceHash) {
  return digest(JSON.stringify({ ...review, sourceHash, updatedAt: undefined }));
}
// A second writer can advance the durable revision while this window is
// open. Older records without a revision and malformed JSON still go through
// the normal byte-for-byte archive path before replacement.
async function storedRevision(file: string, rootFile: string): Promise<number> {
  let saved;
  try { saved = await readJSON(file) as Partial<Recovery> | null; }
  catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  return saved?.schemaVersion === 1 && saved.review?.rootFile === rootFile &&
    Number.isSafeInteger(saved.revision) && saved.revision! >= 0 ? saved.revision! : 0;
}
async function retainRecovery(file: string) {
  if (await exists(file)) {
    const bytes = await readRegularFile(file);
    const identity = recoveryIdentity(bytes);
    let target = path.join(path.dirname(file), `conflict-${identity}-${path.basename(file)}`);
    if (await exists(target)) {
      if (recoveryIdentity(await readRegularFile(target)) === identity) return;
      // An altered archive must neither replace nor hide this recovery state.
      target = path.join(path.dirname(file), `conflict-${randomUUID()}-${path.basename(file)}`);
    }
    await atomicWrite(target, bytes);
  }
}
// A storage target applies to every paper in a folder. Save, recovery, pinned
// comparisons and pruning must see one another's completed protection changes.
const folderWrites = new Map<string, Promise<void>>();
export class ProjectService {
  current: Project | null = null;
  readonly changeJournal = new ChangeJournal();
  private recoveryRevision = 0;
  private lastDraftIdentity: string | null = null;
  private openedDirectory: { projectId: string; location: PaperLocation; contextOwner?: string } | null = null;
  private retainedDraft: { id: string; diskHash: string; text: string; review: Review } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  readonly cache: string;
  private readonly writeAtomic: typeof atomicWrite;
  readonly recentProjects: RecentProjectStore;
  constructor(cache: string, writeAtomic = atomicWrite, recentProjects = new RecentProjectStore(cache)) { this.cache = cache; this.writeAtomic = writeAtomic; this.recentProjects = recentProjects; }
  private serial<T>(action: () => Promise<T>, openingFolder?: string): Promise<T> {
    const run = async () => {
      const folder = openingFolder ?? this.openedDirectory?.location.directory.path;
      if (!folder) return action();
      const pending = (folderWrites.get(folder) ?? Promise.resolve()).then(action);
      const settled = pending.then(() => {}, () => {});
      folderWrites.set(folder, settled);
      try { return await pending; }
      finally { if (folderWrites.get(folder) === settled) folderWrites.delete(folder); }
    };
    const pending = this.queue.then(run); this.queue = pending.catch(() => {}); return pending;
  }
  async settle() { await this.queue; }
  get(projectId: string) {
    if (!this.current || this.current.id !== projectId) throw new Error('This paper is no longer open.');
    return this.current;
  }
  contextOwner(projectId: string) {
    this.get(projectId);
    const opened = this.openedDirectory;
    if (opened?.projectId !== projectId || !opened.contextOwner) throw new Error('Saved paper context could not be verified. Check local editor storage and reopen the paper.');
    return opened.contextOwner;
  }
  async location(projectId: string): Promise<PaperLocation> {
    const p = this.get(projectId), opened = this.openedDirectory;
    if (!opened || opened.projectId !== projectId) throw new Error('The opened paper folder identity is unavailable. Reopen the paper.');
    const current = await paperLocation(p.path, opened.location.directory, opened.location.fileIdentity);
    this.get(projectId);
    opened.location = current;
    return structuredClone(current);
  }
  async assertDirectory(projectId: string) { return (await this.location(projectId)).directory; }
  private async dirs(p: Project) {
    await this.assertDirectory(p.id);
    const home = await prepareDocumentState(p.path, true);
    return { home, recovery: await privateDirectory(home, 'recovery') };
  }
  async stateDirectory(projectId: string) { return (await this.dirs(this.get(projectId))).home; }
  async open(selected: string | PaperLocation, reloadingId?: string): Promise<Project> { return this.serial(async () => {
    if (reloadingId) this.get(reloadingId);
    const requested = typeof selected === 'string' ? await fs.realpath(selected) : selected.path;
    if (!['.tex', '.txt'].includes(path.extname(requested).toLowerCase())) throw new Error('Choose a .tex or .txt document.');
    const expected = typeof selected === 'string' ? undefined : selected;
    const location = await paperLocation(requested, expected?.directory, expected?.fileIdentity);
    const actual = location.path, directoryIdentity = location.directory;
    const bytes = await readProjectSource(actual, directoryIdentity, location.fileIdentity);
    if (bytes.length > 2000000) throw new Error('This first version supports source files up to 2 MB.');
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
    const bom = bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])) ? '\uFEFF' : '';
    const text = normalize(raw), name = path.basename(actual), diskHash = digest(bytes);
    const notices: string[] = [];
    let recoveryRevision = 0;
    let review: Review = { schemaVersion: 1, rootFile: name, sourceHash: digest(text), activeId: null, comments: [], updatedAt: new Date().toISOString() };
    const defaults = defaultPaperReviewSettings();
    const p: Project = { id: randomUUID(), path: actual, name, text, diskHash, review, notices, recovered: false, engine: defaults.engine, effort: defaults.effort, fastMode: defaults.fastMode, paperInstructions: '', baseline: null };
    const home = await prepareDocumentState(actual, false, notices);
    if (await exists(home)) {
      if ((await fs.lstat(home)).isSymbolicLink()) throw new Error('The review directory is a symbolic link. Choose a paper with a local review directory.');
      const workspaceFile = path.join(home, 'workspace.json');
      if (await exists(workspaceFile)) {
        try {
          const record = await readJSON(workspaceFile, 16000) as { rootFile: string; workspace: unknown };
          if (record.rootFile !== name) throw new Error('Different root document');
          p.workspace = workspaceSchema.parse(record.workspace);
        } catch { notices.push('The saved workspace could not be restored. Its file was kept; source and review recovery are independent.'); }
      }
      const settingsFile = path.join(home, 'settings.json');
      if (await exists(settingsFile)) {
        try {
          const settings = await readJSON(settingsFile) as { rootFile: string; engine: unknown; reviewModel?: string | null; effort?: unknown; fastMode?: unknown; paperInstructions?: unknown; editPreferences?: unknown };
          if (settings.rootFile !== name) throw new Error('Different root document');
          p.engine = engineSchema.parse(settings.engine);
          p.reviewModel = codexModelIdSchema.nullable().optional().parse(settings.reviewModel);
          p.effort = effortSchema.parse(settings.effort ?? defaults.effort);
          p.fastMode = fastModeSchema.parse(settings.fastMode ?? defaults.fastMode);
          const instructions = paperInstructionsSchema.parse(settings.paperInstructions ?? '');
          if (instructions) {
            let confirmed = false;
            try {
              const marker = await readJSON(path.join(this.cache, 'paper-guidance', digest(actual) + '.json'), 16384) as { paper: string; digest: string };
              confirmed = marker.paper === actual && marker.digest === this.guidanceDigest(directoryIdentity, instructions);
            } catch { /* A missing or unreadable local confirmation leaves the text available for inspection. */ }
            if (confirmed) p.paperInstructions = instructions;
            else {
              p.unconfirmedInstructions = instructions;
              notices.push('This folder contains paper instructions. Inspect them in Review → More options → Paper instructions before using them with Codex.');
            }
          }
          p.editPreferences = editPreferencesSchema.parse(settings.editPreferences ?? {});
        } catch { notices.push('Some saved paper settings could not be used. Check the review instructions and selectors; the settings file was kept.'); }
      }
      const baselineFile = path.join(home, 'baseline.json');
      if (await exists(baselineFile)) {
        try {
          const baseline = baselineSchema.parse(JSON.parse((await readStateFile(baselineFile)).toString('utf8')));
          if (baseline.rootFile !== name || digest(baseline.text) !== baseline.sourceHash) throw new Error('Baseline identity mismatch');
          p.baseline = baseline;
        } catch { notices.push('The saved comparison version could not be read. It was kept; choose a comparison version again.'); }
      }
      const sidecar = path.join(home, 'review.json');
      if (await exists(sidecar)) {
        let savedReview;
        try { savedReview = await readJSON(sidecar); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new Error('The saved review could not be read. From Home choose Actions → Recover source… and select this paper to check for a matching complete review. The damaged file was kept.');
        }
        const checkedReview = reviewSchema.safeParse(savedReview);
        if (!checkedReview.success) throw new Error('The saved review is invalid. From Home choose Actions → Recover source… and select this paper to check for a matching complete review. The damaged file was kept.');
        review = checkedReview.data;
        if (review.rootFile !== name) throw new Error(`Cannot open ${name}: its saved review belongs to ${review.rootFile}. Existing files were preserved.`);
        await finishPublishedReview(actual);
      } else await checkMissingReview(actual);
      const recoveryDir = path.join(home, 'recovery');
      if (await exists(recoveryDir)) {
        if ((await fs.lstat(recoveryDir)).isSymbolicLink()) throw new Error('The recovery directory must not be a symbolic link.');
        const saveFile = path.join(recoveryDir, 'save.json'), sessionFile = path.join(recoveryDir, 'session.json');
        // Read both before changing either. The sequence survives restarts and includes review-only edits.
        const pending = await readRecovery(saveFile, name), saved = await readRecovery(sessionFile, name);
        await finishWindowsSourceSave(windowsSourceSave(recoveryDir, pending), diskHash);
        recoveryRevision = Math.max(pending?.revision ?? 0, saved?.revision ?? 0);
        const legacyOrder = !!pending && !!saved && (pending.revision === undefined || saved.revision === undefined);
        const latest = pending && (!saved || legacyOrder || pending.revision! >= saved.revision!) ? pending : saved;
        const committed = !!pending && (pending.targetDiskHash ?? digest(bom + pending.text.replace(/\n/g, lineEnding))) === diskHash;
        // A source rename can commit and then report an error before the in-memory base hash advances.
        // Only this matching journal proves that a newer session can be rebased onto those source bytes.
        const compatible = latest && (latest.baseDiskHash === diskHash ||
          (committed && latest.baseDiskHash === pending!.baseDiskHash));
        if (latest && compatible) {
          p.text = latest.text; review = latest.review; p.recovered = latest.text !== text;
          if (pending) {
            // Parsing a compact legacy record can add defaults and indentation.
            // Validate both replacements before retaining or replacing anything.
            assertRecoveryFits(latest.text, review);
            const sessionJSON = serializeJSON({ ...latest, baseDiskHash: diskHash, revision: recoveryRevision });
            const reviewJSON = serializeJSON(review);
            // Retain alternatives first, then install the chosen pair; remove the journal last.
            await retainRecovery(saveFile);
            if (saved && (saved.text !== latest.text || JSON.stringify(saved.review) !== JSON.stringify(latest.review))) await retainRecovery(sessionFile);
            await atomicWrite(sessionFile, sessionJSON);
            await atomicWrite(sidecar, reviewJSON);
            await fs.unlink(saveFile);
            notices.push('Reconciled an interrupted save; earlier recovery records were retained.');
            if (legacyOrder) notices.push('Legacy recovery ordering is uncertain. Both records were retained in the recovery folder.');
          }
          if (p.recovered) notices.push('Restored unsaved source and its review together.');
        } else if (latest) notices.push('Recovery conflicts with the current file. The file changed outside the editor; recovery was kept but not applied.');
      }
    }
    p.review = anchorReview(p.text, review, review.sourceHash === digest(p.text));
    await fs.mkdir(this.cache, { recursive: true });
    await assertBuildDirectory(path.dirname(actual), directoryIdentity);
    let contextOwner: string | undefined;
    try { contextOwner = await this.recentProjects.contextOwner(actual, directoryIdentity, true); }
    catch { p.notices.push('Saved paper context could not be verified. References and conversations are unavailable. Earlier records and shortcuts were kept.'); }
    if (contextOwner && contextOwner !== actual && (await legacyContextFiles(this.cache, actual)).length) {
      p.notices.push('Earlier references or conversations at this path could not be matched to this folder. Those files were kept. Reattach any references you want to use here.');
    }
    if (contextOwner) await this.recentProjects.rememberLast(location);
    await assertBuildDirectory(path.dirname(actual), directoryIdentity);
    this.openedDirectory = { projectId: p.id, location, contextOwner };
    // Opening is a comparison checkpoint, independent of Save and the pinned baseline.
    p.sessionBaseline = baselineSchema.parse({ schemaVersion: 1, rootFile: p.name, name: 'Session start', text: p.text, sourceHash: digest(p.text), createdAt: new Date().toISOString(), sourcePath: null });
    this.current = p; this.recoveryRevision = recoveryRevision;
    this.lastDraftIdentity = draftIdentity(p.review, digest(p.text));
    try { const dirs = await this.dirs(p); await writeJSON(path.join(dirs.home, 'session-start.json'), p.sessionBaseline); }
    catch { p.notices.push('The session comparison is available in memory, but its checkpoint could not be saved.'); }
    try { await this.changeJournal.open((await this.dirs(p)).home, p.text, p.review.comments); }
    catch { this.changeJournal.notice = 'Reason recording is unavailable; exact comparison still works.'; }
    this.retainedDraft = null;
    try { if (contextOwner) await this.recentProjects.record(actual, directoryIdentity, location.fileIdentity); }
    catch { p.notices.push('The paper opened, but the recent-project list could not be updated. Use Open paper to find it again.'); }
    return structuredClone(p);
  }, typeof selected === 'string' ? path.resolve(path.dirname(selected)) : selected.directory.path); }
  async resume() {
    const saved = await this.recentProjects.last();
    return saved ? this.open(saved) : null;
  }
  async reload(id: string, claim: (location: PaperLocation) => Promise<boolean>) {
    const location = await this.location(id);
    if (!await claim(location)) throw new Error('Another window owns this paper. Use Locate paper… to select its location.');
    return this.open(location, id);
  }
  retainedProject(projectId: string, notice: string) {
    const project = structuredClone(this.get(projectId)), draft = this.retainedDraft;
    if (draft?.id === projectId && draft.diskHash === project.diskHash) { project.text = draft.text; project.review = structuredClone(draft.review); project.recovered = true; }
    project.notices.push(notice);
    return project;
  }
  async close(projectId: string, next: PaperLocation | null = null) { return this.serial(async () => {
    this.get(projectId);
    // Forget only automatic reopening, after recovery has been flushed by the
    // renderer. Keep every source, review, version and recovery record in place.
    await this.recentProjects.replaceLast(this.get(projectId).path, next, this.writeAtomic);
    this.current = null; this.openedDirectory = null; this.retainedDraft = null;
    this.recoveryRevision = 0;
    this.lastDraftIdentity = null;
  }); }
  async savedSectionReview(id: string): Promise<SavedSectionReview | null> {
    const p = this.get(id), home = await this.stateDirectory(id);
    try {
      const record = savedSectionReviewSchema.parse(await readJSON(path.join(home, 'section-review.json')));
      if (record.rootFile !== p.name || record.completed > record.total || reviewSections(record.text).length !== record.total) throw new Error('The saved section review does not match this paper.');
      return record.completed === record.total ? null : record;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  beginSectionReview(id: string, draft: SectionDraft, conversationId: string) { return this.serial(async () => {
    const p = this.get(id), checked = sectionDraftSchema.parse(draft);
    const record = { ...checked, rootFile: p.name, id: randomUUID(), conversationId, startedAt: new Date().toISOString(), completed: 0, total: reviewSections(checked.text).length };
    await writeJSON(path.join(await this.stateDirectory(id), 'section-review.json'), record);
    return record;
  }); }
  rebindSectionReview(id: string, runId: string, conversationId: string) { return this.serial(async () => {
    const previous = await this.savedSectionReview(id);
    if (!previous || previous.id !== runId) throw new Error('Section progress changed. Reopen Review to see the saved draft.');
    const record = savedSectionReviewSchema.parse({ ...previous, conversationMode: 'fresh', conversationId });
    await writeJSON(path.join(await this.stateDirectory(id), 'section-review.json'), record);
    return record;
  }); }
  async sectionForRequest(id: string, runId: string, text: string, from: number, to: number) {
    const record = await this.savedSectionReview(id);
    const section = record && reviewSections(record.text)[record.completed];
    if (!record || record.id !== runId || record.text !== text || section?.from !== from || section.to !== to) throw new Error('Section progress changed. Reopen Review to resume the saved draft.');
    if (!record.conversationId) throw new Error('This older section checkpoint did not record its conversation. Choose Start fresh review of saved draft in Review.');
    return record;
  }
  finishSection(id: string, record: SavedSectionReview) { return this.serial(async () => {
    const current = await this.savedSectionReview(id);
    if (current?.id !== record.id || current.conversationId !== record.conversationId || current.completed !== record.completed) throw new Error('Section progress changed. Your completed comments are available in History or waiting results.');
    await writeJSON(path.join(await this.stateDirectory(id), 'section-review.json'), { ...current, completed: current.completed + 1 });
  }); }
  private checked(input: BufferInput) {
    const parsed = bufferSchema.parse(input), p = this.get(parsed.projectId);
    if (parsed.review.rootFile !== p.name) throw new Error('The review belongs to a different document.');
    const review = { ...parsed.review, sourceHash: digest(parsed.text), updatedAt: new Date().toISOString() };
    return { p, text: parsed.text, review };
  }
  private recovery(p: Project, text: string, review: Review): Recovery {
    if (this.recoveryRevision >= Number.MAX_SAFE_INTEGER) throw new Error('Recovery revision limit reached. The existing files were preserved.');
    return { schemaVersion: 1, baseDiskHash: p.diskHash, text, review, revision: ++this.recoveryRevision };
  }
  private guidanceDigest(folder: BuildDirectoryIdentity, instructions: string) {
    return digest(JSON.stringify([folder.dev, folder.ino, instructions]));
  }
  private async writeGuidance(p: Project, instructions: string, preferences: EditPreferences) {
    const dirs = await this.dirs(p), folder = await this.assertDirectory(p.id);
    await writeJSON(path.join(dirs.home, 'settings.json'), { rootFile: p.name, reviewModel: p.reviewModel, engine: p.engine, effort: p.effort, paperInstructions: instructions, editPreferences: preferences, fastMode: p.fastMode });
    const local = await privateDirectory(this.cache, 'paper-guidance');
    await writeJSON(path.join(local, digest(p.path) + '.json'), { paper: p.path, digest: this.guidanceDigest(folder, instructions) }, 16384);
    p.paperInstructions = instructions; p.editPreferences = preferences; delete p.unconfirmedInstructions;
  }
  setReviewModel(projectId: string, model: string | null | undefined) { return this.serial(async () => {
    const p = this.get(projectId), checked = codexModelIdSchema.nullable().optional().parse(model);
    await writeJSON(path.join((await this.dirs(p)).home, 'settings.json'), { rootFile: p.name, engine: p.engine, effort: p.effort,
      fastMode: p.fastMode, paperInstructions: p.unconfirmedInstructions ?? p.paperInstructions, editPreferences: p.editPreferences ?? defaultEditPreferences(), reviewModel: checked });
    p.reviewModel = checked;
  }); }
  async setEngine(projectId: string, engine: Engine) { return this.serial(async () => {
    const p = this.get(projectId), checked = engineSchema.parse(engine), dirs = await this.dirs(p);
    await writeJSON(path.join(dirs.home, 'settings.json'), { rootFile: p.name, reviewModel: p.reviewModel, engine: checked, effort: p.effort, paperInstructions: p.unconfirmedInstructions ?? p.paperInstructions, editPreferences: p.editPreferences ?? defaultEditPreferences(), fastMode: p.fastMode });
    p.engine = checked;
  }); }
  async setPaperReviewSettings(projectId: string, input: PaperReviewSettings) { return this.serial(async () => {
    const p = this.get(projectId), checked = paperReviewSettingsSchema.parse(input), dirs = await this.dirs(p);
    const { engine, effort, fastMode, ...editPreferences } = checked;
    await writeJSON(path.join(dirs.home, 'settings.json'), { rootFile: p.name, reviewModel: p.reviewModel, engine, effort, fastMode, editPreferences, paperInstructions: p.unconfirmedInstructions ?? p.paperInstructions });
    Object.assign(p, { engine, effort, fastMode, editPreferences });
  }); }
  async setEffort(projectId: string, effort: Effort) { return this.serial(async () => {
    const p = this.get(projectId), checked = effortSchema.parse(effort), dirs = await this.dirs(p);
    await writeJSON(path.join(dirs.home, 'settings.json'), { rootFile: p.name, reviewModel: p.reviewModel, engine: p.engine, effort: checked, paperInstructions: p.unconfirmedInstructions ?? p.paperInstructions, editPreferences: p.editPreferences ?? defaultEditPreferences(), fastMode: p.fastMode });
    p.effort = checked;
  }); }
  async setFastMode(projectId: string, fastMode: boolean) { return this.serial(async () => {
    const p = this.get(projectId), checked = fastModeSchema.parse(fastMode), dirs = await this.dirs(p);
    await writeJSON(path.join(dirs.home, 'settings.json'), { rootFile: p.name, reviewModel: p.reviewModel, engine: p.engine, effort: p.effort, paperInstructions: p.unconfirmedInstructions ?? p.paperInstructions, editPreferences: p.editPreferences ?? defaultEditPreferences(), fastMode: checked });
    p.fastMode = checked;
  }); }
  async setPaperInstructions(projectId: string, instructions: string) { return this.serial(async () => {
    const p = this.get(projectId);
    await this.writeGuidance(p, paperInstructionsSchema.parse(instructions), p.editPreferences ?? defaultEditPreferences());
  }); }
  async setPaperGuidance(projectId: string, instructions: string, preferences: EditPreferences) { return this.serial(async () => {
    await this.writeGuidance(this.get(projectId), paperInstructionsSchema.parse(instructions), editPreferencesSchema.parse(preferences));
  }); }
  async setWorkspace(projectId: string, workspace: WorkspaceState) { return this.serial(async () => {
    const p = this.get(projectId), checked = workspaceSchema.parse(workspace), dirs = await this.dirs(p);
    const file = path.join(dirs.home, 'workspace.json'), next = serializeJSON({ rootFile: p.name, workspace: checked }, 16000);
    let previousBytes: Buffer | undefined, damaged: Buffer | undefined;
    try { previousBytes = await readRegularFile(file, 16000); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (previousBytes) {
      let previous: { rootFile?: unknown; workspace?: unknown } | null = null;
      try { previous = JSON.parse(previousBytes.toString('utf8').replace(/^\uFEFF/, '')); } catch { /* Preserve malformed optional view state below. */ }
      if (previous?.rootFile !== undefined && previous.rootFile !== p.name) throw new Error('The existing workspace record belongs to another document and was preserved.');
      if (previous?.rootFile !== p.name || !workspaceSchema.safeParse(previous.workspace).success) {
        const archive = path.join(dirs.home, `workspace-invalid-${digest(previousBytes)}.json`);
        try {
          if (!(await readRegularFile(archive, 16000)).equals(previousBytes)) throw new Error('The existing workspace diagnostic archive is inconsistent. The workspace record was preserved.');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          await this.writeAtomic(archive, previousBytes);
        }
        damaged = previousBytes;
      }
    }
    await this.writeAtomic(file, next, damaged ? async () => {
      if (!(await readRegularFile(file, 16000)).equals(damaged)) throw new Error('The workspace record changed while preserving it. Its current contents were kept.');
    } : undefined);
    p.workspace = checked;
  }); }
  async comparisonVersions(projectId: string) { return this.serial(async () => {
    const p = this.get(projectId);
    return { baseline: p.baseline, versions: await comparisonVersions((await this.dirs(p)).home, p.name) };
  }); }
  async captureInitialPaste(projectId: string, text: string) { return this.serial(async () => {
    const p = this.get(projectId), home = (await this.dirs(p)).home;
    const versions = await comparisonVersions(home, p.name);
    if (!p.sessionBaseline?.text.trim() && text.trim() && !versions.some(v => v.kind === 'review')) {
      const initial = await keepComparisonVersion(home, p.name, text, 'paste', undefined, null, this.writeAtomic);
      await this.selectInitialComparison(p, initial);
    }
    return { baseline: p.baseline, versions: await comparisonVersions(home, p.name) };
  }); }
  async captureReviewVersion(projectId: string, text: string) { return this.serial(async () => {
    const p = this.get(projectId);
    const before = await keepComparisonVersion((await this.dirs(p)).home, p.name, text, 'review', undefined, null, this.writeAtomic);
    await this.selectInitialComparison(p, before);
  }); }
  private async selectInitialComparison(p: Project, baseline: Baseline) {
    // An explicitly chosen reference always wins. Automatic checkpoints only
    // establish the first reference; later reviews never move it.
    if (!p.baseline && !(await exists(path.join((await this.dirs(p)).home, 'baseline.json'))))
      await this.installBaseline(p, baseline);
  }
  async selectComparisonVersion(projectId: string, versionId: string) { return this.serial(async () => {
    const p = this.get(projectId), baseline = await readComparisonVersion((await this.dirs(p)).home, p.name, versionId);
    return this.installBaseline(p, baseline);
  }); }
  async pinBaseline(projectId: string, name: string, text: string, sourcePath: string | null = null): Promise<Baseline> { return this.serial(async () => {
    const p = this.get(projectId);
    const baseline = await keepComparisonVersion((await this.dirs(p)).home, p.name, text, 'named', name, sourcePath, this.writeAtomic);
    return this.installBaseline(p, baseline);
  }); }
  private async keepBaseline(p: Project, name: string, text: string, sourcePath: string | null = null): Promise<Baseline> {
    const baseline = baselineSchema.parse({ schemaVersion: 1, rootFile: p.name, name, text, sourceHash: digest(text), createdAt: new Date().toISOString(), sourcePath });
    if (Buffer.byteLength(text) > 2000000) throw new Error('Comparison versions are limited to 2 MB. The existing version was kept.');
    return this.installBaseline(p, baseline);
  }
  private async installBaseline(p: Project, baseline: Baseline): Promise<Baseline> {
    const baselineJSON = serializeJSON(baseline);
    const dirs = await this.dirs(p), file = path.join(dirs.home, 'baseline.json');
    if (await exists(file)) {
      const previous = await readStateFile(file), archive = await privateDirectory(dirs.home, 'comparison-versions');
      await atomicWrite(path.join(archive, `baseline-${digest(previous)}.json`), previous);
    }
    await this.writeAtomic(file, baselineJSON);
    p.baseline = baseline;
    return structuredClone(baseline);
  }
  async versionHistory(projectId: string) { return this.serial(async () => listVersions(await this.location(projectId))); }
  async deleteSavedVersion(projectId: string, versionId: string) { return this.serial(async () => deleteVersion(await this.location(projectId), versionId)); }
  async setHistoryBudget(projectId: string, bytes: number) { return this.serial(async () => setVersionBudget(await this.location(projectId), bytes)); }
  async compareSavedVersion(projectId: string, versionId: string) { return this.serial(async () => {
    const p = this.get(projectId), version = await savedVersion(await this.location(projectId), versionId);
    return this.keepBaseline(p, 'Version ' + new Date(version.createdAt).toLocaleString(), version.text);
  }); }
  async baselineFromFile(projectId: string, file: string) {
    this.get(projectId);
    const actual = await fs.realpath(file);
    if (!['.tex', '.txt'].includes(path.extname(actual).toLowerCase())) throw new Error('Choose a .tex or .txt comparison version.');
    const bytes = await readStateFile(actual, 2000000);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return this.pinBaseline(projectId, path.basename(actual), text, actual);
  }
  async assertUnchanged(projectId: string) {
    const p = this.get(projectId);
    const directoryIdentity = await this.assertDirectory(projectId);
    const stat = await fs.lstat(p.path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The source path was replaced. Reopen the paper before saving; your recovery is preserved.');
    const bytes = await readProjectSource(p.path, directoryIdentity);
    if (digest(bytes) !== p.diskHash) throw new Error('The source changed in another editor. Reload it before saving or compiling; your recovery is preserved.');
    return bytes;
  }
  async persist(input: BufferInput) { return this.serial(async () => {
    const { p, text, review } = this.checked(input), identity = draftIdentity(review);
    this.retainedDraft = { id: p.id, diskHash: p.diskHash, text, review };
    // Opening, viewing or closing a paper can flush the original snapshot.
    // An unchanged window has nothing to write, even if another writer edited its recovery.
    if (identity === this.lastDraftIdentity) return;
    const dirs = await this.dirs(p), sessionFile = path.join(dirs.recovery, 'session.json');
    const old = await readRecovery(sessionFile, p.name);
    const pending = await readRecovery(path.join(dirs.recovery, 'save.json'), p.name);
    this.recoveryRevision = Math.max(this.recoveryRevision, old?.revision ?? 0, pending?.revision ?? 0);
    const sessionJSON = serializeJSON(this.recovery(p, text, review)), reviewJSON = serializeJSON(review);
    if (old && (old.baseDiskHash !== p.diskHash || draftIdentity(old.review, digest(old.text)) !== this.lastDraftIdentity)) await retainRecovery(sessionFile);
    // Keep any interrupted-save journal as proof of a possible committed source transition.
    // The higher session revision supersedes it even if this process stops before writing review.json.
    this.lastDraftIdentity = null;
    await atomicWrite(sessionFile, sessionJSON);
    await atomicWrite(path.join(dirs.home, 'review.json'), reviewJSON);
    this.lastDraftIdentity = identity;
    // Reviews may be requested before Save. Expose the latest durable decisions
    // to Codex without treating the unsaved manuscript as a saved disk version.
    p.review = review;
    await this.changeJournal.record(text, review.comments);
  }); }
  async save(input: BufferInput) { return this.serial(async () => {
    const { p, text, review } = this.checked(input);
    const previous = await this.assertUnchanged(p.id), bytes = editedSourceBytes(previous, text);
    const sourceChanged = previous !== bytes, targetDiskHash = sourceChanged ? digest(bytes) : p.diskHash;
    const dirs = await this.dirs(p), journal = path.join(dirs.recovery, 'save.json');
    const sessionFile = path.join(dirs.recovery, 'session.json');
    const revisions = await Promise.all([sessionFile, journal].map(file => storedRevision(file, p.name)));
    this.recoveryRevision = Math.max(this.recoveryRevision, ...revisions);
    const recovery = this.recovery(p, text, review);
    // Preflight the journal, sidecar and rebased session before changing any
    // saved state. Source byte-limit failures still retain a readable draft.
    // Compact the journal so the additional commit hash also fits already-admitted recovery records.
    const intent = { ...recovery, targetDiskHash, ...(sourceChanged && process.platform === 'win32'
      ? { windowsOriginal: fileIdentity(await fs.lstat(p.path, { bigint: true })) } : {}) };
    const journalJSON = serializeJSON(intent, undefined, 0), reviewJSON = serializeJSON(review);
    const sessionJSON = serializeJSON({ ...recovery, baseDiskHash: targetDiskHash });
    if (sourceChanged) {
      try { await fs.access(p.path, fs.constants.W_OK); }
      catch { throw new Error('The source file is read-only. Use Export source to save a copy.'); }
    }
    if (process.platform === 'win32') {
      await finishWindowsSourceSave(windowsSourceSave(dirs.recovery, await readRecovery(journal, p.name)), p.diskHash);
    }
    const windows = windowsSourceSave(dirs.recovery, intent);
    await retainRecovery(journal);
    this.lastDraftIdentity = null;
    await this.writeAtomic(journal, journalJSON);
    if (Buffer.byteLength(bytes) > 2000000) throw new Error('The edited source exceeds the 2 MB file limit. Save stopped; the original source and your recovery draft were preserved.');
    const backups = await privateDirectory(dirs.home, 'backups');
    for (const content of sourceChanged ? [previous, bytes] : [previous]) {
      const file = path.join(backups, `source-${digest(content)}.tex`);
      if (await exists(file)) {
        if ((await fs.lstat(file)).isSymbolicLink() || digest(await readRegularFile(file, 2000000)) !== digest(content)) throw new Error('A saved source backup is inconsistent. Save stopped before replacing the source. Check ' + file);
      } else await this.writeAtomic(file, content);
    }
    const checkpointsRecorded = await recordSaveCheckpoints(dirs.home, p.name, p.diskHash, targetDiskHash, this.writeAtomic);
    if (sourceChanged) {
      await this.writeAtomic(p.path, bytes, async () => { await this.assertUnchanged(p.id); await fs.access(p.path, fs.constants.W_OK); }, { preserveSourceMetadata: true, windows });
    } else await this.assertUnchanged(p.id);
    p.diskHash = targetDiskHash; p.text = text; p.review = review;
    await this.writeAtomic(path.join(dirs.home, 'review.json'), reviewJSON);
    await retainRecovery(sessionFile);
    await this.writeAtomic(sessionFile, sessionJSON);
    await finishWindowsSourceSave(windows, targetDiskHash);
    await fs.unlink(journal);
    this.lastDraftIdentity = draftIdentity(review);
    // History maintenance is after the complete save. Failure here must not claim
    // the source was unsaved, nor prune a version needed by an interrupted save.
    const historyNotices: string[] = checkpointsRecorded ? [] : ['Source saved; version history needs attention. save-checkpoints.json could not be verified and was preserved. History updates and deletion are paused.'];
    if (checkpointsRecorded) for (const maintain of [
      () => completeSaveCheckpoints(dirs.home, p.name, digest(previous), p.diskHash, this.writeAtomic),
      async () => { if (!p.baseline && !(await exists(path.join(dirs.home, 'baseline.json')))) await this.keepBaseline(p, 'Before first editor Save', await originalSaveVersion(dirs.home, p.name)); },
      async () => { const history = await pruneVersions(await this.location(p.id), [digest(previous), p.diskHash]); historyNotices.push(...history.notices); }
    ]) try { await maintain(); } catch (e) { historyNotices.push('Source saved; version history needs attention. ' + String(e)); }
    await this.changeJournal.record(text, review.comments);
    return { diskHash: p.diskHash, baseline: p.baseline, historyNotice: historyNotices.join(' ') };
  }); }
  async import(file: string, projectId: string, text: string): Promise<Review> {
    const p = this.get(projectId), raw = (await readRegularFile(file, 10000000)).toString('utf8');
    if (raw.length > 10000000) throw new Error('The review file is too large.');
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) {
      if (!value || typeof value !== 'object') throw new Error('Expected a JSON review with a comments array.');
      if (value.rootFile !== undefined && value.rootFile !== p.name) throw new Error('The imported review belongs to a different root document.');
      if (value.schemaVersion !== undefined && value.schemaVersion !== 1 && value.schemaVersion !== 2) throw new Error('Unsupported imported review version.');
      if (value.sourceHash !== undefined && !/^[a-f0-9]{64}$/.test(value.sourceHash)) throw new Error('The imported review has invalid source-revision metadata.');
    }
    const list = Array.isArray(value) ? value : value.comments;
    if (!Array.isArray(list)) throw new Error('Expected a JSON review with a comments array.');
    const currentSnapshot = value.sourceHash === digest(text);
    const comments = list.map((c, i) => {
      if (!c || typeof c !== 'object') throw new Error('Each imported comment must be an object.');
      // Import proposals. Only the local review and recovery stores restore decisions and drafts.
      return commentSchema.parse({
        id: c.id ?? `import-${i + 1}`, category: c.category, title: c.title ?? 'Review suggestion',
        explanation: c.explanation ?? c.comment ?? '', original: c.original, replacement: c.replacement ?? null,
        before: c.before, after: c.after, from: c.from, to: c.to, packages: c.packages,
        validity: currentSnapshot && Number.isInteger(c.from) && Number.isInteger(c.to) && c.original ? 'current' : 'missing',
        reviewedSourceHash: value.sourceHash,
        alternatives: Array.isArray(c.alternatives) ? c.alternatives.map((a: Record<string, unknown>, n: number) => ({
          id: a.id ?? `option-${n + 1}`, label: a.label ?? `Option ${n + 1}`, reason: a.reason ?? '',
          replacement: a.replacement, packages: a.packages ?? [], original: a.original
        })) : c.alternatives
      });
    });
    const review = reviewSchema.parse({ schemaVersion: 1, rootFile: p.name, sourceHash: digest(text), activeId: comments[0]?.id ?? null, comments, updatedAt: new Date().toISOString() });
    return !Array.isArray(value) && value.sourceHash !== undefined
      ? anchorReview(text, review, value.sourceHash === digest(text))
      : { ...review, comments: comments.map(c => adoptComment(text, c)) };
  }
}
