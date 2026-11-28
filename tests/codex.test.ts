import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexModel } from '../src/shared/codex-models.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CodexClient, InvalidCodexResponse } from '../src/main/codex-client.ts';
import { replyOutputSchema } from '../src/main/codex-service.ts';
import { referenceTools } from '../src/main/reference-service.ts';
import { managedCodexVersion } from '../src/main/managed-codex.ts';

async function fixture() {
  const directory = path.resolve('.test-runs', 'codex-' + randomUUID());
  const binary = path.resolve('tests/fixtures/fake-codex.mjs');
  await fs.chmod(binary, 0o755);
  return { directory, client: new CodexClient(directory, binary) };
}

test('managed CLI version mismatch stops before reading configuration or sending a paper', async () => {
  const { client, directory } = await fixture();
  client.setBinary(client.binary, managedCodexVersion);
  await assert.rejects(client.run('Synthetic private paper', replyOutputSchema, () => {}), /editor-managed CLI must be version/);
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.deepEqual(requests.map((request: any) => request.method), ['initialize']);
  await assertExited(directory);
});

test('the model catalog exposes Sol, Astra and older choices without creating a thread or sending a prompt', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  for (const flag of ['gpt6-models', 'model-pagination', 'new-version']) await fs.writeFile(path.join(directory, flag), '');
  const models = await client.listModels();
  assert.deepEqual(models.map(m => m.id), ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna', 'fixture-model']);
  assert.deepEqual(models.slice(0, 2).map(m => m.name), ['GPT-6.2 Sol', 'GPT-6.2 Astra']);
  assert(models.every(m => m.images && m.fast && m.efforts.includes('max')));
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.equal(requests.filter((r: any) => r.method === 'model/list').length, 2);
  assert(!requests.some((r: any) => r.method === 'thread/start' || r.method === 'turn/start'));
  await assertExited(directory);
});

test('new runtime disables automatic model routing and keeps explicit choices', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'new-version'), '');
  for (const flag of ['enabled-daybreak', 'missing-daybreak']) {
    await fs.writeFile(path.join(directory, flag), '');
    await assert.rejects(client.run('normal', replyOutputSchema, () => {}), /model routing/);
    const calls = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!calls.some((r: any) => r.method === 'turn/start'));
    await fs.unlink(path.join(directory, flag)); await assertExited(directory);
  }
});

test('0.170 only accepts an explicit final answer from the acknowledged turn', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  for (const flag of ['new-version', 'delay-turn-response']) await fs.writeFile(path.join(directory, flag), '');
  await assert.rejects(client.run('announcement-only', replyOutputSchema, () => {}),
    (error: unknown) => error instanceof InvalidCodexResponse && error.responseText === '');
  assert.deepEqual(await client.run('announcement-then-final', replyOutputSchema, () => {}), { reply: 'finished' });
  await fs.writeFile(path.join(directory, 'enabled-input'), '');
  await assert.rejects(client.run('normal', replyOutputSchema, () => {}), /interaction restrictions/);
  await assertExited(directory);
});

test('model metadata retains replacement notices but not arbitrary migration text or links', () => {
  const model = parseCodexModel({ id: 'older-model', model: 'older-model', displayName: 'Older', hidden: true, isDefault: false,
    supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], upgrade: 'legacy-choice',
    upgradeInfo: { model: 'next-model', retirementAt: 2000000000, migrationMarkdown: 'UNTRUSTED', modelLink: 'javascript:alert(1)' } });
  assert.equal(model.hidden, true); assert.equal(model.upgrade, 'next-model'); assert.equal(model.retirementAt, 2000000000);
  assert(!JSON.stringify(model).includes('UNTRUSTED')); assert(!JSON.stringify(model).includes('javascript:'));
});

test('time to first saved batch is recorded separately from response text and total time', async () => {
  const { client, directory } = await fixture();
  const usage: any[] = []; client.usageRecord = r => usage.push(r);
  await client.run('publish-tools', replyOutputSchema, () => {}, 'medium', false, {
    tools: [{ type: 'function', name: 'publish_comments', description: 'Synthetic publishing.', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false } }],
    call: async () => ({ published: 5, total: 5 }), cancel: async () => {}
  });
  assert.equal(usage.length, 1); assert(usage[0].firstBatchMs > 0);
  assert(usage[0].firstAnswerMs > usage[0].firstBatchMs);
  assert(usage[0].elapsedMs >= usage[0].firstAnswerMs);
  await assertExited(directory);
});

for (const selected of ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna']) test(`explicit ${selected} is used for review and Side Chat and remains independent of the Codex default`, async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  for (const flag of ['gpt6-models', 'new-version']) await fs.writeFile(path.join(directory, flag), '');
  client.setModel(selected);
  for (const purpose of [undefined, 'help'] as const) {
    await client.run('normal', replyOutputSchema, () => {}, 'xhigh', true, undefined, { purpose });
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert.equal(requests.find((r: any) => r.method === 'thread/start').params.model, selected);
    assert.equal(requests.find((r: any) => r.method === 'thread/start').params.config.features.goals, false);
    assert.equal(requests.find((r: any) => r.method === 'turn/start').params.effort, 'xhigh');
    assert.equal(requests.find((r: any) => r.method === 'turn/start').params.serviceTierForTurn, 'fast');
    assert.deepEqual(requests.find((r: any) => r.method === 'turn/start').params.environments, []);
    await assertExited(directory);
  }
  client.setModel(null);
  await client.run('normal', replyOutputSchema, () => {});
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.equal(requests.find((r: any) => r.method === 'thread/start').params.model, undefined);
  await assertExited(directory);
});

test('unavailable, substituted, and unsupported model options fail before a model turn', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  client.setModel('gpt-6-sol');
  for (const flag of ['missing-model', 'wrong-model', 'only-medium', 'no-fast', 'text-only']) {
    if (flag !== 'missing-model') await fs.writeFile(path.join(directory, 'gpt6-models'), '');
    await fs.writeFile(path.join(directory, flag), '');
    await assert.rejects(client.run('normal', replyOutputSchema, () => {}, 'high', true, undefined, { images: ['data:image/png;base64,iVBORw0KGgo='] }));
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'turn/start'));
    await assertExited(directory); await fs.unlink(path.join(directory, flag));
  }
});

test('malformed or unbounded model catalogs are rejected and their processes stop', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  for (const flag of ['malformed-models', 'duplicate-models', 'model-repeated-cursor']) {
    await fs.writeFile(path.join(directory, flag), '');
    await assert.rejects(client.listModels());
    await assertExited(directory); await fs.unlink(path.join(directory, flag));
  }
});

test('cancelling model discovery prevents settings changes during the request and stops the server', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'pause-model-list'), '');
  const paused = notification(client, 'fixture/paused');
  const rejected = assert.rejects(client.listModels(), /cancelled/);
  await within(paused);
  assert.throws(() => client.setModel('gpt-6-sol'), /Finish or stop/);
  await within(client.cancel()); await rejected; await assertExited(directory);
  assert.equal(client.isBusy, false);
});

test('the new CLI cannot start a review with goal tools enabled or unverifiable', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'new-version'), '');
  for (const flag of ['enabled-goals', 'missing-goals']) {
    await fs.writeFile(path.join(directory, flag), '');
    await assert.rejects(client.run('normal', replyOutputSchema, () => {}), /Goal tools.*No paper text/);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'turn/start'));
    await assertExited(directory); await fs.unlink(path.join(directory, flag));
  }
});

test('the tested prerelease completes a reply with all normal preflight checks', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'prerelease-version'), '');
  await client.run('normal', replyOutputSchema, () => {});
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  for (const method of ['config/read', 'skills/list', 'mcpServerStatus/list', 'turn/start']) assert(requests.some((r: any) => r.method === method));
  await assertExited(directory);
});

test('help chat sends screenshots as typed image inputs and preserves the restrictive runtime policy', async () => {
  const { client, directory } = await fixture();
  const screenshot = 'data:image/png;base64,iVBORw0KGgo=';
  await client.run('normal', replyOutputSchema, () => {}, 'medium', false, undefined, { purpose: 'help', images: [screenshot] });
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const turn = requests.find((r: any) => r.method === 'turn/start').params;
  assert.deepEqual(turn.input, [{ type: 'text', text: 'normal' }, { type: 'image', url: screenshot }]);
  const thread = requests.find((r: any) => r.method === 'thread/start').params;
  assert.match(thread.baseInstructions, /Modern Codex Editor/); assert.equal(thread.approvalPolicy, 'never');
  assert.deepEqual(thread.dynamicTools, []); assert.deepEqual(thread.environments, []);
  assert(Object.values(thread.config.mcp_servers).every((server: any) => !server.enabled));
  await assertExited(directory);
  await fs.writeFile(path.join(directory, 'text-only'), '');
  await assert.rejects(client.run('normal', replyOutputSchema, () => {}, 'medium', false, undefined, { images: [screenshot] }), /does not accept images/);
  const rejected = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert(!rejected.some((r: any) => r.method === 'turn/start')); await assertExited(directory);
  await assert.rejects(client.run('normal', replyOutputSchema, () => {}, 'medium', false, undefined, { images: ['file:///private/screen.png'] }));
});

test('only attached reference dynamic tools run; wrong threads/turns/namespaces, repeated calls and approvals are refused', async () => {
  const { directory, client } = await fixture(), calls: string[] = []; let cancelled = false;
  const result = await client.run('reference-tools', replyOutputSchema, () => {}, 'medium', false, { tools: referenceTools, call: async name => { calls.push(name); return { text: 'Synthetic reference.' }; }, cancel: async () => { cancelled = true; } });
  assert.deepEqual(calls, ['references_list', 'references_read']); assert(cancelled);
  assert.equal((result as any).reply, 'Reference checked');
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const thread = requests.find((r: any) => r.method === 'thread/start').params;
  assert.deepEqual(thread.dynamicTools, referenceTools);
  assert.equal(thread.config.features.code_mode_host, true);
  assert.deepEqual(thread.config.agents, { enabled: false });
  assert.deepEqual(thread.config.skills.config, ['host-skill', 'already-disabled-skill'].map(name => ({ path: path.join(directory, name, 'SKILL.md'), enabled: false })));
  assert.deepEqual(requests.find((r: any) => r.method === 'skills/list').params, { cwds: [directory], forceReload: true });
  assert(requests.findIndex((r: any) => r.method === 'skills/list') < requests.findIndex((r: any) => r.method === 'thread/start'));
  assert(!requests.some((r: any) => r.method === 'skills/config/write'));
  const args = JSON.parse(await fs.readFile(path.join(directory, 'arguments.json'), 'utf8'));
  assert.equal(args[args.indexOf('code_mode_host') - 1], '--enable');
  assert(args.includes('agents.enabled=false'));
  for (const id of ['wrong-thread', 'wrong-turn', 'wrong-tool', 'wrong-namespace', 'ref-repeat']) assert.equal(requests.find((r: any) => r.id === id && !r.method).result.success, false);
  assert(requests.find((r: any) => r.id === 'approval' && !r.method).error);
  assert.equal(requests.find((r: any) => r.id === 'ref-read' && !r.method).result.contentItems[0].type, 'inputText');
  await assertExited(directory);
});

test('cancelling a dynamic read stops the child and cannot send a late excerpt into a new request', async () => {
  const { directory, client } = await fixture(); let release!: () => void, started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const rejected = assert.rejects(client.run('reference-wait', replyOutputSchema, () => {}, 'medium', false, { tools: referenceTools, call: async () => { started(); await held; return { text: 'Late reference.' }; }, cancel: async () => { release(); } }), /cancelled/);
  await within(waiting); await within(client.cancel()); await rejected; await assertExited(directory);
  const old = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert(!old.some((r: any) => r.id === 'ref-wait' && !r.method));
  await client.run('normal', replyOutputSchema, () => {}); await assertExited(directory);
  const nextArgs = JSON.parse(await fs.readFile(path.join(directory, 'arguments.json'), 'utf8'));
  assert.equal(nextArgs[nextArgs.indexOf('code_mode_host') - 1], '--disable');
  const nextRequests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const nextThread = nextRequests.find((r: any) => r.method === 'thread/start').params;
  assert.equal(nextThread.config.features.code_mode_host, false);
  assert.deepEqual(nextThread.config.agents, { enabled: false });
  assert.deepEqual(nextThread.dynamicTools, []);
});
async function assertExited(directory: string) {
  const pid = Number(await fs.readFile(path.join(directory, 'server.pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}
async function within<T>(operation: Promise<T>, milliseconds = 5000): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Test timed out waiting for Codex cleanup.')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
function notification(client: CodexClient, method: string, requestMethod?: string) {
  return new Promise<void>(resolve => {
    const received = (event: any) => {
      if (event.method !== method || requestMethod && event.params?.method !== requestMethod) return;
      client.off('notification', received); resolve();
    };
    client.on('notification', received);
  });
}
test('Codex JSONL handles fragmented messages and stops its child after a structured response', async () => {
  const { directory, client } = await fixture(), progress: string[] = [];
  const result = await client.run('normal', replyOutputSchema, message => progress.push(message));
  assert.deepEqual(result, { reply: 'Precise θ advice', replacement: null, packages: [] });
  assert(progress.some(message => message.includes('Connecting')));
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const thread = requests.find((r: any) => r.method === 'thread/start').params;
  assert.equal(thread.ephemeral, true); assert.equal(thread.sandbox, 'read-only'); assert.equal(thread.approvalPolicy, 'never');
  const turn = requests.find((r: any) => r.method === 'turn/start').params;
  assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false });
  assert.deepEqual(turn.outputSchema, replyOutputSchema);
  const args = JSON.parse(await fs.readFile(path.join(directory, 'arguments.json'), 'utf8'));
  assert(!args.includes('mcp_servers={}')); assert(args.includes('shell_tool')); assert(args.includes('plugins'));
  assert.equal(args[args.indexOf('code_mode_host') - 1], '--disable'); assert(args.includes('agents.enabled=false'));
  assert.equal(thread.config.features.code_mode_host, false); assert.equal(thread.config.features.skip_host_skill_discovery, true);
  assert.deepEqual(thread.config.agents, { enabled: false });
  assert.deepEqual(thread.config.skills.config, ['host-skill', 'already-disabled-skill'].map(name => ({ path: path.join(directory, name, 'SKILL.md'), enabled: false })));
  assert.deepEqual(thread.config.mcp_servers, { 'probe.with.dots': { enabled: false }, 'probe-two': { enabled: false } });
  assert.deepEqual(thread.environments, []); assert.deepEqual(thread.selectedCapabilityRoots, []); assert.deepEqual(thread.dynamicTools, []);
  assert(requests.findIndex((r: any) => r.method === 'config/read') < requests.findIndex((r: any) => r.method === 'thread/start'));
  assert(requests.findIndex((r: any) => r.method === 'mcpServerStatus/list') < requests.findIndex((r: any) => r.method === 'turn/start'));
  await assertExited(directory);
});

test('real-runtime isolation check uses the same preflight without sending a model prompt', async () => {
  const { directory, client } = await fixture();
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'paginate'), '');
  assert.deepEqual(await client.checkIsolation(), { version: '0.153.4', disabledServers: 2 });
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.equal(requests.filter((r: any) => r.method === 'mcpServerStatus/list').length, 2);
  assert(!requests.some((r: any) => r.method === 'turn/start' || r.method === 'model/list'));
  await assertExited(directory);
});

test('launcher branding is normalized only for the child and does not bypass the version gate', async () => {
  const previous = process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = 'Codex Desktop';
  try {
    const { directory, client } = await fixture();
    assert.deepEqual(await client.checkIsolation(), { version: '0.153.4', disabledServers: 2 });
    assert.equal(process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, 'Codex Desktop');
    await fs.writeFile(path.join(directory, 'unknown-version'), '');
    await assert.rejects(client.checkIsolation(), /supports tested Codex CLI/);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'thread/start' || r.method === 'turn/start'));
    await assertExited(directory);
  } finally {
    if (previous === undefined) delete process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
    else process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = previous;
  }
});

test('unknown runtime and unverifiable configuration stop before a thread or manuscript is sent', async () => {
  for (const failure of ['unknown-version', 'config-unavailable', 'unsafe-feature']) {
    const { directory, client } = await fixture();
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, failure), '');
    await assert.rejects(client.run('SYNTHETIC_PRIVATE_SENTINEL', replyOutputSchema, () => {}));
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'thread/start' || r.method === 'turn/start'));
    assert(!JSON.stringify(requests).includes('SYNTHETIC_PRIVATE_SENTINEL'));
    await assertExited(directory);
  }
});

test('reference-host, skill-discovery and agent policy mismatches stop both review modes before paper text', async () => {
  for (const withReferences of [false, true]) {
    for (const failure of ['unsafe-code-host', 'unsafe-skill-discovery', 'agents-enabled', 'agents-unavailable']) {
      const { directory, client } = await fixture();
      await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, failure), '');
      let calls = 0;
      const reader = withReferences ? { tools: referenceTools, call: async () => { calls++; return {}; }, cancel: async () => {} } : undefined;
      await assert.rejects(client.run('SYNTHETIC_PRIVATE_SENTINEL', replyOutputSchema, () => {}, 'medium', false, reader), /restrictions could not be verified/);
      const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
      assert(!requests.some((r: any) => r.method === 'thread/start' || r.method === 'turn/start'));
      assert(!JSON.stringify(requests).includes('SYNTHETIC_PRIVATE_SENTINEL'));
      assert.equal(calls, 0);
      await assertExited(directory);
    }
  }
});

test('unverifiable skill inventories stop both review modes before a thread or paper text', async () => {
  for (const withReferences of [false, true]) {
    for (const failure of ['skills-unavailable', 'skills-error', 'skills-incomplete', 'skills-wrong-cwd', 'skills-malformed', 'skills-duplicate', 'skills-oversized']) {
      const { directory, client } = await fixture();
      await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, failure), '');
      let calls = 0;
      const reader = withReferences ? { tools: referenceTools, call: async () => { calls++; return {}; }, cancel: async () => {} } : undefined;
      await assert.rejects(client.run('SYNTHETIC_PRIVATE_SENTINEL', replyOutputSchema, () => {}, 'medium', false, reader));
      const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
      assert(requests.some((r: any) => r.method === 'skills/list'));
      assert(!requests.some((r: any) => r.method === 'thread/start' || r.method === 'turn/start' || r.method === 'skills/config/write'));
      assert(!JSON.stringify(requests).includes('SYNTHETIC_PRIVATE_SENTINEL'));
      assert.equal(calls, 0); await assertExited(directory);
    }
  }
});

test('active, unexpected, incomplete or unverifiable MCP inventories stop before generation', async () => {
  for (const failure of ['wrong-policy', 'enabled-mcp', 'available-tool', 'available-resource', 'unexpected-mcp', 'missing-mcp', 'malformed-inventory', 'repeated-cursor']) {
    const { directory, client } = await fixture();
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, failure), '');
    await assert.rejects(client.run('SYNTHETIC_PRIVATE_SENTINEL', replyOutputSchema, () => {}), /restrictions could not be verified/);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'turn/start'));
    assert(!JSON.stringify(requests).includes('SYNTHETIC_PRIVATE_SENTINEL'));
    await assertExited(directory);
  }
});
test('Codex accepts the final completed item when the terminal turn omits its items', async () => {
  const { directory, client } = await fixture();
  assert.equal((await client.run('fallback', replyOutputSchema, () => {}) as any).reply, 'Precise θ advice');
  await assertExited(directory);
});
test('invalid model JSON and failed turns leave no background server', async () => {
  const { directory, client } = await fixture();
  const records: any[] = []; client.debugRecord = r => records.push(r);
  await assert.rejects(client.run('invalid', replyOutputSchema, () => {}), (error: unknown) => error instanceof InvalidCodexResponse && error.responseText === 'not-json');
  assert.equal(records.find(r => r.kind === 'reply').data.raw, 'not-json');
  assert.equal(records.find(r => r.kind === 'reply').data.id, records.find(r => r.kind === 'prompt').data.id);
  await assertExited(directory);
  await assert.rejects(client.run('failure', replyOutputSchema, () => {}), /Fixture model failure/);
  await assertExited(directory);
});
test('cancellation interrupts a live turn, stops its process, and permits a fresh review', async () => {
  const { directory, client } = await fixture();
  const started = new Promise<void>(resolve => client.on('notification', event => { if (event.method === 'turn/started') resolve(); }));
  const run = client.run('wait', replyOutputSchema, () => {});
  const rejected = assert.rejects(run, /cancelled/);
  await started;
  await assert.rejects(client.run('normal', replyOutputSchema, () => {}), /already reviewing/);
  await client.cancel(); await rejected; await assertExited(directory);
  assert.equal((await client.run('normal', replyOutputSchema, () => {}) as any).reply, 'Precise θ advice');
  await assertExited(directory);
});
test('an acknowledged interrupt without completion still cancels, reaps its child, and permits a fresh review', { timeout: 15000 }, async t => {
  const { directory, client } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  const flags = ['ack-only-interrupt', 'ignore-eof', 'delay-turn-response'];
  for (const flag of flags) await fs.writeFile(path.join(directory, flag), '');
  const started = notification(client, 'turn/started');
  const rejected = assert.rejects(client.run('wait', replyOutputSchema, () => {}), /cancelled/);
  t.after(async () => { await client.stop(); await rejected; await assertExited(directory); });
  await within(started);
  await within(Promise.all([client.cancel(), rejected]));
  await assertExited(directory);
  await fs.access(path.join(directory, 'turn-response-sent'));
  for (const flag of flags) await fs.unlink(path.join(directory, flag));
  assert.equal((await within(client.run('normal', replyOutputSchema, () => {})) as any).reply, 'Precise θ advice');
  await assertExited(directory);
});
test('concurrent stop and cancellation callers all wait for the owned server to exit', { timeout: 15000 }, async t => {
  const { directory, client } = await fixture();
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'ignore-eof'), '');
  const started = notification(client, 'turn/started');
  const rejected = assert.rejects(client.run('wait', replyOutputSchema, () => {}), /cancelled/);
  t.after(async () => { await client.stop(); await rejected; await assertExited(directory); });
  await within(started);
  const cancelling = client.cancel(), stopping = client.stop();
  await within(client.stop());
  await assertExited(directory);
  await within(Promise.all([cancelling, stopping, client.cancel(), rejected]));
  await fs.unlink(path.join(directory, 'ignore-eof'));
  assert.equal((await within(client.run('normal', replyOutputSchema, () => {})) as any).reply, 'Precise θ advice');
  await assertExited(directory);
});
test('cancellation during setup or before the turn-start response leaves a fresh client available', { timeout: 15000 }, async t => {
  for (const method of ['initialize', 'config/read', 'skills/list', 'thread/start', 'mcpServerStatus/list', 'model/list', 'turn/start']) {
    const { directory, client } = await fixture(), flag = 'pause-' + method.replaceAll('/', '-');
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, flag), '');
    const paused = notification(client, 'fixture/paused', method);
    const rejected = assert.rejects(client.run('wait', replyOutputSchema, () => {}), /cancelled/);
    t.after(async () => { await client.stop(); await rejected; await assertExited(directory); });
    await within(paused);
    await within(Promise.all([client.cancel(), rejected]));
    await assertExited(directory);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert.equal(requests.filter((request: any) => request.method === 'turn/start').length, method === 'turn/start' ? 1 : 0);
    await fs.unlink(path.join(directory, flag));
    assert.equal((await within(client.run('normal', replyOutputSchema, () => {})) as any).reply, 'Precise θ advice');
    await assertExited(directory);
  }
});
test('cancelling before connection finishes prevents a late child from starting', { timeout: 10000 }, async t => {
  const { directory, client } = await fixture();
  const rejected = assert.rejects(client.run('normal', replyOutputSchema, () => {}), /cancelled/);
  t.after(async () => { await client.stop(); await rejected; });
  await within(Promise.all([client.cancel(), rejected]));
  await assert.rejects(fs.access(path.join(directory, 'server.pid')), { code: 'ENOENT' });
  assert.equal((await within(client.run('normal', replyOutputSchema, () => {})) as any).reply, 'Precise θ advice');
  await assertExited(directory);
});
test('the chosen effort reaches the turn; unsupported effort stops before generation and leaves no server', async () => {
  const { directory, client } = await fixture();
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const) {
    await client.run('normal', replyOutputSchema, () => {}, effort);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert.equal(requests.find((r: any) => r.method === 'turn/start').params.effort, effort);
    assert(requests.find((r: any) => r.method === 'model/list'));
    await assertExited(directory);
  }
  await fs.writeFile(path.join(directory, 'only-medium'), '');
  await assert.rejects(client.run('normal', replyOutputSchema, () => {}, 'high'), /does not support high effort/);
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert(!requests.some((r: any) => r.method === 'turn/start')); await assertExited(directory);
});

test('Fast tier and Max effort remain independent, and Fast refusal stops before generation', async () => {
  const { directory, client } = await fixture(), progress: string[] = [];
  for (const fast of [true, false]) {
    await client.run('normal', replyOutputSchema, s => progress.push(s), 'max', fast);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert.equal(requests.find((r: any) => r.method === 'thread/start').params.serviceTier, fast ? 'fast' : 'default');
    const turn = requests.find((r: any) => r.method === 'turn/start').params;
    assert.equal(turn.effort, 'max'); assert.equal(turn.serviceTierForTurn, fast ? 'fast' : 'default');
    await assertExited(directory);
  }
  assert(progress.some(s => s.includes('Max · Fast')));
  for (const refusal of ['no-fast', 'reject-fast']) {
    await fs.writeFile(path.join(directory, refusal), '');
    await assert.rejects(client.run('normal', replyOutputSchema, () => {}, 'max', true), /Fast mode was not enabled/);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert(!requests.some((r: any) => r.method === 'turn/start')); await assertExited(directory);
    await fs.unlink(path.join(directory, refusal));
  }
});

test('Changes PDF overrides the model with Sol per request and transmits visual input as images', async () => {
  const { client, directory } = await fixture(); await fs.mkdir(directory, { recursive: true });
  for (const flag of ['gpt6-models', 'new-version']) await fs.writeFile(path.join(directory, flag), '');
  client.setModel('gpt-6-luna');
  const records: any[] = []; client.debugRecord = record => records.push(record);
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  await client.run('normal', replyOutputSchema, () => {}, 'medium', false, undefined, { purpose: 'changes', model: 'gpt-6.1-sol', images: [image] });
  let requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const thread = requests.find((r: any) => r.method === 'thread/start').params;
  assert.equal(thread.model, 'gpt-6.1-sol'); assert.match(thread.baseInstructions, /arrange exact LaTeX/); assert(!thread.developerInstructions.includes('Most comments'));
  assert.deepEqual(requests.find((r: any) => r.method === 'turn/start').params.input[1], { type: 'image', url: image });
  assert.deepEqual(records.map(r => r.kind), ['prompt', 'screenshot', 'reply', 'event']);
  // Debug hooks cannot make a successful request fail or supply any context.
  client.debugRecord = () => { throw new Error('disk full'); };
  await client.run('normal', replyOutputSchema, () => {});
  requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.equal(requests.find((r: any) => r.method === 'thread/start').params.model, 'gpt-6-luna');
  await assertExited(directory);
});

test('discussion instructions do not force edits and timing events distinguish success, error and cancellation', async () => {
  const { directory, client } = await fixture(); await fs.mkdir(directory, { recursive: true });
  for (const flag of ['gpt6-models', 'new-version']) await fs.writeFile(path.join(directory, flag), '');
  const records: any[] = []; client.debugRecord = r => records.push(r);
  await client.run('normal', replyOutputSchema, () => {}, 'low', false, undefined, { purpose: 'discussion', model: 'gpt-6.1-sol' });
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  const start = requests.find((r: any) => r.method === 'thread/start').params;
  assert.match(start.baseInstructions, /one existing editorial comment/); assert.match(start.developerInstructions, /ENTIRE supplied original/); assert(!start.developerInstructions.includes('Most comments'));
  const event = records.find(r => r.kind === 'event').data;
  assert.equal(event.outcome, 'complete'); assert.equal(event.purpose, 'discussion'); assert.equal(event.model, 'gpt-6.1-sol');
  assert.equal(event.id, records.find(r => r.kind === 'prompt').data.id);
  for (const key of ['elapsedMs', 'connectMs', 'setupMs', 'modelMs']) assert(event[key] >= 0 && event[key] <= event.elapsedMs, key);
  await assertExited(directory); records.length = 0;
  await assert.rejects(client.run('failure', replyOutputSchema, () => {}), /Fixture model failure/);
  assert.equal(records.find(r => r.kind === 'event').data.outcome, 'error'); await assertExited(directory); records.length = 0;
  const started = new Promise<void>(resolve => client.once('notification', function listen(event) { if (event.method === 'turn/started') resolve(); else client.once('notification', listen); }));
  const run = client.run('wait', replyOutputSchema, () => {}), rejected = assert.rejects(run, /cancelled/);
  await started; await client.cancel(); await rejected; assert.equal(records.find(r => r.kind === 'event').data.outcome, 'cancelled'); await assertExited(directory);
});


test('usage records exact cumulative token totals and timings, independently of debugging', async () => {
  const { client, directory } = await fixture();
  try {
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'usage-events'), '');
    const records: import('../src/shared/usage.ts').UsageRecord[] = [];
    client.usageScope = () => 'a'.repeat(64); client.usageRecord = r => records.push(r);
    await client.run('normal', replyOutputSchema, () => {}, 'high', true);
    assert.equal(records.length, 1); const r = records[0];
    assert.equal(r.tokens?.totalTokens, 120); assert.equal(r.scope, 'a'.repeat(64));
    assert.equal(r.model, 'fixture-model'); assert.equal(r.effort, 'high'); assert.equal(r.fastMode, true);
    assert(r.elapsedMs >= r.firstAnswerMs! && r.firstAnswerMs! > 0);
    assert.equal(r.outcome, 'complete'); await assertExited(directory);
    await fs.unlink(path.join(directory, 'usage-events'));
    await assert.rejects(client.run('failure', replyOutputSchema, () => {}), /Fixture model failure/);
    assert.equal(records[1].outcome, 'error'); assert.equal(records[1].tokens, null); await assertExited(directory);
    const started = notification(client, 'turn/started');
    const waiting = assert.rejects(client.run('wait', replyOutputSchema, () => {}), /cancelled/);
    await within(started); await client.cancel(); await waiting;
    assert.equal(records[2].outcome, 'cancelled'); await assertExited(directory);
    client.usageRecord = () => { throw new Error('metadata failure'); };
    await client.run('normal', replyOutputSchema, () => {}); await assertExited(directory);
  } finally { await client.cancel(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('account limit refresh reads only limits and initializes no thread or model turn', async () => {
  const { client, directory } = await fixture();
  try {
    const result = await client.accountLimits();
    assert.equal(result.windows[0].usedPercent, 35); assert.equal(result.windows[1].usedPercent, null);
    const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
    assert.deepEqual(requests.map((r: any) => r.method), ['initialize', 'initialized', 'account/rateLimits/read']);
    assert.equal(requests[2].params.excludeResetCreditDetails, true); await assertExited(directory);
  } finally { await client.cancel(); await fs.rm(directory, { recursive: true, force: true }); }
});


test('ME sign-in opens only the official page and creates no thread or model turn', async () => {
  const { client, directory } = await fixture();
  const opened: string[] = [], debug: any[] = []; client.debugRecord = x => debug.push(x);
  await client.signIn(async url => { opened.push(url); });
  assert.deepEqual(opened, ['https://auth.openai.com/authorize?synthetic=1']);
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert.deepEqual(requests.filter((r: any) => r.id).map((r: any) => r.method), ['initialize', 'account/login/start']);
  assert.deepEqual(debug, []);
  const store = JSON.parse(await fs.readFile(path.join(directory, 'store.json'), 'utf8'));
  assert.equal(store.home, client.home); assert.equal(store.sqlite, client.home);
  await assertExited(directory);
});

test('cancelled, failed and unsafe sign-in release their owned child and permit another attempt', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'hold-login'), '');
  let opened!: () => void; const shown = new Promise<void>(resolve => { opened = resolve; });
  const pending = client.signIn(async () => { opened(); });
  const rejection = assert.rejects(pending, /cancelled/);
  await shown; await client.cancel(); await rejection; await assertExited(directory);
  await fs.unlink(path.join(directory, 'hold-login'));
  for (const flag of ['unsafe-login', 'failed-login']) {
    await fs.writeFile(path.join(directory, flag), '');
    await assert.rejects(client.signIn(async () => { assert.notEqual(flag, 'unsafe-login'); }), /unsupported sign-in|did not complete/);
    await fs.unlink(path.join(directory, flag)); await assertExited(directory);
  }
  await client.signIn(async () => {}); assert.equal(client.isBusy, false); await assertExited(directory);
});

test('missing ME sign-in stops before starting a thread or sending document content', async () => {
  const { client, directory } = await fixture();
  await fs.mkdir(directory, { recursive: true }); await fs.writeFile(path.join(directory, 'signed-out'), '');
  await assert.rejects(client.run('Synthetic unpublished draft', replyOutputSchema, () => {}), /Sign in for ME/);
  const requests = JSON.parse(await fs.readFile(path.join(directory, 'requests.json'), 'utf8'));
  assert(!requests.some((r: any) => ['thread/start', 'thread/resume', 'turn/start'].includes(r.method)));
  assert(!JSON.stringify(requests).includes('Synthetic unpublished draft'));
  await assertExited(directory);
});
