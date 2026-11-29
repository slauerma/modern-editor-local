import { channel } from 'node:diagnostics_channel';

// The private Windows acceptance driver subscribes in-process. No account,
// prompt, tool output or draft text is written by this channel.
export const pilotEvents = channel('modern-editor.codex-pilot');
export type PilotMode = 'hosted' | 'loopback';
export function pilotMode(): PilotMode | null {
  const mode = process.env.ME_LIVE_MODE;
  if (!mode) return null;
  if (mode === 'hosted' || mode === 'loopback') return mode;
  throw new Error('Unknown Codex pilot mode.');
}
export function verifyPilotProvider(mode: PilotMode, config: Record<string, any>, url?: string) {
  const providers = config?.model_providers;
  const refuse = () => { throw new Error('The Codex provider or credential store does not match this pilot.'); };
  if (!providers || Array.isArray(providers) || typeof providers !== 'object' || config.cli_auth_credentials_store !== 'file') refuse();
  if (mode === 'hosted') {
    if (Object.keys(providers).length || ![null, 'openai'].includes(config.model_provider) ||
        !['https://chatgpt.com/backend-api/', 'https://chatgpt.com/backend-api'].includes(config.chatgpt_base_url) ||
        config.openai_base_url != null) refuse();
    return 'openai';
  }
  const id = 'modern_editor_loopback', entry = providers[id];
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(url) ||
      Number(new URL(url).port) < 1 || Object.keys(providers).length !== 1 || config.model_provider !== id ||
      entry?.base_url !== url || entry.wire_api !== 'responses' || entry.requires_openai_auth !== false ||
      entry.supports_websockets !== false || ['auth','gateway_oauth','aws','credential_file','env_key','experimental_bearer_token','model_catalog_url','http_headers','env_http_headers','query_params'].some(k => entry[k] != null)) refuse();
  return id;
}
export function verifyPilotAccount(mode: PilotMode, info: any) {
  if (mode === 'hosted' ? info?.requiresOpenaiAuth !== true || info.account?.type !== 'chatgpt' :
      info?.requiresOpenaiAuth !== false || info.account !== null) {
    throw new Error(mode === 'hosted' ? 'Use Sign in for ME with a ChatGPT account before running the pilot.' : 'The offline pilot requires a disposable, signed-out profile.');
  }
}
