import fs from 'node:fs/promises';
import path from 'node:path';
import { assertBuildDirectory, captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { digest } from './files.ts';
import { sameFileVersion } from './file-identity.ts';

export type LuaFormatOpen = { code: 0; openedLuaFormat: string };

const receiptError = 'LuaLaTeX did not confirm opening the prepared private format.';
const changedError = 'The prepared LuaLaTeX format changed during compilation.';

function verifyEngineLog(log: string, expected: string) {
  const formats: string[] = [];
  for (const line of log.split(/\r?\n/)) {
    // Only native log records of the observed severity and category qualify.
    // The setup message that echoes the command line also contains the .fmt.
    const match = /^(?:\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:[,.]\d+)?(?:Z|[+-]\d\d:?\d\d)?\s+)?WARN\s+lualatex\.core - still open: (.+)$/.exec(line);
    if (!match) continue;
    const file = match[1].trim().replace(/^"([^"]+)"$/, '$1');
    if (/\.fmt$/i.test(file)) formats.push(file);
  }
  if (formats.length !== 1 || !path.win32.isAbsolute(formats[0]) ||
      path.win32.normalize(formats[0]).toLowerCase() !== path.win32.normalize(expected).toLowerCase())
    throw new Error(receiptError);
}

export async function prepareLuaFormatWitness(format: string, env: NodeJS.ProcessEnv) {
  const data = env.MIKTEX_USERDATA;
  if (!data || !path.isAbsolute(data) || !path.isAbsolute(format)) throw new Error(receiptError);
  const parent = await captureBuildDirectory(path.dirname(data));
  const owner = await captureBuildDirectory(path.dirname(format));
  const original = await fs.lstat(format, { bigint: true });
  const hash = async () => {
    try {
      if (!sameFileVersion(original, await fs.lstat(format, { bigint: true }))) throw new Error(changedError);
      const bytes = await readBuildFile(owner, path.basename(format), 256 * 1024 * 1024);
      if (bytes.length && sameFileVersion(original, await fs.lstat(format, { bigint: true }))) return digest(bytes);
    } catch (cause) { throw new Error(changedError, { cause }); }
    throw new Error(changedError);
  };
  const expectedHash = await hash();
  return {
    async run(launch: (passEnv: NodeJS.ProcessEnv) => Promise<number | null>): Promise<number | null | LuaFormatOpen> {
      await assertBuildDirectory(parent.path, parent);
      const pass = await fs.mkdtemp(path.join(parent.path, 'pass-'));
      const passOwner = await captureBuildDirectory(pass);
      try {
        const passData = path.join(pass, 'd'), log = path.join(pass, 'log');
        await fs.mkdir(passData, { mode: 0o700 });
        await fs.mkdir(log, { mode: 0o700 });
        const logOwner = await captureBuildDirectory(log);
        const passEnv = { ...env, MIKTEX_USERDATA: passData, MIKTEX_COMMONDATA: passData,
          MIKTEX_LOG_DIR: log, MIKTEX_CORE_USERLOGDIRECTORY: log, MIKTEX_CORE_COMMONLOGDIRECTORY: log };
        if (await hash() !== expectedHash) throw new Error(changedError);
        const code = await launch(passEnv);
        if (code !== 0) return code;
        // TeX may write its data tree. A log there cannot attest to the load.
        let bytes: Buffer;
        try { bytes = await readBuildFile(logOwner, 'lualatex.log', 1_000_000); }
        catch (cause) { throw new Error(receiptError, { cause }); }
        verifyEngineLog(bytes.toString('utf8'), format);
        if (await hash() !== expectedHash) throw new Error(changedError);
        return { code: 0, openedLuaFormat: format };
      } finally {
        await assertBuildDirectory(parent.path, parent);
        await assertBuildDirectory(pass, passOwner);
        await fs.rm(pass, { recursive: true });
      }
    },
  };
}
