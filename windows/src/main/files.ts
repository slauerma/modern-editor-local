import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSON_FILE_LIMIT, serializeJSON } from '../shared/persistence.ts';
import { windowsStorage } from './windows-storage.ts';
import { sameFile, sameFileVersion, type FileIdentity } from './file-identity.ts';
export const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
export const normalize = (text: string) => text.replace(/\r\n?/g, '\n');
export async function exists(file: string) { try { await fs.access(file); return true; } catch { return false; } }
// Bound allocations as well as the initial stat: a file can grow during a read.
export async function readRegularFile(file: string, limit = JSON_FILE_LIMIT, expected?: FileIdentity | { dev: bigint; ino: bigint }) {
  // Nonblocking open lets fstat reject FIFOs without waiting for a writer.
  const named = process.platform === 'win32' ? await fs.lstat(file, { bigint: true }) : undefined;
  if (named && !named.isFile()) throw new Error('Choose a regular file before reading.');
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    if ((expected && !sameFile(stat, expected)) || (named && !sameFile(stat, named))) throw new Error('The file changed before it could be read. Choose it again.');
    if (!stat.isFile() || stat.size > limit) throw new Error(`Expected a regular file of at most ${limit} bytes: ${file}`);
    const chunks: Buffer[] = []; let total = 0;
    while (total <= limit) {
      const buffer = Buffer.allocUnsafe(Math.min(65536, limit + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) return Buffer.concat(chunks, total);
      total += bytesRead;
      if (total > limit) throw new Error(`File grew beyond the size limit: ${file}`);
      chunks.push(buffer.subarray(0, bytesRead));
    }
    throw new Error(`File exceeds the size limit: ${file}`);
  } finally { await handle.close(); }
}
export async function readJSON(file: string, limit = JSON_FILE_LIMIT) { return JSON.parse((await readRegularFile(file, limit)).toString('utf8').replace(/^\uFEFF/, '')) as unknown; }
export async function writeJSON(file: string, value: unknown, limit = JSON_FILE_LIMIT) {
  await atomicWrite(file, serializeJSON(value, limit));
}
// On NTFS the namespace update is issued with MOVEFILE_WRITE_THROUGH. On
// POSIX the original caller still unlinks the staging link and syncs its parent.
export async function publishExclusive(temporary: string, destination: string) {
  if (process.platform === 'win32') await windowsStorage('install', temporary, destination);
  else await fs.link(temporary, destination);
}
async function syncParent(file: string) {
  const directory = await fs.open(path.dirname(file), 'r');
  try { await directory.sync(); }
  catch (error) { if (!['EINVAL', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  finally { await directory.close(); }
}
const copyFile = promisify(execFile);
const samePermissions = (a: Stats, b: Stats) => a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
async function replaceSource(file: string, content: string | Uint8Array, beforeReplace?: () => Promise<void>) {
  const source = await fs.lstat(file);
  if (!source.isFile()) throw new Error('Choose the current source file again before saving.');
  const stage = await fs.mkdtemp(path.join(path.dirname(file), '.me-save-'));
  const pinned = path.join(stage, 'original'), staged = path.join(stage, 'edited');
  try {
    // Pin the file while the native copier transfers its permissions, ACL and extended attributes.
    try { await fs.link(file, pinned); }
    catch (cause) { throw new Error('Save could not safely stage this file on its volume. Use Export source to save a copy.', { cause }); }
    const original = await fs.lstat(pinned);
    if (original.dev !== source.dev || original.ino !== source.ino || !samePermissions(original, source)) throw new Error('The source file changed before Save. Reload it before trying again.');
    const mac = process.platform === 'darwin';
    const created = mac ? (await fs.lstat(pinned, { bigint: true })).birthtimeNs : 0n;
    // On macOS ditto copies ACLs and Finder metadata as well as cloning the creation date.
    const flags = mac ? ['--clone', '--acl'] : process.platform === 'linux' ? ['--preserve=mode,ownership,xattr'] : ['-p'];
    try {
      const copied = await copyFile(mac ? '/usr/bin/ditto' : '/bin/cp', [...flags, pinned, staged], { timeout: 15000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
      if (copied.stderr.trim()) throw new Error('The native file copy reported a metadata warning.');
      const handle = await fs.open(staged, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
      try {
        if (!samePermissions(original, await handle.stat())) throw new Error('The copy has different permissions.');
        await handle.truncate(0);
        await handle.writeFile(content);
        await handle.sync();
        if (!samePermissions(original, await handle.stat())) throw new Error('Writing changed the source permissions.');
        if (created > 0n && (await handle.stat({ bigint: true })).birthtimeNs !== created) throw new Error('The copy has a different creation date.');
      } finally { await handle.close(); }
    } catch (cause) { throw new Error('Save could not preserve the source file’s attributes. Use Export source to save a copy.', { cause }); }
    await beforeReplace?.();
    const current = await fs.lstat(file);
    if (current.dev !== original.dev || current.ino !== original.ino || !samePermissions(current, original) || current.ctimeMs !== original.ctimeMs) throw new Error('The source file or its attributes changed during Save. Check the file and try again.');
    await fs.rename(staged, file);
    await syncParent(file);
  } finally {
    await fs.rm(staged, { force: true });
    await fs.rm(pinned, { force: true });
    await fs.rmdir(stage);
  }
}
export type WindowsSourceSave = { stage: string; baseDiskHash: string; targetDiskHash: string; original: FileIdentity };
// Stage names derive only from the validated journal of this particular paper.
export function windowsSourceSave(recovery: string, journal?: { revision?: number; baseDiskHash: string; targetDiskHash?: string; windowsOriginal?: FileIdentity } | null, platform: NodeJS.Platform = process.platform): WindowsSourceSave | undefined {
  if (platform !== 'win32' || !journal?.targetDiskHash || !journal.windowsOriginal || journal.revision === undefined || journal.targetDiskHash === journal.baseDiskHash) return;
  return { stage: path.join(recovery, 'win-save-' + journal.revision + '-' + journal.targetDiskHash),
    baseDiskHash: journal.baseDiskHash, targetDiskHash: journal.targetDiskHash, original: journal.windowsOriginal };
}

// Consider only the two names owned by this journal. Keep ambiguous native
// outcomes, including a different version displaced by a competing editor.
function windowsRecoveryGuidance(stage: string) {
  const marker = path.join(path.dirname(path.dirname(stage)), 'document.json');
  return 'Use Recover source… and select ' + marker + ' to inspect the available versions.';
}
export async function finishWindowsSourceSave(save: WindowsSourceSave | undefined, diskHash: string) {
  if (!save) return;
  const { stage, baseDiskHash, targetDiskHash } = save;
  let stat;
  try { stat = await fs.lstat(stage); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const uncertain = () => new Error('Windows Save needs inspection. The available files were kept. ' + windowsRecoveryGuidance(stage));
  if (!stat.isDirectory() || await fs.realpath(stage) !== path.resolve(stage)) throw uncertain();
  const names = await fs.readdir(stage);
  if (names.length > 1) throw uncertain();
  if (names.length === 1) {
    const [name] = names;
    // Successful replacement consumes the edited candidate. A final guard
    // can refuse a competing edit while this candidate still exists. Let the
    // caller reconcile the journal against the actual source in this case.
    const displaced = name === 'displaced';
    if (name !== 'edited' && !(displaced && diskHash === targetDiskHash)) throw uncertain();
    const expected = displaced ? baseDiskHash : targetDiskHash;
    const file = path.join(stage, name), item = await fs.lstat(file, { bigint: true });
    if (!item.isFile() || (displaced && !sameFile(item, save.original)) || digest(await readRegularFile(file, 2000000, item)) !== expected) throw uncertain();
    await fs.unlink(file);
  } else if (diskHash !== targetDiskHash && diskHash !== baseDiskHash) throw uncertain();
  await fs.rmdir(stage);
}

// A failed native replace may already have installed the draft. Report only
// stable bytes read at the named path. This observation never alters recovery.
export async function describeWindowsSaveFailure(file: string, save: WindowsSourceSave): Promise<string> {
  async function observe(name: string): Promise<'edited' | 'previous' | 'other' | 'missing' | 'unknown'> {
    const parent = path.dirname(name);
    try {
      if (await fs.realpath(parent) !== path.resolve(parent)) return 'unknown';
      const before = await fs.lstat(name, { bigint: true });
      if (!before.isFile()) return 'unknown';
      const bytes = await readRegularFile(name, 2000000, before);
      const after = await fs.lstat(name, { bigint: true });
      if (await fs.realpath(parent) !== path.resolve(parent) || !sameFileVersion(before, after)) return 'unknown';
      const hash = digest(bytes);
      return hash === save.targetDiskHash ? 'edited' : hash === save.baseDiskHash ? 'previous' : 'other';
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unknown';
    }
  }
  const named = await observe(file);
  const filename = {
    edited: 'The manuscript filename now contains the editor draft.',
    previous: 'The manuscript filename still contains the pre-Save bytes.',
    other: 'The manuscript filename now contains a different version.',
    missing: 'The manuscript filename could not be found after Save.',
    unknown: 'The current contents of the manuscript filename could not be verified.'
  }[named];
  const versions: string[] = [];
  for (const entry of ['displaced', 'edited']) {
    const location = path.join(save.stage, entry), observed = await observe(location);
    if (observed === 'missing') continue;
    if (observed === 'unknown') versions.push('Inspect the recovery location at ' + location + '.');
    else {
      const description = { edited: 'The editor draft', previous: 'The pre-Save version', other: 'A different version' }[observed];
      versions.push(description + ' is retained at ' + location + '.');
    }
  }
  return [filename, ...versions, windowsRecoveryGuidance(save.stage)].join(' ');
}

async function replaceWindowsSource(file: string, bytes: string | Uint8Array, save: WindowsSourceSave, beforeReplace?: () => Promise<void>) {
  const original = await fs.lstat(file, { bigint: true });
  if (!original.isFile() || !sameFile(original, save.original) || digest(bytes) !== save.targetDiskHash) throw new Error('Windows Save needs the current paper and draft.');
  const edited = path.join(save.stage, 'edited'), displaced = path.join(save.stage, 'displaced');
  await fs.mkdir(save.stage);
  try {
    const stage = await fs.lstat(save.stage, { bigint: true });
    if (!stage.isDirectory() || stage.dev !== original.dev || await fs.realpath(save.stage) !== path.resolve(save.stage)) {
      throw new Error('The recovery staging folder must be on the same volume as the manuscript and have a direct path.');
    }
    const handle = await fs.open(edited, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await beforeReplace?.();
    const current = await fs.lstat(file, { bigint: true });
    if (current.dev !== original.dev || current.ino !== original.ino || current.ctimeNs !== original.ctimeNs) throw new Error('The paper changed during Save. Reopen it before saving.');
    await windowsStorage('replace', file, edited, displaced);
    const old = await fs.lstat(displaced, { bigint: true });
    if (old.dev !== original.dev || old.ino !== original.ino || digest(await readRegularFile(displaced, 2000000)) !== save.baseDiskHash ||
        digest(await readRegularFile(file, 2000000)) !== save.targetDiskHash) throw new Error('The disk versions differ from the saved draft or original.');
  } catch (cause) {
    throw new Error('Windows could not confirm the replacement. ' + await describeWindowsSaveFailure(file, save) + ' ' + String(cause), { cause });
  }
}

export async function atomicWrite(file: string, content: string | Uint8Array, beforeReplace?: () => Promise<void>, options?: { preserveSourceMetadata: boolean; windows?: WindowsSourceSave }) {
  if (options?.preserveSourceMetadata) {
    if (process.platform !== 'win32') return replaceSource(file, content, beforeReplace);
    if (!options.windows) throw new Error('Windows source replacement requires its save journal.');
    return replaceWindowsSource(file, content, options.windows, beforeReplace);
  }
  let mode = 0o600;
  try { const info = await fs.lstat(file); if (info.isSymbolicLink()) throw new Error(`Refusing to overwrite a symbolic link: ${file}`); mode = info.mode & 0o777; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.pending`);
  let ownsTemp = false;
  try {
    const handle = await fs.open(temp, 'wx', mode); ownsTemp = true;
    try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
    await beforeReplace?.();
    if (process.platform === 'win32') await windowsStorage('publish', temp, file);
    else await fs.rename(temp, file);
    ownsTemp = false;
    if (process.platform !== 'win32') await syncParent(file);
  } catch (error) {
    // Never remove the destination after rename: it may already be committed.
    // Clean only this call's exclusively created temporary file, not leftovers
    // or intentional recovery records belonging to another operation.
    if (ownsTemp) try { await fs.unlink(temp); }
    catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AggregateError([error, cleanup], `Atomic write failed and its temporary file could not be removed: ${temp}`, { cause: error });
      }
    }
    throw error;
  }
}
export async function privateDirectory(parent: string, name: string) {
  const child = path.join(parent, name);
  try { await fs.mkdir(child, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  // Another paper may have created this shared directory in the meantime.
  if (!(await fs.lstat(child)).isDirectory()) throw new Error(`${child} must be a regular directory.`);
  return child;
}
