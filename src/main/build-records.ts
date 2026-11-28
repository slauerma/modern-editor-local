// Main-owned records live beside, never inside, compiler job directories.
// This prevents output links from redirecting host writes; it is not an OS
// boundary against an arbitrary process running as the same user.
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { digest, privateDirectory, readRegularFile } from './files.ts';
import { serializeJSON } from '../shared/persistence.ts';
import { captureBuildDirectory, assertBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';

const identity = z.object({ dev: z.number().int().nonnegative(), ino: z.number().int().nonnegative() });
export const buildOwnerSchema = z.object({
  schemaVersion: z.literal(2), id: z.string().uuid(),
  owner: z.string().max(10000).refine(value => path.isAbsolute(value) && /\.(tex|txt)$/i.test(value)),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/), directory: identity
});
export const buildRecordsRoot = (cache: string) => path.resolve(cache) + '-records';
export type BuildRecord = {
  marker: z.infer<typeof buildOwnerSchema>; output: BuildDirectoryIdentity;
  root: BuildDirectoryIdentity; records: BuildDirectoryIdentity;
};
export type BuildRecordWriter = BuildRecord & {
  writeLog(text: string): Promise<void>; writeSnapshot(value: unknown): Promise<void>; close(): Promise<void>;
};

export async function assertBuildRecord(record: BuildRecord) {
  try {
    await assertBuildDirectory(record.root.path, record.root);
    await assertBuildDirectory(record.records.path, record.records);
    await assertBuildDirectory(record.output.path, record.output);
  } catch (cause) { throw new Error('Build storage changed or contains a linked folder. Existing files were kept. Compile again.', { cause }); }
}

// Unlike paper inputs, main's record names include dotfiles. Check every path
// component and use the opened-file identity for the bounded, no-follow read.
export async function readBuildFile(directory: BuildDirectoryIdentity, name: string, limit: number) {
  const file = path.resolve(directory.path, name), relative = path.relative(directory.path, file);
  if (!relative || path.isAbsolute(name) || relative === '..' || relative.startsWith('..' + path.sep)) throw new Error('Invalid build filename.');
  const check = async () => {
    await assertBuildDirectory(directory.path, directory);
    let current = directory.path;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (current === file ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) throw new Error('Linked or non-regular build files are not supported. Compile again.');
    }
    return fs.lstat(file);
  };
  const before = await check(), bytes = await readRegularFile(file, limit, before), after = await check();
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('The build file changed while reading. Compile again.');
  return bytes;
}

export async function readBuildRecord(cache: string, id: string): Promise<BuildRecord> {
  z.string().uuid().parse(id);
  const root = await captureBuildDirectory(buildRecordsRoot(cache));
  const records = await captureBuildDirectory(path.join(root.path, id));
  const marker = buildOwnerSchema.parse(JSON.parse((await readBuildFile(records, '.editor-build.json', 20000)).toString('utf8')));
  if (marker.id !== id) throw new Error('Build ownership does not match this directory.');
  const output = { path: path.resolve(cache, id), ...marker.directory };
  const record = { marker, output, root, records };
  await assertBuildRecord(record);
  return record;
}

export async function createBuildRecord(cache: string, id: string, owner: string, text: string): Promise<BuildRecordWriter> {
  z.string().uuid().parse(id);
  const parent = await captureBuildDirectory(path.dirname(path.resolve(cache)));
  await privateDirectory(parent.path, path.basename(cache));
  await privateDirectory(parent.path, path.basename(buildRecordsRoot(cache)));
  await assertBuildDirectory(parent.path, parent);
  const cacheRoot = await captureBuildDirectory(path.resolve(cache)), root = await captureBuildDirectory(buildRecordsRoot(cache));
  // IDs come from main. Never reuse an existing output or records directory.
  await fs.mkdir(path.join(cacheRoot.path, id), { mode: 0o700 });
  await fs.mkdir(path.join(root.path, id), { mode: 0o700 });
  const output = await captureBuildDirectory(path.join(cacheRoot.path, id)), records = await captureBuildDirectory(path.join(root.path, id));
  const marker = buildOwnerSchema.parse({ schemaVersion: 2, id, owner, sourceHash: digest(text), directory: { dev: output.dev, ino: output.ino } });
  const record = { marker, output, root, records };
  const handles: FileHandle[] = [];
  const close = async () => { await Promise.all(handles.splice(0).map(handle => handle.close())); };
  try {
    await assertBuildRecord(record);
    await fs.writeFile(path.join(records.path, '.editor-build.json'), serializeJSON(marker, 20000), { flag: 'wx', mode: 0o600 });
    await fs.writeFile(path.join(records.path, '.editor-original-source.tex'), text, { flag: 'wx', mode: 0o600 });
    const open = async (name: string) => {
      const file = path.join(records.path, name), handle = await fs.open(file, 'wx', 0o600);
      handles.push(handle);
      let written = false;
      return async (bytes: string) => {
        if (written) throw new Error('This build record was already written.');
        const check = async () => {
          await assertBuildRecord(record);
          const opened = await handle.stat(), named = await fs.lstat(file);
          if (!opened.isFile() || opened.nlink !== 1 || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('Build record changed or is linked. Existing files were kept.');
        };
        await check();
        // Write only through the file opened before the compiler started. Even
        // a name/parent swap after the checks cannot redirect this write.
        written = true;
        await handle.writeFile(bytes); await handle.sync();
        await check();
      };
    };
    const log = await open('editor-build.log'), snapshot = await open('.editor-pdf-snapshot.json');
    await assertBuildRecord(record);
    return { ...record, writeLog: log, writeSnapshot: value => snapshot(serializeJSON(value, 1000000)), close };
  } catch (error) { await close(); throw error; }
}
