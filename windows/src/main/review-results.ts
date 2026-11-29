// Personal editor: keep completed answers until the UI has safely recorded them.
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resultSchema, type WaitingResult } from '../shared/contracts.ts';
import { digest, exists, privateDirectory, readJSON, readRegularFile, writeJSON } from './files.ts';
import type { ProjectService } from './project-service.ts';
import type { ReviewRequestResults } from '../shared/review-outcome.ts';

type BatchFiles = { id: string; archive: boolean; inbox: boolean };

export class ReviewResults {
  readonly projects: ProjectService;
  constructor(projects: ProjectService) { this.projects = projects; }
  private async directory(projectId: string) { return privateDirectory(await this.projects.stateDirectory(projectId), 'reviews'); }
  async retain(projectId: string, result: WaitingResult) {
    const p = this.projects.get(projectId), checked = resultSchema.parse(result);
    if (checked.rootFile !== p.name) throw new Error('The result belongs to another document.');
    const file = path.join(await this.directory(projectId), `result-${checked.id}.json`);
    if (await exists(file)) throw new Error('A result with this identity already exists; it was preserved.');
    await writeJSON(file, checked);
  }
  async retainReview(projectId: string, result: Extract<WaitingResult, { kind: 'review' }>) {
    const p = this.projects.get(projectId), checked = resultSchema.parse(result);
    if (checked.kind !== 'review' || !checked.originRequestId || checked.rootFile !== p.name) throw new Error('The review batch does not identify its paper and request.');
    const archive = path.join(await this.directory(projectId), `codex-batch-${checked.id}.json`);
    if (await exists(archive)) throw new Error('A saved review batch already has this identity. The existing batch was preserved.');
    await writeJSON(archive, checked);
    // The archive is also a complete inbox record. A failed second write must
    // not make Codex repeat a batch which is already saved and discoverable.
    try { await this.retain(projectId, checked); } catch { /* Waiting reads the verified archive directly. */ }
  }
  private async batches(directory: string) {
    const groups = new Map<string, BatchFiles>();
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const match = /^(result|codex-batch)-([a-f0-9-]{36})\.json$/.exec(entry.name);
      if (!match) continue;
      const id = match[2], group = groups.get(id) ?? { id, archive: false, inbox: false };
      if (match[1] === 'codex-batch') group.archive = true;
      else group.inbox = entry.isFile();
      groups.set(id, group);
    }
    return [...groups.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
  private async read(directory: string, batch: BatchFiles, rootFile: string) {
    const { id } = batch;
    const read = async (prefix: 'result' | 'codex-batch') => {
      const raw = await readRegularFile(path.join(directory, `${prefix}-${id}.json`));
      const item = resultSchema.parse(JSON.parse(raw.toString('utf8')));
      if (item.id !== id || item.rootFile !== rootFile) throw new Error('Wrong document or result identity.');
      if (prefix === 'codex-batch' && (item.kind !== 'review' || !item.originRequestId)) throw new Error('The archived batch does not identify its review request.');
      return { raw, item };
    };
    // The first committed copy is authoritative. A later, divergent inbox
    // file must never change the original request, suggestion IDs or receipt.
    if (batch.archive) {
      try { return { ...await read('codex-batch'), archived: !batch.inbox }; }
      catch (error) { if (!batch.inbox) throw error; }
    }
    return { ...await read('result'), archived: false };
  }
  async list(projectId: string) {
    const p = this.projects.get(projectId), directory = await this.directory(projectId);
    const items: WaitingResult[] = [], notices: string[] = []; let bytes = 0;
    for (const batch of await this.batches(directory)) try {
      const { raw, item, archived } = await this.read(directory, batch, p.name);
      const receiptFile = path.join(directory, `received-${item.id}.json`);
      if (await exists(receiptFile)) {
        try {
          const receipt = await readJSON(receiptFile, 10000) as any;
          if (receipt.rootFile === p.name && receipt.resultHash === digest(raw) && ['adopted', 'dismissed'].includes(receipt.outcome)) continue;
          throw new Error('Inconsistent acknowledgement');
        } catch { notices.push(`Result ${batch.id}: its acknowledgement could not be verified. Inspect this preserved answer again.`); }
      }
      bytes += raw.length;
      if (items.length >= 100 || bytes > 32000000) { notices.push('More answers remain in the reviews folder. Handle the displayed results, then refresh.'); break; }
      items.push(archived ? { ...item, recoveredFromArchive: true } : item);
    } catch (error) { notices.push(`Result ${batch.id}: ${String(error)}`); }
    return { items: items.sort((a, b) => a.createdAt.localeCompare(b.createdAt)), notices };
  }
  async forRequests(projectId: string, requestIds: string[]): Promise<ReviewRequestResults> {
    const ids = new Set(z.array(z.string().uuid()).min(1).max(500).parse(requestIds));
    const p = this.projects.get(projectId), directory = await this.directory(projectId);
    const items: ReviewRequestResults['items'] = [], notices: string[] = [];
    let bytes = 0;
    for (const batch of await this.batches(directory)) try {
      const { raw, item: result } = await this.read(directory, batch, p.name);
      if (result.kind !== 'review' || !ids.has(result.originRequestId ?? result.id)) continue;
      bytes += raw.length;
      if (items.length >= 100 || bytes > 32000000) { notices.push('This summary is partial: more saved batches remain in the reviews folder.'); break; }
      let receipt: 'adopted' | 'dismissed' | null = null;
      const receiptFile = path.join(directory, 'received-' + result.id + '.json');
      if (await exists(receiptFile)) try {
        const value = await readJSON(receiptFile, 10000) as any;
        if (value.rootFile !== p.name || value.resultHash !== digest(raw) || !['adopted', 'dismissed'].includes(value.outcome)) throw new Error('Invalid receipt');
        receipt = value.outcome;
      } catch { notices.push('Result ' + batch.id + ': delivery could not be confirmed; this result remains available to retry.'); }
      items.push({ result, receipt });
    } catch { notices.push('Result ' + batch.id + ': could not inspect this preserved result; counts may be incomplete.'); }
    return { items: items.sort((a, b) => a.result.createdAt.localeCompare(b.result.createdAt)), notices };
  }
  async acknowledge(projectId: string, id: string, outcome: 'adopted' | 'dismissed') {
    z.string().uuid().parse(id); z.enum(['adopted', 'dismissed']).parse(outcome);
    const p = this.projects.get(projectId), directory = await this.directory(projectId);
    const { raw } = await this.read(directory, { id, archive: true, inbox: true }, p.name);
    await writeJSON(path.join(directory, `received-${id}.json`), { rootFile: p.name, resultHash: digest(raw), outcome, recordedAt: new Date().toISOString() }, 10000);
  }
}
