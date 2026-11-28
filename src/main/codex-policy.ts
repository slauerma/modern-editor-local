import path from 'node:path';
import { codexVersion } from '../shared/codex-version.ts';

// Personal editor: keep this policy small and verify it with the real CLI probe before adding versions.
export const verifiedCodexVersions = ['0.153.4', '0.154.0-alpha.6.2', '0.155.0-alpha.2.6', '0.155.0-alpha.9.2', '0.160.1', '0.163.0', '0.170.0'] as const;
export const disabledCodexFeatures = ['apps', 'plugins', 'remote_plugin', 'enable_mcp_apps', 'shell_tool', 'unified_exec', 'multi_agent', 'multi_agent_v2', 'browser_use', 'computer_use', 'image_generation', 'view_image', 'hooks', 'code_mode', 'skill_mcp_dependency_install', 'skill_search', 'tool_suggest', 'workspace_dependencies'];

export class CodexPolicyError extends Error {
  constructor(detail: string) { super(`Codex review restrictions could not be verified. ${detail} No paper text was sent.`); }
}
function object(value: unknown): value is Record<string, any> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function verifyCodexVersion(userAgent: unknown): string {
  const version = codexVersion(userAgent, 'server');
  if (!version || !verifiedCodexVersions.some(v => v === version)) throw new CodexPolicyError(`${version ? `Detected Codex CLI ${version}. ` : 'The CLI version was not recognized. '}This build supports tested Codex CLI ${verifiedCodexVersions.join(', ')}. Update Modern Editor or select a supported CLI in Setup. Adding another version requires the configuration probe.`);
  return version;
}
export function reviewThreadConfig(result: unknown, fastMode: boolean, withReferences = false, version?: string) {
  if (!object(result) || !object(result.config)) throw new CodexPolicyError('The effective configuration is unavailable.');
  const config = result.config;
  // Goal tools became enabled by default in the newer desktop CLI. Older tested
  // versions can omit this field; the new version must confirm it is disabled.
  const requiresRoutingCheck = version === '0.163.0' || version === '0.170.0';
  if ((version === '0.155.0-alpha.9.2' || version === '0.160.1' || requiresRoutingCheck || config.features?.goals !== undefined) && config.features?.goals !== false) throw new CodexPolicyError('Goal tools could not be disabled.');
  if ((requiresRoutingCheck || config.features?.cli_daybreak !== undefined) && config.features?.cli_daybreak !== false) throw new CodexPolicyError('Automatic model routing could not be disabled.');
  // config/read omits the experimental question switch in 0.170.0. Set it again
  // on each thread and verify the actual per-model inventory in the protocol test.
  const questions = config.tools?.experimental_request_user_input?.enabled;
  if (version === '0.170.0' && (config.features?.sleep_tool !== false || config.features?.send_message_to_user_async !== false || (questions !== undefined && questions !== false))) throw new CodexPolicyError('Review interaction restrictions could not be verified.');
  if (!object(config.features) || disabledCodexFeatures.some(name => config.features[name] !== false) || config.features.code_mode_host !== withReferences || config.features.skip_host_skill_discovery !== true || !object(config.agents) || config.agents.enabled !== false || config.web_search !== 'disabled' || config.project_doc_max_bytes !== 0) throw new CodexPolicyError('A required tool restriction is unavailable.');
  const servers = config.mcp_servers === undefined ? {} : config.mcp_servers;
  if (!object(servers) || Object.keys(servers).length > 1000 || Object.values(servers).some(server => !object(server))) throw new CodexPolicyError('The MCP configuration cannot be checked.');
  // An empty TOML table merges with inherited servers. Disable each effective server instead.
  const mcp_servers = Object.fromEntries(Object.keys(servers).map(name => [name, { enabled: false }]));
  return { mcp_servers, tools: { experimental_request_user_input: { enabled: false } }, agents: { enabled: false }, features: { ...Object.fromEntries(disabledCodexFeatures.map(name => [name, false])), goals: false, cli_daybreak: false, sleep_tool: false, send_message_to_user_async: false, code_mode_host: withReferences, fast_mode: fastMode, skip_host_skill_discovery: true }, web_search: 'disabled', project_doc_max_bytes: 0 };
}
export function reviewSkillConfig(result: unknown, directory: string) {
  if (!object(result) || !Array.isArray(result.data) || result.data.length !== 1) throw new CodexPolicyError('The skill inventory is unavailable.');
  const entry = result.data[0];
  if (!object(entry) || entry.cwd !== directory || !Array.isArray(entry.skills) || entry.skills.length > 1000 || !Array.isArray(entry.errors) || entry.errors.length) throw new CodexPolicyError('The skill inventory is incomplete or cannot be checked.');
  const seen = new Set<string>(); let characters = 0;
  const config = entry.skills.map((skill: unknown) => {
    if (!object(skill) || typeof skill.path !== 'string' || !skill.path || skill.path.length > 10000 || skill.path.includes('\0') || !path.isAbsolute(skill.path) || path.normalize(skill.path) !== skill.path || path.basename(skill.path) !== 'SKILL.md' || typeof skill.enabled !== 'boolean' || seen.has(skill.path)) throw new CodexPolicyError('A discovered skill cannot be disabled reliably.');
    seen.add(skill.path); characters += skill.path.length;
    if (characters > 2_000_000) throw new CodexPolicyError('The skill inventory exceeds the verification limit.');
    return { path: skill.path, enabled: false };
  });
  return { config };
}
export function verifyMcpInventory(result: unknown, expected: Set<string>, seen: Set<string>): string | null {
  if (!object(result) || !Array.isArray(result.data) || !(result.nextCursor === null || typeof result.nextCursor === 'string')) throw new CodexPolicyError('The MCP tool inventory is unavailable.');
  for (const server of result.data) {
    if (!object(server) || typeof server.name !== 'string' || !expected.has(server.name) || seen.has(server.name) || server.runtimeStatus !== 'disabled' || !object(server.tools) || Object.keys(server.tools).length || !Array.isArray(server.resources) || server.resources.length || !Array.isArray(server.resourceTemplates) || server.resourceTemplates.length) throw new CodexPolicyError('An MCP integration is still active or cannot be checked.');
    seen.add(server.name);
  }
  if (result.nextCursor === null && seen.size !== expected.size) throw new CodexPolicyError('The MCP inventory is incomplete.');
  return result.nextCursor;
}
