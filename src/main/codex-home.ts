import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { privateDirectory } from './files.ts';

/** ME owns this store. Never inherit another application's threads or sign-in. */
export const codexHome = (runtime: string) => path.resolve(runtime, 'codex-home');

// Matches Electron's userData location. The login helper runs without Electron.
export function loginRuntime(env: NodeJS.ProcessEnv = process.env, platform = process.platform, home = os.homedir()) {
  if (env.MODERN_EDITOR_RUNTIME_DIR) return path.resolve(env.MODERN_EDITOR_RUNTIME_DIR);
  const data = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(data, 'Modern Codex Editor', 'editor-data');
}

export async function prepareCodexHome(directory: string) {
  await fs.mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
  await privateDirectory(path.dirname(directory), path.basename(directory));
}

export function codexEnvironment(directory: string, inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...inherited };
  // Host-app session IDs/traces and injected credentials must not cross the boundary.
  for (const key of ['CODEX_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_ROLLOUT_TRACE_ROOT', 'CODEX_ACCESS_TOKEN', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_CONNECTORS_TOKEN']) delete env[key];
  return { ...env, CODEX_HOME: directory, CODEX_SQLITE_HOME: directory, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'modern_codex_editor' };
}

export const codexStorageArgs = (directory: string) => ['-c', `sqlite_home=${JSON.stringify(directory)}`];

export function checkedLoginUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Codex did not return a sign-in link.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Codex returned an unsupported sign-in link.'); }
  if (url.protocol !== 'https:' || !['auth.openai.com', 'chatgpt.com'].includes(url.hostname) || url.username || url.password || url.port) throw new Error('Codex returned an unsupported sign-in link.');
  return url.href;
}
