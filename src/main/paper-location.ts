import * as fs from 'node:fs/promises';
import path from 'node:path';
import { assertBuildDirectory, captureBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';

export type FileIdentity = { dev: number; ino: number };
export type PaperLocation = { path: string; directory: BuildDirectoryIdentity; fileIdentity: FileIdentity };
export const locatePaperMessage = 'The paper location changed or is unavailable. Use Locate paper… to choose the file.';

// The folder stays bound while ordinary editors may atomically replace the source inode.
export async function paperLocation(file: string, directory?: BuildDirectoryIdentity, previous?: FileIdentity): Promise<PaperLocation> {
  try {
    if (!path.isAbsolute(file) || path.resolve(file) !== file || !/\.(tex|txt)$/i.test(file)) throw new Error('Invalid paper path.');
    const parent = path.dirname(file), expected = directory ?? await captureBuildDirectory(parent);
    await assertBuildDirectory(parent, expected);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The source path was replaced.');
    if (stat.nlink > 1 && previous && (stat.dev !== previous.dev || stat.ino !== previous.ino)) throw new Error('The source was replaced with a different hard-linked file.');
    await assertBuildDirectory(parent, expected);
    return { path: file, directory: expected, fileIdentity: { dev: stat.dev, ino: stat.ino } };
  } catch (cause) { throw new Error(`${locatePaperMessage} ${cause instanceof Error ? cause.message : ''}`.trim(), { cause }); }
}

export async function otherPaperOwner<T extends { paper: string | null; location?: PaperLocation }>(location: PaperLocation, others: T[]) {
  const incoming = await paperLocation(location.path, location.directory, location.fileIdentity);
  for (const other of others) {
    const previous = other.location;
    if (!previous || other.paper !== previous.path) continue;
    try {
      const existing = await paperLocation(previous.path, previous.directory, previous.fileIdentity);
      const held = existing.fileIdentity, requested = incoming.fileIdentity;
      if (existing.path === incoming.path || (held.ino !== 0 && held.dev === requested.dev && held.ino === requested.ino)) return other;
    } catch { continue; }
  }
  return undefined;
}
