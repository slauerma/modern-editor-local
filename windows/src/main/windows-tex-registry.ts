import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const readRegisteredPaths = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  "$env:USERPROFILE=[Environment]::GetFolderPath('UserProfile')",
  "$folders=@{}; foreach($f in 'UserProfile','ApplicationData','LocalApplicationData','CommonApplicationData','ProgramFiles') { $folders[$f]=[Environment]::GetFolderPath($f) }",
  '$env:USERPROFILE=$folders.UserProfile; $env:LOCALAPPDATA=$folders.LocalApplicationData; $env:APPDATA=$folders.ApplicationData; $env:ProgramFiles=$folders.ProgramFiles; $env:ProgramData=$folders.CommonApplicationData',
  "$paths=@([Environment]::GetEnvironmentVariable('Path','Machine'), [Environment]::GetEnvironmentVariable('Path','User'))",
  "$fixed=@([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' } | ForEach-Object { $_.Name })",
  '@{paths=$paths; fixed=$fixed; folders=$folders} | ConvertTo-Json -Compress'
].join('; ');

export function registeredBins(paths: string[], drives: string[]) {
  const fixed = new Set(drives.map(drive => drive.toLowerCase()));
  const bins = new Map<string, string>();
  for (const raw of paths.flatMap(value => value.split(';'))) {
    const dir = raw.trim().replace(/^"([^"]+)"$/, '$1').replace(/[\\/]+$/, '');
    if (!/^[a-z]:[\\/]/i.test(dir) || /[%:\x00-\x1f"<>|?*]/.test(dir.slice(2)) ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(dir)) continue;
    const normalized = path.win32.normalize(dir), key = normalized.toLowerCase();
    if (!bins.has(key) && fixed.has(path.win32.parse(normalized).root.toLowerCase())) bins.set(key, normalized);
  }
  return [...bins.values()];
}

export const miktexBinPattern = /[\\/]miktex[\\/]bin(?:[\\/](?:x64|win32|arm64))?$/i;

// A registered directory on a fixed drive can itself be a junction to a share.
export function localTexFile(file: string) {
  const root = path.win32.parse(file).root, parts = file.slice(root.length).split('\\');
  let cursor = root;
  try {
    for (const [index, part] of parts.entries()) {
      cursor = path.win32.join(cursor, part);
      const item = fs.lstatSync(cursor);
      if (item.isSymbolicLink() || (index === parts.length - 1 ? !item.isFile() : !item.isDirectory())) return false;
    }
    return true;
  } catch { return false; }
}

export function registeredMiKTeX(paths: string[], drives: string[], isFile = localTexFile) {
  const engines = registeredBins(paths, drives).filter(bin => miktexBinPattern.test(bin) &&
    isFile(path.win32.join(bin, 'initexmf.exe')) && isFile(path.win32.join(bin, 'pdflatex.exe')));
  return engines.length === 1 ? path.win32.join(engines[0], 'pdflatex.exe') : null;
}

// Read the machine and current-user registrations once per editor process.
// The editor and the portable pilot deliberately do not inherit a usable PATH.
type RegisteredContext = { paths: string[]; fixed: string[]; folders: Record<string,string> };
let detected: RegisteredContext | null | undefined;
export function windowsTexRegistration() {
  if (process.platform !== 'win32') return null;
  if (detected !== undefined) return detected;
  detected = null;
  try {
    const root = process.env.SystemRoot;
    if (!root || !/^[a-z]:\\[^;\r\n]+$/i.test(root)) return null;
    const system = path.win32.join(root, 'System32');
    const powershell = path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const output = execFileSync(powershell, ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', readRegisteredPaths],
      { encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 512 * 1024,
        env: { SystemRoot: root, WINDIR: root, PATH: system } });
    const { paths, fixed, folders } = JSON.parse(output.replace(/^\uFEFF/, ''));
    if (Array.isArray(paths) && Array.isArray(fixed) && fixed.every(drive => typeof drive === 'string') && folders)
      detected = { paths: paths.filter(item => typeof item === 'string'), fixed, folders };
  } catch { /* An explicit Settings choice remains available. */ }
  return detected;
}

export function discoverWindowsMiKTeX() {
  const registration = windowsTexRegistration();
  return registration ? registeredMiKTeX(registration.paths, registration.fixed) : null;
}
