// Optional reading-state cache. It never supplies source/review recovery or a
// fresh-build verdict; restored PDFs are snapshots until the author compiles.
import path from 'node:path';
import { z } from 'zod';
import { engineSchema, type Build } from '../shared/contracts.ts';
import { digest } from './files.ts';
import { assertBuildRecord, readBuildRecord, readBuildFile, type BuildRecordWriter } from './build-records.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const cachedBuildSchema = z.object({
  purpose: z.literal('paper').optional(),
  id: z.string().uuid(), engine: engineSchema, success: z.literal(true), clean: z.boolean(), dependenciesVerified: z.boolean().optional(), sourceHash: hash,
  diagnostics: z.array(z.object({ severity: z.enum(['error', 'warning']), message: z.string().max(10000), file: z.string().max(10000).optional(), line: z.number().int().nonnegative().optional() })).max(50),
  log: z.string().max(30000), elapsedMs: z.number().finite().nonnegative()
});
const snapshotSchema = z.object({ schemaVersion: z.literal(1), owner: z.string().max(10000), build: cachedBuildSchema, pdfHash: hash, syncTexHash: hash.nullable(), preparedSourceHash: hash.optional(), syncTexInput: z.string().max(10000).refine(path.isAbsolute).optional() });

export async function rememberPdf(record: BuildRecordWriter, build: Build, expectedHash?: string, syncTexInput?: string) {
  if (build.purpose && build.purpose !== 'paper') throw new Error('A comparison or proposal preview cannot become a restored paper PDF.');
  const { owner, id, sourceHash } = record.marker;
  if (build.id !== id || build.sourceHash !== sourceHash) throw new Error('The PDF does not match this build record.');
  await assertBuildRecord(record);
  const stem = path.basename(owner).replace(/\.(?:tex|txt)$/i, '');
  const pdf = await readBuildFile(record.output, stem + '.pdf', 100000000);
  if (expectedHash && digest(pdf) !== expectedHash) throw new Error('The compiled PDF changed before it could be retained.');
  let syncTexHash: string | null = null;
  try { syncTexHash = digest(await readBuildFile(record.output, stem + '.synctex.gz', 32000000)); } catch {}
  const compiledSource = await readBuildFile(record.output, path.basename(owner), 2000000);
  const original = await readBuildFile(record.records, '.editor-original-source.tex', 2000000);
  if (digest(original) !== build.sourceHash) throw new Error('The original source snapshot changed.');
  const preparedSourceHash = digest(compiledSource) === build.sourceHash ? undefined : digest(compiledSource);
  const snapshot = snapshotSchema.parse({ schemaVersion: 1, owner, build, pdfHash: digest(pdf), syncTexHash, preparedSourceHash, syncTexInput });
  await record.writeSnapshot(snapshot);
}

export async function restorePdf(cache: string, owner: string, id: string) {
  const record = await readBuildRecord(cache, id).catch(cause => { throw new Error('This cached PDF has no verified build record. Compile again to regenerate it. Source and review recovery were kept.', { cause }); });
  const directory = record.output.path;
  const snapshot = snapshotSchema.parse(JSON.parse((await readBuildFile(record.records, '.editor-pdf-snapshot.json', 1000000)).toString('utf8')));
  if (snapshot.owner !== owner || record.marker.owner !== owner || snapshot.build.id !== id || record.marker.sourceHash !== snapshot.build.sourceHash) throw new Error('The PDF snapshot belongs to another paper or draft.');
  const stem = path.basename(owner).replace(/\.(?:tex|txt)$/i, ''), pdf = path.join(directory, stem + '.pdf');
  const compiledSource = await readBuildFile(record.output, path.basename(owner), 2000000), bytes = await readBuildFile(record.output, stem + '.pdf', 100000000);
  if (snapshot.preparedSourceHash && digest(compiledSource) !== snapshot.preparedSourceHash) throw new Error('The prepared PDF source changed.');
  const source = await readBuildFile(record.records, '.editor-original-source.tex', 2000000);
  if (!snapshot.preparedSourceHash && digest(compiledSource) !== snapshot.build.sourceHash) throw new Error('The compiled PDF source changed.');
  if (digest(source) !== snapshot.build.sourceHash || digest(bytes) !== snapshot.pdfHash || bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('The PDF snapshot changed.');
  if (snapshot.syncTexHash && digest(await readBuildFile(record.output, stem + '.synctex.gz', 32000000)) !== snapshot.syncTexHash) throw new Error('The PDF position map changed.');
  await assertBuildRecord(record);
  return { build: snapshot.build, text: new TextDecoder('utf-8', { fatal: true }).decode(source), directory, output: record.output, pdf, pdfHash: snapshot.pdfHash, preparedSourceHash: snapshot.preparedSourceHash, syncTexInput: snapshot.syncTexInput };
}
