import { z } from 'zod';
import { codexVersion } from './codex-version.ts';
import { codexModelIdSchema } from './codex-models.ts';

export const toolSettingsSchema = z.object({
  codexSource: z.enum(['managed', 'custom']).optional(),
  codexPath: z.string().trim().min(1).max(4096),
  latexmkPath: z.string().trim().min(1).max(4096),
  codexModel: codexModelIdSchema.nullable().optional()
}).strict();
export type ToolSettings = z.infer<typeof toolSettingsSchema>;
export type SetupIdentity = { editorVersion: string; platform: string; osVersion: string };
export type ToolSettingsState = {
  settings: ToolSettings;
  defaults: ToolSettings;
  identity: SetupIdentity;
  runtimePath: string;
  notices: string[];
  verifiedCodexVersions: string[];
  managedCodex: { version: string; path: string };
};
export type SetupTool = 'codex' | 'latexmk' | 'pdflatex' | 'lualatex' | 'xelatex' | 'kpsewhich' | 'synctex' | 'bibtex' | 'initexmf' | 'findtexmf';
export type ToolCheck = { tool: SetupTool; path: string; ok: boolean; required: boolean; version: string | null; message: string };
export type SetupCheck = { checks: ToolCheck[]; ready: boolean };
export type CopiedSetupDetails = { details: string; check: SetupCheck };

const toolLabels: Record<SetupTool, string> = { codex: 'Codex CLI', latexmk: 'latexmk', pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', xelatex: 'XeLaTeX', kpsewhich: 'kpsewhich', synctex: 'SyncTeX', bibtex: 'BibTeX', initexmf: 'MiKTeX configuration', findtexmf: 'MiKTeX file lookup' };
const platforms: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const plainVersion = (value: string) => /^\d+(?:[.-]\d+){0,8}$/.test(value) ? value : 'unavailable';
export function setupOperatingSystem(identity: SetupIdentity): string {
  return `${platforms[identity.platform] ?? 'Other operating system'} ${plainVersion(identity.osVersion)}`;
}

// Copy only recognised version tokens, never free-form executable output, paths,
// diagnostics, account information, or data from the open paper.
function copyableToolVersion(check: ToolCheck): string | null {
  const output = check.version ?? '';
  if (check.tool === 'codex') return codexVersion(output, 'cli') ?? null;
  const match = /\bversion\s+(\d+(?:[.-]\d+)*[a-z]?)(?=\s|$|[(),])/i.exec(output)
      ?? /\b(?:pdfTeX|XeTeX|LuaHBTeX|LuaTeX)\s*,?\s*(\d+(?:[.-]\d+)*[a-z]?)(?=\s|$|[(),])/i.exec(output);
  if (!match) return null;
  const texLive = /\bTeX Live (20\d\d)\b/.exec(output)?.[1];
  return match[1] + (texLive ? ` (TeX Live ${texLive})` : '');
}

export function formatSetupDetails(identity: SetupIdentity, result: SetupCheck): string {
  const rows = [
    'Modern Codex Editor setup',
    `Editor version: ${plainVersion(identity.editorVersion)}`,
    `OS: ${setupOperatingSystem(identity)}`
  ];
  for (const tool of Object.keys(toolLabels) as SetupTool[]) {
    const check = result.checks.find(candidate => candidate.tool === tool), version = check ? copyableToolVersion(check) : null;
    if (!check && ['bibtex', 'initexmf', 'findtexmf'].includes(tool)) continue;
    if (!check && ['latexmk', 'kpsewhich'].includes(tool) && result.checks.some(candidate => candidate.tool === 'findtexmf')) continue;
    const status = check?.ok ? 'version check passed' : check?.required === false ? 'optional tool unavailable' : 'needs attention';
    rows.push(`${toolLabels[tool]}: ${version ?? 'version unavailable'}; ${status}`);
  }
  return rows.join('\n');
}
