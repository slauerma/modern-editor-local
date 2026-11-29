import fs from 'node:fs/promises';
import path from 'node:path';
import { digest, privateDirectory, readJSON, writeJSON } from './files.ts';
import { ReviewReconnectRequired } from './codex-client.ts';

// Lookup is needed only when adopting a thread created before bindings existed.
async function verifyOlderBinding(directory: string, thread: string, owner: string) {
  let inspected = 0;
  for (const paper of await fs.readdir(directory, { withFileTypes: true })) {
    if (!/^[a-f0-9]{64}$/.test(paper.name)) continue;
    if (!paper.isDirectory()) throw new ReviewReconnectRequired();
    const folder = path.join(directory, paper.name);
    for (const conv of await fs.readdir(folder, { withFileTypes: true })) {
      if (!/^[0-9a-f-]{36}$/i.test(conv.name)) continue;
      if (!conv.isDirectory() || ++inspected > 5000) throw new ReviewReconnectRequired();
      const data = await readJSON(path.join(folder, conv.name, 'conversation.json'), 1_000_000) as {
        owner: string; threadStore?: string; threadId?: string; previousThreads?: { store: string; id: string }[]
      };
      if (typeof data.owner !== 'string' || digest(data.owner) !== paper.name) throw new ReviewReconnectRequired();
      if (data.owner !== owner && ((data.threadStore === 'me' && data.threadId === thread) ||
          data.previousThreads?.some(item => item.store === 'me' && item.id === thread))) throw new ReviewReconnectRequired();
    }
  }
}

let writing: Promise<unknown> = Promise.resolve();
export function bindReviewThread(directory: string, thread: string, owner: string, adopting: boolean) {
  const operation = writing.then(async () => {
    const parent = await privateDirectory(path.dirname(directory), 'review-thread-owners');
    const file = path.join(parent, digest(thread) + '.json'), paper = digest(owner);
    try {
      const binding = await readJSON(file, 4096) as { paper: string };
      if (binding.paper !== paper) throw new ReviewReconnectRequired();
      return;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ReviewReconnectRequired(); }
    if (adopting) {
      try { await verifyOlderBinding(directory, thread, owner); }
      catch { throw new ReviewReconnectRequired(); }
    }
    await writeJSON(file, { paper }, 4096);
  });
  writing = operation.catch(() => {});
  return operation;
}
