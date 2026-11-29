import fs from 'node:fs/promises';
import path from 'node:path';
import { assertBuildDirectory, captureBuildDirectory } from './build-input-plan.ts';
import { readBuildFile } from './build-records.ts';
import { digest } from './files.ts';

// Plain text resources in MiKTeX's unicode-data package. These are data for
// the selected distribution's format and font loaders, never manuscript input.
const tables = [
  'BidiBrackets.txt', 'BidiMirroring-5-1-0.txt', 'BidiMirroring.txt', 'CaseFolding.txt',
  'EastAsianWidth.txt', 'GraphemeBreakProperty.txt', 'LineBreak.txt', 'MathClass-15.txt',
  'PropList.txt', 'ScriptExtensions.txt', 'Scripts.txt', 'SpecialCasing.txt', 'UnicodeData.txt',
  'WordBreakProperty.txt', 'emoji-data.txt',
];
const relativeDirectory = 'tex/generic/unicode-data';

export async function readMiKTeXFormatUnicode(packages: string) {
  const origin = await captureBuildDirectory(packages);
  const files: { name: string; bytes: Buffer; path: string; hash: string }[] = [];
  let total = 0;
  for (const name of tables) {
    const relative = path.join(relativeDirectory, name);
    try {
      const bytes = await readBuildFile(origin, relative, 8_000_000);
      total += bytes.length;
      if (!bytes.length || total > 16_000_000) throw new Error('Invalid MiKTeX Unicode data size: ' + name);
      files.push({ name, path: path.join(packages, relative), bytes, hash: digest(bytes) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  for (const required of ['GraphemeBreakProperty.txt', 'ScriptExtensions.txt']) {
    if (!files.some(file => file.name === required))
      throw new Error('The selected MiKTeX installation lacks ' + required + '. Install or update its unicode-data package.');
  }
  const inputs = files.map(file => ({ path: file.path, hash: file.hash, copy: file.name }));
  return {
    inputs, total, fingerprint: digest(JSON.stringify(inputs)),
    async stageInto(directory: string) {
      const target = await captureBuildDirectory(directory);
      for (const file of files) {
        await assertBuildDirectory(directory, target);
        await fs.writeFile(path.join(directory, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
      }
    },
  };
}
