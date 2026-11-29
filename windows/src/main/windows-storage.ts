import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export async function windowsStorage(operation: 'install' | 'publish' | 'replace', ...paths: string[]) {
  if (process.platform !== 'win32' || !['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported Windows storage architecture.');
  const assets = typeof __dirname === 'string' ? __dirname : path.resolve(import.meta.dirname, '../../resources');
  const helper = path.join(assets, 'windows-storage', process.arch + '.exe');
  try {
    await execute(helper, [operation, ...paths.map(file => path.toNamespacedPath(file))], { windowsHide: true, timeout: 15000 });
  } catch (cause) {
    const number = (cause as { code?: number | string }).code;
    const code = ({ 2: 'ENOENT', 3: 'ENOENT', 5: 'EACCES', 32: 'EBUSY', 33: 'EBUSY', 80: 'EEXIST', 183: 'EEXIST' } as Record<number, string>)[Number(number)];
    throw Object.assign(new Error('Windows file operation ' + operation + ' failed (code ' + String(number) + ').', { cause }), { code: code ?? 'EIO' });
  }
}
