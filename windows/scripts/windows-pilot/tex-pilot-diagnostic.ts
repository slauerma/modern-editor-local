import { luaFontModules, missingLuaFiles, unresolvedLuaFontModule } from '../../src/main/miktex-lua-modules.ts';

// Inspect the editor's full process log. The compact Build.log can discard
// the format-builder entry before the manuscript's two required passes.
export function coldXeFormatEvidence(log: string) {
  const lines = log.split(/\r?\n/);
  const builder = 'Preparing the private MiKTeX xelatex format.';
  const start = lines.indexOf(builder);
  if (start < 0 || start !== lines.lastIndexOf(builder)) return null;
  const stages = lines.filter(line => /^MiKTeX (?:pdflatex|bibtex|xelatex|lualatex)$/.test(line));
  if (stages.length < 2 || stages.some(line => line !== 'MiKTeX xelatex') ||
    lines.indexOf('MiKTeX xelatex') < start) return null;
  return { coldFormatBuilderObserved:true, manuscriptPasses:stages.length, observedStages:stages.map(() => 'xelatex') };
}

export function texPilotCaseFailure(details: ReturnType<typeof texPilotDiagnostic>, reason: string,
  passedPrerequisites: readonly string[] | undefined, buildEvidence?: Record<string, unknown>) {
  const evidence = { phase: passedPrerequisites ? 'workflow' : 'prerequisite-check', ...buildEvidence, diagnostic: details.diagnostic };
  if (passedPrerequisites && details.missing) {
    const disputed = details.missing.filter(file => passedPrerequisites.some(found => found.toLowerCase() === file.toLowerCase()));
    if (disputed.length) {
      const diagnostic = 'preflight-runtime-lookup-disagreement';
      return { status:'FAIL', reason:diagnostic,
        evidence:{ ...evidence, diagnostic, workflowCheck:reason, foundByPreflight:disputed, reportedMissing:details.missing } };
    }
    return { status:'SKIP', reason:details.diagnostic, missing:details.missing, evidence };
  }
  return { status:'FAIL', reason, evidence };
}

// Only synthetic fixture diagnostics reach this classifier. Published receipts
// contain fixed categories and component basenames, never free-form tool output.
export function texPilotDiagnostic(message: string, code?: string) {
  const missingAt = message.indexOf(missingLuaFiles);
  if (missingAt >= 0) {
    const list = message.slice(missingAt + missingLuaFiles.length).split('. Check these packages', 1)[0];
    const missing = luaFontModules.filter(module => list.includes(module.package + ' (' + module.name + '.lua)'))
      .map(module => module.name + '.lua');
    if (missing.length) return { diagnostic:'missing-lua-font-package-files', missing };
  }
  const reported = message.match(/The MiKTeX (manuscript engine|font indexer) reported (module ['"][a-zA-Z0-9_-]+['"] not found)/);
  const named = reported && unresolvedLuaFontModule(reported[2]);
  if (reported && named) return { diagnostic: (reported[1] === 'manuscript engine' ? 'lua-manuscript' : 'lua-font-indexer') + '-cannot-resolve-' + named.name };
  const manuscript = message.split(/^MiKTeX lualatex\r?$/m);
  const unresolved = unresolvedLuaFontModule(manuscript.at(-1)!);
  if (unresolved) {
    if (manuscript.length > 1) return { diagnostic:'lua-manuscript-cannot-resolve-' + unresolved.name };
    if (/could not build the private Latin Modern font index/i.test(message))
      return { diagnostic:'lua-font-indexer-cannot-resolve-' + unresolved.name };
    return { diagnostic:'lua-cannot-resolve-' + unresolved.name };
  }
  if (/MiKTeX could not check the location of (?:alt_getopt|lua-uni-case|lua-uni-parse|lua-uni-normalize|lualibs)\.lua/.test(message))
    return { diagnostic:'lua-font-package-lookup-failed' };
  if (/The LuaLaTeX recorder did not (?:list|identify a unique) lua-uni-(?:case|parse|normalize)\.lua/.test(message))
    return { diagnostic:'lua-unicode-input-origin-unverified' };
  if (/File [`'"](?:GraphemeBreakProperty|ScriptExtensions)\.txt['"] not found/i.test(message))
    return { diagnostic:'engine-cannot-resolve-unicode-data' };
  const component = message.match(/(?:LaTeX Error: )?File [`'"]([A-Za-z0-9_+.-]{1,90}\.(?:sty|cls|bst|def|cfg|ldf|tfm))['"] not found/i)?.[1] ??
    message.match(/BibTeX style is missing from the manuscript and the installed MiKTeX files:\s*([A-Za-z0-9_+.-]{1,90}\.bst)\b/i)?.[1];
  if (component) return { diagnostic:'missing-package-file', missing:[component] };
  const format = message.match(/(?:can(?:not|'t) find (?:the )?format file|format file not found:)\s*[`'"]?([a-zA-Z0-9_-]{1,60}\.fmt)\b/i)?.[1] ??
    message.match(/(?:sorry,? but )?(?:the following format file could not be found|could not find (?:the )?format file)[:\s]+[`'"]?([a-zA-Z0-9_-]{1,60}\.fmt)\b/i)?.[1];
  if (format) return { diagnostic:'missing-format', missing:[format] };
  if (/format file (?:could not be found|is missing|not found)|(?:can't|cannot|could not) find (?:the )?format file/i.test(message))
    return { diagnostic:'missing-format', missing:['engine format'] };
  const fontModule = message.match(/(?:module|file) ['"](luaotfload[-.a-zA-Z0-9]{0,60})['"] not found/i)?.[1];
  if (fontModule) return { diagnostic:'missing-font-loader', missing:[fontModule] };
  if (/font[\s\S]{0,160}(?:Latin Modern Roman|lmroman\d+[-\w]*)[\s\S]{0,140}(?:not found|cannot be found|not loadable)/i.test(message))
    return { diagnostic:'missing-font', missing:['Latin Modern Roman'] };
  if (/(?:unknown|unrecogni[sz]ed|invalid|illegal) (?:command[- ]line )?(?:option|switch)|option .{1,80}(?:not recognized|not valid)/i.test(message)) return { diagnostic:'unsupported-command-option' };
  if (code === 'EACCES' || code === 'EPERM' || /access (?:is |was )?denied|permission denied/i.test(message)) return { diagnostic:'executable-or-file-access-denied' };
  if (code === 'ENOENT' || /Executable not found|spawn [^\n]* ENOENT|CreateProcess failed[^\n]*(?:error[ :=]+2\b|not found)/i.test(message)) return { diagnostic:'required-file-or-executable-unavailable' };
  if (code === 'ETIMEDOUT' || /exceeded its time limit|version check timed out/i.test(message)) return { diagnostic:'engine-or-probe-timeout' };
  if (/registered-engine-is-not-miktex|registered-miktex-required|supported-tex-live-distribution-required|requires either XeTeX or LuaTeX/i.test(message)) return { diagnostic:'unexpected-tex-engine' };
  if (/\binternal error\b/i.test(message) && /MiKTeX|miktex-[a-z]+\.exe/i.test(message)) return { diagnostic:'miktex-internal-error' };
  if (/did not record the prepared private format/i.test(message)) return { diagnostic:'prepared-format-not-recorded' };
  if (/did not find the prepared private .{0,16}format before the manuscript pass/i.test(message)) return { diagnostic:'prepared-format-not-resolved' };
  if (/MiKTeX could not prepare (?:pdflatex|xelatex|lualatex)\b|did not create the expected private (?:pdflatex|xelatex|lualatex) format|miktex-makefmt did not succeed/i.test(message))
    return { diagnostic:'private-format-preparation-failed' };
  if (/could not build the private Latin Modern font index/i.test(message)) return { diagnostic:'private-lua-font-index-failed' };
  if (/cross-references did not settle|undefined references|undefined citations/i.test(message)) return { diagnostic:'unresolved-cross-references' };
  if (/unsupported external input|outside the recorded build|toolchain input|registered MiKTeX roots|no supported local installation root|cannot verify the local MiKTeX configuration utility/i.test(message)) return { diagnostic:'unverified-toolchain-root-or-input' };
  if (/PDF dependencies are not verified|usable, bounded input record|recorded too many inputs/i.test(message)) return { diagnostic:'dependency-recorder-unverified' };
  return { diagnostic:'other' };
}
