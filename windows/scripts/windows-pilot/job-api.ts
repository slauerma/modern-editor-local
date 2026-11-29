// The Windows pilot uses the same client, resolver and process owner as the application.
export { startCodexProcess, stopCodexProcess } from '../../src/main/windows-codex-job.ts';
export { CodexClient } from '../../src/main/codex-client.ts';
export { managedCodexLocation, managedCodexVersion } from '../../src/main/managed-codex.ts';
