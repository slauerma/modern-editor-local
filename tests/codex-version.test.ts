import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexVersion } from '../src/shared/codex-version.ts';
import { verifyCodexVersion } from '../src/main/codex-policy.ts';

test('version recognition preserves the exact tested stable or prerelease version', () => {
  for (const version of ['0.153.4', '0.154.0-alpha.6.2', '0.155.0-alpha.2.6', '0.155.0-alpha.9.2', '0.160.1', '0.163.0', '0.170.0']) {
    assert.equal(codexVersion(`Warning before version\ncodex-cli ${version}\n`, 'cli'), version);
    assert.equal(verifyCodexVersion(`modern_codex_editor/${version} (test host)`), version);
  }
});
test('nearby releases, altered prereleases and malformed version strings cannot bypass the policy', () => {
  for (const version of ['0.154.0', '0.154.0-alpha.6.1', '0.154.0-alpha.6.3', '0.155.0-alpha.2.5', '0.155.0-alpha.2.7', '0.155.0-alpha.2.6.extra', '0.155.0-alpha.2.6/extra', '0.153.4-alpha.1', '0.154.0-alpha.6.2.extra', '0.154.0-alpha.6.2/extra', '0.153.4+unverified']) {
    assert.throws(() => verifyCodexVersion(`modern_codex_editor/${version}`), /No paper text was sent/);
  }
  for (const value of [null, {}, 'other_client/0.153.4', 'modern_codex_editor/0.154.0-alpha..6.2']) assert.throws(() => verifyCodexVersion(value), /No paper text was sent/);
  assert.throws(() => verifyCodexVersion('modern_codex_editor/0.155.0'), /Detected Codex CLI 0\.155\.0.*Setup/);
  for (const version of ['0.155.0-alpha.9.1', '0.155.0-alpha.9.3', '0.155.0-alpha.9.2.extra', '0.156.1', '0.160.0', '0.160.2', '0.160.1-alpha.1', '0.163.1', '0.163.0-alpha.1', '0.170.1', '0.170.0-alpha.1']) assert.throws(() => verifyCodexVersion(`modern_codex_editor/${version}`), /No paper text was sent/);
});
