import type { BigIntStats } from 'node:fs';
import { z } from 'zod';

// NTFS file IDs can exceed JavaScript's exact integer range. Keep the numeric
// spelling of existing records and use decimal strings for larger values.
const part = z.union([z.number().int().nonnegative(), z.string().regex(/^[1-9][0-9]{0,19}$/)]);
export const fileIdentitySchema = z.object({ dev: part, ino: part }).strict();
export type FileIdentity = z.infer<typeof fileIdentitySchema>;
type IdParts = Pick<BigIntStats, 'dev' | 'ino'>;
const exact = (value: bigint) => value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : String(value);
export function fileIdentity(stat: IdParts): FileIdentity { return { dev: exact(stat.dev), ino: exact(stat.ino) }; }
export function sameFile(stat: IdParts, expected: FileIdentity | IdParts) {
  if ((typeof expected.dev === 'number' && !Number.isSafeInteger(expected.dev)) ||
      (typeof expected.ino === 'number' && !Number.isSafeInteger(expected.ino))) return false;
  return stat.dev === BigInt(expected.dev) && stat.ino === BigInt(expected.ino);
}

type FileVersion = Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'>;
export function sameFileVersion(before: FileVersion, after: FileVersion) {
  return sameFile(before, after) && before.size === after.size &&
    before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}
