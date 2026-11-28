import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { atomicWrite, digest, exists, readJSON, writeJSON } from './files.ts';
import type { RecentProjects } from '../shared/recent-projects.ts';
import { locatePaperMessage, paperLocation, type FileIdentity, type PaperLocation } from './paper-location.ts';
import { captureBuildDirectory, type BuildDirectoryIdentity } from './build-input-plan.ts';

const identitySchema = z.object({ dev: z.number().int().nonnegative(), ino: z.number().int().nonnegative() }).strict();
const directorySchema = identitySchema.extend({ path: z.string().max(10000) });
const itemSchema = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(500), path: z.string().max(10000).refine(p => path.isAbsolute(p) && ['.tex', '.txt'].includes(path.extname(p).toLowerCase())), openedAt: z.string().datetime(), directory: directorySchema.optional(), fileIdentity: identitySchema.optional() }).strict();
const schema = z.object({ schemaVersion: z.literal(1), items: z.array(itemSchema).max(30) }).strict();
type Item = z.infer<typeof itemSchema>;
const legacyContextSchema = z.object({ version: z.literal(1), owners: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(31) }).strict();
const folderOwner = (file: string, folder: BuildDirectoryIdentity) => `folder:${folder.dev}:${folder.ino}:${file}`;
export const contextPaperPath = (owner: string) => owner.replace(/^folder:\d+:\d+:/, '');
export async function legacyContextFiles(runtime: string, paper: string) {
  const key = digest(paper), paths = [
    path.join(runtime, 'help-chats', key + '.json'), path.join(runtime, 'review-conversations', key),
    path.join(runtime, 'reference-folders', key + '.json'), path.join(runtime, 'reference-folders', key + '-sources.json')
  ];
  const found = await Promise.all(paths.map(exists));
  return paths.filter((_, index) => found[index]);
}
export class RecentProjectStore {
  private directory: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(directory: string) { this.directory = directory; }
  private serial<T>(action: () => Promise<T>) {
    const operation = this.queue.then(action);
    this.queue = operation.catch(() => {});
    return operation;
  }
  async last(): Promise<PaperLocation | null> {
    await this.queue;
    const saved = await this.readLast();
    if (!saved?.path) return null;
    if (!saved.directory) throw new Error('The older saved shortcut has no folder identity. Use Locate paper… to reopen it.');
    return paperLocation(saved.path, saved.directory, saved.fileIdentity);
  }
  private async readLast() {
    try { return z.object({ path: z.string().nullable(), directory: directorySchema.optional(), fileIdentity: identitySchema.optional() }).parse(await readJSON(path.join(this.directory, 'last-project.json'), 20000)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('The saved paper shortcut could not be read. Use Locate paper… to reopen the file.', { cause: error }); }
  }
  // Older context records used only the canonical source path. Freeze the
  // folder identities already recorded by the old app before updating Recents.
  // Only those folders may keep using their existing path-keyed namespace.
  contextOwner(file: string, folder: BuildDirectoryIdentity, bind = false) {
    return this.serial(async () => {
      const owner = folderOwner(file, folder), registry = path.join(this.directory, 'legacy-paper-context.json');
      const readOwners = async () => legacyContextSchema.parse(await readJSON(registry, 8192)).owners;
      let owners: string[];
      try { owners = await readOwners(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const recent = await this.read().catch(() => []), last = await this.readLast().catch(() => null);
        const prior = new Map<string, string | null>();
        for (const item of [...recent, last]) {
          if (!item?.path || !item.directory || path.dirname(item.path) !== item.directory.path) continue;
          const identity = digest(folderOwner(item.path, item.directory));
          prior.set(item.path, prior.has(item.path) && prior.get(item.path) !== identity ? null : identity);
        }
        owners = [...prior.values()].filter((id): id is string => id !== null);
        if (bind) {
          const stage = path.join(this.directory, `.legacy-paper-context-${randomUUID()}.json`);
          await writeJSON(stage, { version: 1, owners }, 8192);
          try {
            // A concurrent opener can install this record first. Never replace
            // its snapshot with one taken after it updated the recent projects.
            try { await fs.link(stage, registry); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; owners = await readOwners(); }
          } finally { await fs.unlink(stage); }
        }
      }
      return owners.includes(digest(owner)) ? file : owner;
    });
  }
  rememberLast(location: PaperLocation) { return this.serial(() => writeJSON(path.join(this.directory, 'last-project.json'), location)); }
  replaceLast(file: string, next: PaperLocation | null, write = atomicWrite) { return this.serial(async () => {
    if ((await this.readLast())?.path !== file) return;
    await write(path.join(this.directory, 'last-project.json'), JSON.stringify(next ?? { path: null }));
  }); }
  private async read(): Promise<Item[]> {
    try { return schema.parse(await readJSON(path.join(this.directory, 'recent-projects.json'), 400000)).items; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The recent-project list could not be read. Use Open paper; the existing list was kept.');
      // Upgrade from the single automatic-resume entry, without scanning papers.
      try {
        const saved = await this.readLast();
        if (typeof saved?.path === 'string') {
          const stat = await fs.lstat(path.join(this.directory, 'last-project.json'));
          return [itemSchema.parse({ id: digest(saved.path), name: path.basename(saved.path), ...saved, openedAt: stat.mtime.toISOString() })];
        }
      } catch { /* No previously recorded paper is available. */ }
      return [];
    }
  }
  async record(file: string, directory?: BuildDirectoryIdentity, fileIdentity?: FileIdentity) {
    return this.serial(async () => {
      const items = await this.read(), item = itemSchema.parse({ id: digest(file), name: path.basename(file), path: file, directory: directory ?? await captureBuildDirectory(path.dirname(file)), fileIdentity, openedAt: new Date().toISOString() });
      await fs.mkdir(this.directory, { recursive: true });
      await writeJSON(path.join(this.directory, 'recent-projects.json'), { schemaVersion: 1, items: [item, ...items.filter(previous => previous.path !== file)].slice(0, 30) });
    });
  }
  async list(): Promise<RecentProjects> {
    await this.queue;
    const items = await this.read();
    return { notices: [], items: await Promise.all(items.map(async ({ directory, fileIdentity, ...item }) => {
      let available = false;
      if (directory) try { await paperLocation(item.path, directory, fileIdentity); available = true; } catch { /* Listed for recognition; opening stays disabled. */ }
      return { ...item, available };
    })) };
  }
  async resolve(id: string): Promise<string> {
    return (await this.resolveLocation(id)).path;
  }
  async resolveLocation(id: string) {
    await this.queue;
    const item = (await this.read()).find(item => item.id === id);
    if (!item?.directory) throw new Error(locatePaperMessage);
    return paperLocation(item.path, item.directory, item.fileIdentity);
  }
}
