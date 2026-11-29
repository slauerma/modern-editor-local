import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { localTexFile, miktexBinPattern, readRegisteredPaths, registeredBins } from '../../src/main/windows-tex-registry.ts';

export async function findRegisteredTex(paths: string[], drives: string[], isFile: (file: string) => Promise<boolean>) {
  const texLive = new Map<string,{ file: string; complete: boolean }>();
  const miktexBins: Record<string,boolean>[] = [];
  let recognizedPerlOnPath = false;
  for (const normalized of registeredBins(paths, drives)) {
    // Query known TeX and Perl layouts only. No PATH search for a command, profile
    // recursion, executable launch, or network-share enumeration.
    if (/[\\/]bin[\\/](?:windows|win32)$/i.test(normalized)) {
      const latexmk = path.win32.join(normalized, 'latexmk.exe');
      const database = path.win32.join(normalized,'..','..','tlpkg','texlive.tlpdb');
      if (await isFile(database) && await isFile(latexmk)) {
        const otherTools = ['pdflatex','kpsewhich','bibtex','synctex'];
        const present = await Promise.all(otherTools.map(name => isFile(path.win32.join(normalized,name + '.exe'))));
        texLive.set(latexmk.toLowerCase(),{ file:latexmk, complete:present.every(Boolean) });
      }
    } else if (miktexBinPattern.test(normalized) &&
               await isFile(path.win32.join(normalized, 'initexmf.exe'))) {
      const tools: Record<string,boolean> = {};
      for (const name of ['latexmk','pdflatex','bibtex','kpsewhich','synctex','xelatex','lualatex','perl']) {
        tools[name] = await isFile(path.win32.join(normalized,name + '.exe'));
      }
      miktexBins.push(tools);
    } else if (!recognizedPerlOnPath && /[\\/](?:perl(?:64)?|activeperl(?:64)?)[\\/]bin$/i.test(normalized)) {
      recognizedPerlOnPath = await isFile(path.win32.join(normalized,'perl.exe'));
    }
  }
  return { texLive: [...texLive.values()], miktexBins, recognizedPerlOnPath };
}

async function runPowerShell(command: string, timeout: number, extra: NodeJS.ProcessEnv = {}) {
  const root = process.env.SystemRoot;
  if (!root || !/^[a-z]:\\/i.test(root)) throw new Error('Windows system directory unavailable');
  const shell = path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const { stdout } = await promisify(execFile)(shell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',command],
    { encoding:'utf8', windowsHide:true, timeout, maxBuffer:512 * 1024, env:{ ...process.env, ...extra } });
  return stdout.replace(/^\uFEFF/, '').trim();
}

async function confirm(candidate: string) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$text='Use this registered TeX Live installation to compile the disposable test manuscripts?' + [Environment]::NewLine + [Environment]::NewLine + $env:ME_TEX_CANDIDATE",
    "$answer=(New-Object -ComObject WScript.Shell).Popup($text,90,'Modern Editor | Windows TeX check',65828)",
    '[Console]::WriteLine($answer)'
  ].join('; ');
  console.log('An existing TeX Live installation was found. Choose Yes in the Windows prompt to use it for this test.');
  try {
    const answer = await runPowerShell(script,100000,{ ME_TEX_CANDIDATE:candidate });
    if (answer === '6') return 'accepted';
    if (answer === '7') return 'declined';
    if (answer === '-1') return 'timed-out';
  } catch { /* The diagnostic and remaining stages can still complete. */ }
  return 'prompt-unavailable';
}

export async function chooseRegisteredTex(candidates: { file:string; complete:boolean }[], offer: boolean, ask = confirm) {
  const complete = candidates.filter(c => c.complete);
  if (!offer || complete.length !== 1) return { decision:'not-offered', selected:undefined };
  const decision = await ask(complete[0].file);
  return { decision, selected:decision === 'accepted' ? complete[0].file : undefined };
}

export async function windowsTexHints(offer: boolean) {
  try {
    const { paths, fixed } = JSON.parse(await runPowerShell(readRegisteredPaths,8000));
    if (!Array.isArray(paths) || !Array.isArray(fixed) || !fixed.every(p => typeof p === 'string')) throw new Error('Invalid path data');
    const hints = await findRegisteredTex(paths.filter(p => typeof p === 'string'), fixed, async file => localTexFile(file));
    const { decision, selected } = await chooseRegisteredTex(hints.texLive,offer);
    if (offer && !selected) for (const tool of hints.texLive) console.log('Registered TeX Live latexmk: ' + tool.file);
    if (hints.miktexBins.length) console.log('Found a registered MiKTeX installation.');
    return { selected, diagnostics:{ registeredPathsRead:true, texLiveWithLatexmk:hints.texLive.length,
      completeTexLive:hints.texLive.filter(c => c.complete).length, miktexFound:hints.miktexBins.length > 0,
      miktexBins:hints.miktexBins, recognizedPerlOnPath:hints.recognizedPerlOnPath, decision } };
  } catch {
    return { selected:undefined, diagnostics:{ registeredPathsRead:false, texLiveWithLatexmk:null, completeTexLive:null,
      miktexFound:null, miktexBins:null, recognizedPerlOnPath:null, decision:'not-offered' } };
  }
}
