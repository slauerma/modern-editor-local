// Hold two requests from real app-server turns at a signed-out localhost provider.
// No user manuscripts, browser, credential store, or hosted service are involved.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { phaseEnvironment } = require('./pilot-env.cjs');
const { writeEventStream } = require('./loopback.cjs');

const cancelledByOwner = 0x4d450002;
function alive(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function holdTurns({ bundle, app, work }) {
  const { CodexClient, managedCodexLocation, managedCodexVersion } = require(bundle);
  const home = path.join(work, 'runtime', 'codex-home'), file = path.join(home, 'config.toml');
  assert.deepEqual(fs.readdirSync(home), [], 'held-turn worker requires an empty private Codex home');
  const markers = [0, 1].map(() => 'held-turn-' + randomUUID());
  const held = new Map(), tasks = [], clients = [];
  let invalid = false, stage = 'begin';
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/responses');
      assert.equal(req.socket.remoteAddress, '127.0.0.1');
      assert.ok(req.headers.authorization === undefined && req.headers['x-api-key'] === undefined);
      let size = 0, chunks = [];
      for await (const chunk of req) { size += chunk.length; assert.ok(size <= 2000000); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')), prompt = JSON.stringify(body.input);
      const ids = markers.map((mark, i) => prompt.includes(mark) ? i : -1).filter(i => i >= 0);
      assert.equal(ids.length, 1); assert.ok(!held.has(ids[0]));
      held.set(ids[0], { res, model: body.model });
    } catch {
      invalid = true;
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/v1';
    process.env.ME_LIVE_LOOPBACK_URL = url;
    fs.writeFileSync(file, [
      'model = "gpt-6.2-sol"', 'model_provider = "modern_editor_loopback"', '[model_providers.modern_editor_loopback]',
      'name = "Modern Editor held turn"', 'base_url = "' + url + '"', 'wire_api = "responses"', 'requires_openai_auth = false',
      'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 60000', ''
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const managed = managedCodexLocation(app);
    const schema = { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false };
    for (const [i, marker] of markers.entries()) {
      stage = 'hold-turn-' + (i + 1);
      const client = new CodexClient(path.join(work, 'paper-' + i), managed.path, managedCodexVersion, app, home);
      clients.push(client);
      const state = { settled: false, error: null, value: null, closed: false, code: null, signal: null };
      state.promise = client.run('Disposable shutdown check ' + marker, schema, () => {}, 'medium', false, undefined, { purpose: 'help' })
        .then(value => { state.value = value; }, error => { state.error = error; })
        .finally(() => { state.settled = true; });
      tasks.push(state);
      const deadline = Date.now() + 30000;
      while (!held.has(i)) {
        if (invalid || state.settled || Date.now() >= deadline) throw new Error('CLI did not reach its held turn');
        await delay(25);
      }
      // Read the already-started child handle only. Launch, interrupt and all
      // application state transitions go through production CodexClient.
      const child = client.child;
      assert.ok(child && alive(child.pid) && child.exitCode === null && child.signalCode === null);
      state.pid = child.pid;
      child.once('close', (code, signal) => { state.closed = true; state.code = code; state.signal = signal; });
    }
    const [a, b] = tasks;
    stage = 'cancel-active-turn';
    assert.ok(a.pid !== b.pid && tasks.every(s => !s.settled && !s.closed && alive(s.pid)));
    assert.ok([...held.values()].every(h => !h.res.destroyed && !h.res.writableEnded));
    const start = performance.now();
    await clients[0].cancel();
    await a.promise;
    while (!held.get(0).res.destroyed && performance.now() - start < 5000) await delay(10);
    const elapsedMs = Math.ceil(performance.now() - start);
    assert.ok(held.get(0).res.destroyed, 'cancelled HTTP request did not disconnect');
    assert.ok(elapsedMs <= 5000 && a.closed && !a.signal && !alive(a.pid));
    assert.ok(a.code === 0 || a.code === cancelledByOwner || (process.platform !== 'win32' && a.code === null));
    assert.ok(a.error && /^Codex review cancelled\.$/.test(a.error.message) && !a.value && !clients[0].isBusy);
    assert.ok(!b.closed && !b.settled && clients[1].isBusy && alive(b.pid) && !held.get(1).res.destroyed);
    stage = 'finish-other-turn';
    const id = randomUUID().replaceAll('-', ''), answer = 'sibling-' + randomUUID();
    const release = held.get(1);
    writeEventStream(release.res, release.model, { id: 'msg_' + id, type: 'message', role: 'assistant',
      status: 'completed', phase: 'final_answer', content: [{ type: 'output_text', text: JSON.stringify({ marker: answer }), annotations: [] }] }, id);
    await b.promise;
    assert.ok(!invalid && !b.error && b.closed && !b.signal && !alive(b.pid) && !clients[1].isBusy);
    assert.ok(b.code === 0 || b.code === cancelledByOwner);
    assert.deepEqual(b.value, { marker: answer });
    return { version: managedCodexVersion, heldRequests: held.size, cancelledTurnClosedMs: elapsedMs,
      cancelledTurnExitStatus: a.code, cancelledRequestSettled: true, cancelledHttpDisconnected: true, supervisorAndPipesClosed: true,
      authenticatedRequests: false, siblingRespondedAfterStop: true, siblingResultMatched: true };
  } catch (error) {
    throw new Error('held CLI stage ' + stage + ' failed', { cause: error });
  } finally {
    server.closeAllConnections();
    await Promise.allSettled(clients.map(client => client.cancel()));
    await new Promise(resolve => server.close(resolve));
  }
}

// Use Electron in Node mode in the guest. A fresh allowlisted environment also
// lets this exact two-CLI test run on the Mac as a protocol-only rehearsal.
async function runHeldCodex({ engine, bundle, app, work }) {
  assert.ok([engine, bundle, app, work].every(p => path.isAbsolute(p)));
  const env = phaseEnvironment(work, 'loopback', 'review', 'http://127.0.0.1:1/v1');
  env.ELECTRON_RUN_AS_NODE = '1';
  const result = path.join(work, 'held-result.json');
  assert.ok(!fs.existsSync(result));
  const worker = spawn(engine, [__filename, bundle, app, work], { env, cwd: work, stdio: 'ignore', windowsHide: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; worker.kill('SIGKILL'); }, 80000);
  let code;
  try {
    code = await new Promise((resolve, reject) => { worker.once('error', reject); worker.once('close', resolve); });
  } finally { clearTimeout(timer); }
  if (timedOut) throw new Error('held CLI watchdog terminated the test');
  let receipt;
  if (fs.existsSync(result)) receipt = JSON.parse(fs.readFileSync(result, 'utf8'));
  if (code !== 0 || !receipt?.passed) throw new Error(receipt?.stage || 'held CLI worker failed');
  return receipt.evidence;
}
module.exports = { runHeldCodex };
if (require.main === module && process.argv[2] === '--rehearse') {
  assert.equal(process.platform, 'darwin');
  const app = path.resolve(__dirname, '../..'), bundle = path.resolve(process.argv[3]);
  const work = fs.mkdtempSync(path.join(app, '.test-runs', 'held-codex-'));
  runHeldCodex({ engine: process.execPath, bundle, app, work }).then(evidence => {
    console.log(JSON.stringify(evidence));
    fs.rmSync(work, { recursive: true, force: true });
  }, error => { console.error(error.message); process.exitCode = 1; });
} else if (require.main === module) {
  const [bundle, app, work] = process.argv.slice(2), result = path.join(work, 'held-result.json');
  holdTurns({ bundle, app, work }).then(evidence => {
    fs.writeFileSync(result, JSON.stringify({ passed: true, evidence }), { flag: 'wx' });
  }, error => {
    const stage = /^held CLI stage [a-z0-9-]+ failed$/.test(error.message) ? error.message : 'held CLI setup failed';
    fs.writeFileSync(result, JSON.stringify({ passed: false, stage }), { flag: 'wx' });
    process.exitCode = 1;
  });
}
