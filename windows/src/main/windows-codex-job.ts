import { randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const jobs = new WeakMap<ChildProcessWithoutNullStreams, { helper: string; id: string }>();
const ownerError = 0x4d450001;

export function startOwnedProcess(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  const options = { cwd, env, shell: false, windowsHide: true };
  if (process.platform !== 'win32') return spawn(executable, args, { ...options, detached: true });
  if (!['arm64', 'x64'].includes(process.arch) || !path.isAbsolute(executable)) {
    throw new Error('A Windows tool needs a supported architecture and an absolute executable path.');
  }
  const assets = typeof __dirname === 'string' ? __dirname : path.resolve(import.meta.dirname, '../../resources');
  const helper = path.join(assets, 'windows-codex-job', process.arch + '.exe');
  const id = randomUUID();
  const child = spawn(helper, ['run', String(process.pid), id, executable, ...args], options);
  jobs.set(child, { helper, id });
  return child;
}

export function stopOwnedProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  // The tool gets an EOF grace period. The Windows supervisor then terminates the
  // entire job and confirms zero members before exiting and releasing its pipes.
  const job = jobs.get(child);
  return new Promise<void>((resolve, reject) => {
    let signal: Promise<void> = Promise.resolve();
    let controlError = '';
    const grace = setTimeout(() => {
      if (!child.pid) return;
      if (job) {
        signal = execute(job.helper, ['stop', String(child.pid), job.id], { timeout: 3200, windowsHide: true })
          .then(() => {}, error => { controlError = error.message; });
      } else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Process group already exited. */ } }
    }, job ? 750 : 1500);
    const deadline = job ? setTimeout(() => {
      // Losing the supervisor closes the only job handle (kill-on-close).
      // Report a failure when its affirmative empty-job result could not be obtained.
      child.kill('SIGKILL');
      reject(new Error('Could not confirm that Windows stopped the tool and its child processes.' + (controlError ? ' ' + controlError : '')));
    }, 6000) : undefined;
    child.once('close', (code, reason) => {
      clearTimeout(grace); clearTimeout(deadline);
      void signal.then(() => {
        if (job && (code === ownerError || reason)) reject(new Error('The Windows process owner could not confirm clean shutdown of the tool.'));
        else resolve();
      });
    });
    try { child.stdin.end(); } catch { /* The explicit job signal also works with a broken pipe. */ }
  });
}

// Existing Codex callers and the versioned process-lifetime test use these names.
export { startOwnedProcess as startCodexProcess, stopOwnedProcess as stopCodexProcess };
