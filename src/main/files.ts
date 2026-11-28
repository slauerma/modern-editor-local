import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSON_FILE_LIMIT, serializeJSON } from '../shared/persistence.ts';
export const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
export const normalize = (text: string) => text.replace(/\r\n?/g, '\n');
export async function exists(file: string) { try { await fs.access(file); return true; } catch { return false; } }
// Bound allocations as well as the initial stat: a file can grow during a read.
export async function readRegularFile(file: string, limit = JSON_FILE_LIMIT, expected?: { dev: number; ino: number }) {
  // Nonblocking open lets fstat reject FIFOs without waiting for a writer.
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) throw new Error('The file changed before it could be read. Choose it again.');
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
export async function atomicWrite(file: string, content: string | Uint8Array, beforeReplace?: () => Promise<void>, options?: { preserveSourceMetadata: boolean }) {
  if (options?.preserveSourceMetadata) return replaceSource(file, content, beforeReplace);
  let mode = 0o600;
  try { const info = await fs.lstat(file); if (info.isSymbolicLink()) throw new Error(`Refusing to overwrite a symbolic link: ${file}`); mode = info.mode & 0o777; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.pending`);
  let ownsTemp = false;
  try {
    const handle = await fs.open(temp, 'wx', mode); ownsTemp = true;
    try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
    await beforeReplace?.();
    await fs.rename(temp, file); ownsTemp = false;
    await syncParent(file);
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
