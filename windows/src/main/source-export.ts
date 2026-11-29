import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { SourceRecovery } from '../shared/contracts.ts';
import { documentStatePath, legacyVersions, regularDirectory } from './document-state.ts';
import { digest, readRegularFile, readJSON, windowsSourceSave } from './files.ts';
import { fileIdentitySchema } from './file-identity.ts';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Export is deliberately independent of review validation and never replaces a file.
export async function writeSourceCopy(file: string, text: string) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(text, 'utf8'); await handle.sync(); }
  catch (error) { throw new Error(`The source copy could not be completed at ${file}. A partial new file may exist; the original is unchanged. ${String(error)}`); }
  finally { await handle.close(); }
}

async function readRegular(file: string, limit: number) {
  return utf8.decode(await readRegularFile(file, limit));
}

// The state marker can still identify the paper after a partial Windows replacement.
export async function paperForMarker(marker: string) {
  const state = path.dirname(marker), documents = path.dirname(state), home = path.dirname(documents);
  if (!path.isAbsolute(marker) || path.basename(documents) !== 'documents' || path.basename(home) !== '.modern-editor' ||
      !(await Promise.all([home, documents, state].map(regularDirectory))).every(Boolean) ||
      !(await fs.lstat(marker)).isFile() || await fs.realpath(marker) !== marker)
    throw new Error('Choose the document.json in the paper’s own Modern Editor state folder.');
  const data = await readJSON(marker, 10000) as { schemaVersion?: number; rootFile?: string } | null;
  const name = data?.rootFile;
  if (data?.schemaVersion !== 1 || typeof name !== 'string' || !/\.(tex|txt)$/i.test(name) ||
      /[<>:"/\\|?*\x00-\x1f]/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name))
    throw new Error('The recovery marker has an invalid paper name.');
  const paper = path.join(path.dirname(home), name);
  if (documentStatePath(paper) !== state) throw new Error('The selected recovery marker belongs to a different paper.');
  return paper;
}

// Read-only escape hatch, including when review.json is corrupt. Never repair, select
// a winner, change the open project, or rewrite any source/recovery record here.
export async function inspectSourceRecovery(file: string): Promise<SourceRecovery> {
  if (path.basename(file) === 'document.json') file = await paperForMarker(file);
  const name = path.basename(file), directory = await fs.realpath(path.dirname(file));
  if (!['.tex', '.txt'].includes(path.extname(name).toLowerCase())) throw new Error('Choose a .tex or .txt document.');
  const result: SourceRecovery = { name, choices: [], notices: [] };
  try { result.choices.push({ label: 'Source currently on disk', text: await readRegular(path.join(directory, name), 8000000) }); }
  catch (error) { result.notices.push(String(error)); }
  const seen = new Set(result.choices.map(choice => digest(choice.text)));
  let total = result.choices.reduce((n, c) => n + Buffer.byteLength(c.text), 0);
  const add = (label: string, text: string) => {
    const hash = digest(text);
    if (seen.has(hash)) return;
    if (result.choices.length >= 100 || total + Buffer.byteLength(text) > 32000000) throw new Error('Recovery preview limit reached. Remaining versions are preserved in the recovery/backups folders.');
    seen.add(hash); total += Buffer.byteLength(text); result.choices.push({ label, text });
  };
  const home = path.join(directory, '.modern-editor');
  const document = documentStatePath(path.join(directory, name));
  for (const [kind, parts] of [
    ['Document', [home, path.join(home, 'documents'), document]],
    ['Legacy', [home]]
  ] as const) try {
    if (!(await Promise.all(parts.map(regularDirectory))).every(Boolean)) continue;
    const base = parts[parts.length - 1], recovery = path.join(base, 'recovery');
    if (await regularDirectory(recovery)) {
      const entries = await fs.readdir(recovery, { withFileTypes: true });
      const archives = entries.filter(e => /^conflict-[a-f0-9-]+-(session|save)\.json$/.test(e.name)).map(e => e.name);
      const dated = await Promise.all(archives.map(async record => ({ record, date: (await fs.lstat(path.join(recovery, record))).mtimeMs })));
      const records = ['session.json', 'save.json', ...dated.sort((a, b) => b.date-a.date).map(x => x.record)];
      if (records.length > 1002) result.notices.push('Only the 1,000 most recent archived records are inspected. Older records remain on disk.');
      for (const record of records.slice(0, 1002)) try {
        const file = path.join(recovery, record);
        const saved = await readJSON(file) as any;
        if (saved?.schemaVersion !== 1 || typeof saved.text !== 'string' || saved.text.length > 2000000 ||
            saved.review?.rootFile !== name || !/^[a-f0-9]{64}$/.test(saved.baseDiskHash) ||
            (saved.revision !== undefined && (!Number.isSafeInteger(saved.revision) || saved.revision < 0))) throw new Error('Invalid source identity or recovery envelope.');
        const when = new Date((await fs.stat(file)).mtimeMs).toLocaleString();
        const type = record.startsWith('conflict-') ? 'archived recovery' : record === 'session.json' ? 'recovery session' : 'interrupted save';
        add(`${kind} ${type} · ${when}${saved.revision === undefined ? '' : ` · revision ${saved.revision}`}`, saved.text);
        if (kind === 'Document' && record === 'save.json' && typeof saved.targetDiskHash === 'string' &&
            /^[a-f0-9]{64}$/.test(saved.targetDiskHash) && fileIdentitySchema.safeParse(saved.windowsOriginal).success) {
          const pending = windowsSourceSave(recovery, saved, 'win32');
          if (pending && await regularDirectory(pending.stage)) {
            for (const [leaf, label] of [['displaced', 'Displaced source'], ['edited', 'Staged edit']]) {
              try {
                const entry = path.join(pending.stage, leaf);
                if (!(await fs.lstat(entry)).isFile()) throw new Error('Expected a regular recovery file.');
                const bytes = await readRegularFile(entry, 2_000_000);
                add(label + ' · ' + digest(bytes).slice(0, 12), utf8.decode(bytes));
              } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') result.notices.push(label + ' could not be read. ' + String(e)); }
            }
          }
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.notices.push(`${record}: ${String(error)}`); if (String(error).includes('preview limit')) break; }
    }
    const backups = path.join(base, 'backups');
    if (!(await regularDirectory(backups))) continue;
    if (kind === 'Legacy') {
      const versions = await legacyVersions(base, name, result.notices);
      for (const version of versions.sort((a, b) => b.modified.getTime() - a.modified.getTime())) {
        let text: string;
        try { text = utf8.decode(version.bytes); }
        catch { result.notices.push(`Legacy source backup ${version.hash} could not be decoded as UTF-8.`); continue; }
        add(`Legacy source backup · ${version.modified.toLocaleString()}`, text);
      }
      continue;
    }
    const identity = await readJSON(path.join(base, 'document.json')) as any;
    if (identity.rootFile !== name) { result.notices.push(`${kind} backups belong to another or unidentified document; they were preserved.`); continue; }
    const entries = (await fs.readdir(backups)).filter(n => /^source-[a-f0-9]{64}\.tex$/.test(n));
    const dated = await Promise.all(entries.map(async record => ({ record, date: (await fs.lstat(path.join(backups, record))).mtimeMs })));
    for (const { record, date } of dated.sort((a,b) => b.date-a.date).slice(0,1000)) try {
      const bytes = await readRegularFile(path.join(backups, record), 8000000);
      if (record !== `source-${digest(bytes)}.tex`) throw new Error('Backup checksum does not match its name.');
      add(`${kind} source backup · ${new Date(date).toLocaleString()}`, utf8.decode(bytes));
    } catch (error) { result.notices.push(`${record}: ${String(error)}`); if (String(error).includes('preview limit')) break; }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.notices.push(String(error)); }
  return result;
}
