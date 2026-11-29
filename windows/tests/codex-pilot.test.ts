import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyPilotAccount, verifyPilotProvider } from '../src/main/codex-pilot.ts';

const base = { model_provider: null, model_providers: {}, cli_auth_credentials_store: 'file',
  chatgpt_base_url: 'https://chatgpt.com/backend-api/', openai_base_url: null };
const url = 'http://127.0.0.1:18621/v1';
const provider = { base_url: url, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false };
const local = { ...base, model_provider: 'modern_editor_loopback', model_providers: { modern_editor_loopback: provider } };
test('hosted pilot requires the built-in route and a positively identified ChatGPT account', () => {
  assert.equal(verifyPilotProvider('hosted', base), 'openai');
  verifyPilotAccount('hosted', { requiresOpenaiAuth: true, account: { type: 'chatgpt' } });
  for (const config of [local, { ...base, model_providers: { openai: provider } }, { ...base, openai_base_url: url },
    { ...base, chatgpt_base_url: 'https://example.org' }, { ...base, cli_auth_credentials_store: 'keyring' }])
    assert.throws(() => verifyPilotProvider('hosted', config));
  for (const info of [{ account: null, requiresOpenaiAuth: true }, { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
    { account: { type: 'chatgpt' }, requiresOpenaiAuth: false }]) assert.throws(() => verifyPilotAccount('hosted', info));
});
test('synthetic pilot verifies the actual listener and rejects credentials, alternative headers and hosted routing', () => {
  assert.equal(verifyPilotProvider('loopback', local, url), 'modern_editor_loopback');
  verifyPilotAccount('loopback', { requiresOpenaiAuth: false, account: null });
  assert.throws(() => verifyPilotProvider('loopback', base, url));
  assert.throws(() => verifyPilotProvider('loopback', local, 'http://127.0.0.1:18622/v1'));
  for (const key of ['auth','experimental_bearer_token','env_key','http_headers','env_http_headers','model_catalog_url']) {
    assert.throws(() => verifyPilotProvider('loopback', { ...local, model_providers: { modern_editor_loopback: { ...provider, [key]: 'unexpected' } } }, url));
  }
  assert.throws(() => verifyPilotAccount('loopback', { requiresOpenaiAuth: false, account: { type: 'chatgpt' } }));
});
