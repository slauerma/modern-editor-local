import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { reviewSchema, type RecoveryReviewOffer } from '../shared/contracts.ts';
import { serializeJSON } from '../shared/persistence.ts';
import { captureBuildDirectory, assertBuildDirectory } from './build-input-plan.ts';
import { documentStatePath, regularDirectory } from './document-state.ts';
import { digest, normalize, publishExclusive, readRegularFile } from './files.ts';
import { fileIdentity, fileIdentitySchema } from './file-identity.ts';
import { windowsStorage } from './windows-storage.ts';

const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const changed = 'The paper or its recovery records changed. Inspect recovery again before restoring the review.';
const decoder = new TextDecoder('utf-8', { fatal: true });
const parse = (bytes: Buffer) => JSON.parse(decoder.decode(bytes));

async function optionalBytes(file: string) {
  try { return await readRegularFile(file); } catch (e) { if (absent(e)) return null; throw e; }
}

// Only current per-document records are eligible. An archive alone never
// establishes which review should occupy review.json.
async function inspect(file: string, movedSidecar?: string) {
  const name = path.basename(file), state = documentStatePath(file), recovery = path.join(state, 'recovery');
  if (!await regularDirectory(state)) return null;
  const paperDir = await captureBuildDirectory(path.dirname(file)), stateDir = await captureBuildDirectory(state);
  const sidecar = movedSidecar ?? path.join(state, 'review.json');
  if (movedSidecar) await captureBuildDirectory(path.dirname(movedSidecar));
  const damaged = await optionalBytes(sidecar);
  if (!damaged) return null;
  let parsed;
  try { parsed = parse(damaged); } catch { /* Malformed bytes remain available for archiving. */ }
  if (reviewSchema.safeParse(parsed).success) return null;
  if (parsed?.rootFile && parsed.rootFile !== name) throw new Error('The damaged review identifies another paper. Its bytes were kept.');
  const directories = [paperDir, stateDir, await captureBuildDirectory(recovery)];
  const marker = parse(await readRegularFile(path.join(state, 'document.json'), 10000));
  if (marker?.schemaVersion !== 1 || marker.rootFile !== name) throw new Error('The review folder does not identify this paper.');
  const sourceStat = await fs.lstat(file, { bigint: true }), damagedStat = await fs.lstat(sidecar, { bigint: true });
  const disk = await readRegularFile(file, 2000000, sourceStat), diskHash = digest(disk), source = normalize(decoder.decode(disk));
  const hashes: string[] = [];
  let candidate: { text: string; reviewJSON: string; count: number; applied: number; notes: number } | undefined;
  for (const record of ['session.json', 'save.json']) {
    const bytes = await optionalBytes(path.join(recovery, record));
    if (!bytes) { hashes.push('absent'); continue; }
    hashes.push(digest(bytes));
    let value;
    try { value = parse(bytes); } catch { throw new Error('A current recovery record is damaged. The reviews cannot be matched safely.'); }
    const validated = reviewSchema.safeParse(value?.review);
    if (!validated.success || value?.schemaVersion !== 1 || typeof value.text !== 'string' || value.text.length > 2000000 ||
        validated.data.rootFile !== name || validated.data.sourceHash !== digest(value.text) ||
        !/^[a-f0-9]{64}$/.test(value.baseDiskHash) || (value.targetDiskHash !== undefined && !/^[a-f0-9]{64}$/.test(value.targetDiskHash)) ||
        (value.revision !== undefined && (!Number.isSafeInteger(value.revision) || value.revision < 0)) ||
        (value.windowsOriginal !== undefined && !fileIdentitySchema.safeParse(value.windowsOriginal).success))
      throw new Error('A current recovery record lacks a verified source and review for this paper.');
    if (value.baseDiskHash !== diskHash && !(record === 'save.json' && value.targetDiskHash === diskHash && source === value.text))
      throw new Error('The current recovery record belongs to different manuscript bytes. All versions were kept.');
    const reviewJSON = serializeJSON(value.review);
    if (candidate && (candidate.text !== value.text || candidate.reviewJSON !== reviewJSON))
      throw new Error('The session and interrupted Save contain different versions. Both were kept for inspection.');
    const comments = validated.data.comments;
    candidate = { text: value.text, reviewJSON, count: comments.length, applied: comments.filter(c => c.decision === 'applied').length,
      notes: comments.filter(c => c.replyDraft.length > 0).length };
  }
  if (!candidate) throw new Error('There is no current session or Save record with a matching complete review.');
  if ((await fs.readdir(recovery)).some(n => n.startsWith('win-save-')))
    throw new Error('Windows replacement files still need inspection. The review records were kept.');
  await Promise.all(directories.map(d => assertBuildDirectory(d.path, d)));
  const key = digest(JSON.stringify([directories, fileIdentity(sourceStat), fileIdentity(damagedStat), digest(damaged), diskHash, hashes]));
  return { file, state, recovery, directories, key, reviewJSON: candidate.reviewJSON, damagedHash: digest(damaged),
    comments: candidate.count, applied: candidate.applied, notes: candidate.notes, unsavedDraft: candidate.text !== source };
}

async function writeSynced(file: string, content: string | Buffer) {
  const h = await fs.open(file, 'wx', 0o600);
  try { await h.writeFile(content); await h.sync(); } finally { await h.close(); }
}

const markerName = 'review-restore.pending.json';
function markerPath(file: string) { return path.join(documentStatePath(file), 'recovery', markerName); }
const interrupted = 'An explicit review restoration was interrupted. From Home choose Actions → Recover source… and select the original paper.';

export async function checkMissingReview(file: string) {
  // A missing review sidecar may be the brief interval after its damaged bytes
  // were archived. Do not open the manuscript as a new/empty review then.
  try { await fs.lstat(markerPath(file)); } catch (e) { if (absent(e)) return; throw e; }
  throw new Error(interrupted);
}

async function pendingMove(file: string) {
  const state = documentStatePath(file), recovery = path.join(state,'recovery');
  if (!await regularDirectory(recovery)) return null;
  await captureBuildDirectory(recovery);
  const raw = await optionalBytes(markerPath(file));
  if (!raw) return null;
  const token = parse(raw);
  if (token?.schemaVersion !== 1 || !/^review-restore-[a-zA-Z0-9]{6}$/.test(token.archive) ||
      !/^[a-f0-9]{64}$/.test(token.key) || !/^[a-f0-9]{64}$/.test(token.reviewHash))
    throw new Error('The pending review restoration record is unreadable. Its files were kept.');
  const archive = path.join(recovery,token.archive);
  await captureBuildDirectory(archive);
  return {archive, key:token.key as string, reviewHash:token.reviewHash as string, markerHash:digest(raw)};
}

async function plan(file: string) {
  const pending = await pendingMove(file);
  if (!pending) {
    const found = await inspect(file);
    return found && {found,pending:null,moved:false};
  }
  const sidecar = path.join(documentStatePath(file),'review.json'), damaged=path.join(pending.archive,'damaged-review.json');
  const moved = await optionalBytes(damaged) !== null, live = await optionalBytes(sidecar);
  if (moved && live) {
    if (digest(live) === pending.reviewHash) return null;
    throw new Error('Another review occupies the original filename. The displaced review is preserved at ' + damaged + '.');
  }
  const found = await inspect(file,moved ? damaged : undefined);
  if (!found || found.key !== pending.key || digest(found.reviewJSON) !== pending.reviewHash)
    throw new Error('The paper or recovery records changed after restoration began. The archive is ' + pending.archive + '.');
  return {found,pending,moved};
}

async function clearMarker(file: string, expectedHash: string) {
  const marker = markerPath(file);
  if (digest(await readRegularFile(marker)) !== expectedHash) throw new Error(changed);
  await fs.unlink(marker);
}

// A process may stop after the new sidecar was published but before the
// marker was removed. Retire ONLY that finished marker on the next Open.
export async function finishPublishedReview(file: string) {
  const pending = await pendingMove(file);
  if (!pending) return;
  const archived = path.join(pending.archive,'damaged-review.json'), sidecar=path.join(documentStatePath(file),'review.json');
  const found = await inspect(file,archived);
  if (found?.key !== pending.key || digest(await readRegularFile(sidecar)) !== pending.reviewHash)
    throw new Error('A different review or paper now occupies this location. The pending review restoration was kept at ' + pending.archive + '.');
  await clearMarker(file,pending.markerHash);
}

// The main process holds the picker-approved path and its fingerprint. The
// renderer can confirm only the offer from this window's latest inspection.
export class ReviewRecovery {
  private pending?: { id: string; file: string; key: string };
  clear() { this.pending = undefined; }
  async offer(file: string): Promise<{ offer?: RecoveryReviewOffer; notice?: string }> {
    this.clear();
    try {
      const candidate = await plan(file);
      if (!candidate) return {};
      const {found} = candidate, id = randomUUID();
      this.pending = { id, file, key: found.key };
      return { offer: { id, comments: found.comments, applied: found.applied, notes: found.notes, unsavedDraft: found.unsavedDraft },
        ...(candidate.pending ? {notice:'The previous restoration stopped before it finished. Restore verified review resumes that same operation.'} : {}) };
    } catch (e) {
      return { notice: 'Full review recovery is unavailable. ' + (e instanceof Error ? e.message : String(e)) };
    }
  }
  paperFor(id: string) {
    if (!this.pending || this.pending.id !== id) throw new Error(changed);
    return this.pending.file;
  }
  async confirm(id: string) {
    const file = this.paperFor(id), expected = this.pending!.key;
    this.clear();
    const candidate = await plan(file);
    if (!candidate || candidate.found.key !== expected) throw new Error(changed);
    const {found} = candidate;
    const archive = candidate.pending?.archive ?? await fs.mkdtemp(path.join(found.recovery,'review-restore-'));
    const archivedDir = await captureBuildDirectory(archive);
    const damaged = path.join(archive,'damaged-review.json'), prepared = path.join(archive,'verified-review.json');
    const sidecar = path.join(found.state,'review.json');
    let markerHash = candidate.pending?.markerHash;
    if (!markerHash) {
      await writeSynced(prepared,found.reviewJSON);
      const text=serializeJSON({schemaVersion:1, archive:path.basename(archive), key:expected, reviewHash:digest(found.reviewJSON)});
      const temporary=path.join(archive,'intent.json');
      await writeSynced(temporary,text);
      await publishExclusive(temporary,markerPath(file));
      markerHash=digest(text);
      if (process.platform !== 'win32') await fs.unlink(temporary);
    }
    if ((await plan(file))?.found.key !== expected || digest(await readRegularFile(prepared)) !== digest(found.reviewJSON))
      throw new Error(changed);
    if (!candidate.moved) {
      if (process.platform === 'win32') await windowsStorage('install',sidecar,damaged);
      else await fs.rename(sidecar,damaged);
    }
    // The durable intent makes a missing sidecar recoverable. The exclusive
    // publication preserves any competing file created after the rename.
    try {
      if ((await inspect(file,damaged))?.key !== expected) throw new Error(changed);
      await assertBuildDirectory(archive,archivedDir);
      await publishExclusive(prepared,sidecar);
    } catch (error) {
      throw new Error(interrupted + ' The displaced review was retained at ' + damaged + '. ' +
        (error instanceof Error ? error.message : String(error)));
    }
    try {
      if ((await inspect(file,damaged))?.key !== expected || digest(await readRegularFile(sidecar)) !== digest(found.reviewJSON))
        throw new Error(changed);
      await clearMarker(file,markerHash);
    } catch {
      throw new Error('The verified review was installed, but confirmation did not finish. Inspect the paper and its archive at ' + damaged + '.');
    }
    if (process.platform !== 'win32') await fs.unlink(prepared);
    return damaged;
  }
}
