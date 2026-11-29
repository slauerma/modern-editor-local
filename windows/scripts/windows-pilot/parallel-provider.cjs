// An independent local Responses fixture sees only expected source hashes.
// It derives every proposal from a real current-draft tool result.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { hash, write } = require('./live-data.cjs');
const { writeEventStream } = require('./loopback.cjs');

const sequence = ['A_SEED', 'B_HOLD', 'A_STOP', 'A_CLOSE'];
const ownerOf = tag => tag === 'B_HOLD' ? 'b' : 'a';
const checked = (condition, code) => { if (!condition) throw Object.assign(new Error(code), { check: code }); };
const isOpen = held => held && !held.res.destroyed && !held.res.writableEnded;
const readInput = 'const result=await tools.references_read({fileId:"current-draft"});text(typeof result==="string"?JSON.parse(result):result);';

function reviewTag(input) {
  for (const entry of input.filter(item => item.role === 'user').reverse()) {
    const content = typeof entry.content === 'string' ? [entry.content] : (entry.content || []).map(part => part.text);
    for (const text of content) {
      let prompt;
      try { prompt = JSON.parse(text); } catch { continue; }
      if (typeof prompt.authorInstructions === 'string') {
        const tag = prompt.authorInstructions.match(/\b(A_SEED|B_HOLD|A_STOP|A_CLOSE)\b[.!\s]*$/)?.[1];
        checked(tag, 'unexpected-review-instruction');
        return tag;
      }
    }
  }
  checked(false, 'missing-review-instruction');
}

function verifiedDraft(output, expectedSha256) {
  const blocks = typeof output === 'string' ? [output] : (output || []).map(item => item.text);
  for (const block of blocks) {
    let draft;
    try { draft = JSON.parse(block); } catch { continue; }
    const text = draft?.excerpts?.[0]?.text;
    if (typeof text === 'string' && draft.excerpts.length === 1 && draft.nextOffset === null &&
        draft.hash === expectedSha256 && hash(text) === expectedSha256) return text;
  }
  checked(false, 'draft-owner-or-hash-mismatch');
}

function proposal(source) {
  const count = source.match(/^The (Amber|Blue) register lists (\d{3}) batches plus one final batch\.$/m);
  checked(count, 'missing-draft-challenge');
  const name = count[1], before = name + ' contains ' + count[2] + ' batches in total.';
  checked(source.split(before).length === 2, 'draft-anchor-not-unique');
  return { comments: [{ title: 'Count the final batch in ' + name, category: 'Accuracy',
    explanation: 'Include the final batch in the total.', original: before,
    replacement: name + ' contains ' + (Number(count[2]) + 1) + ' batches in total.', before: '', after: '', packages: [] }] };
}

async function startParallelProvider(work, expected) {
  const turns = new Map(), events = [], started = performance.now();
  let httpRequests = 0, failure, poll, shuttingDown = false;
  const mark = event => events.push({ event, ms: Math.round(performance.now() - started) });
  const signal = name => write(path.join(work, name), { observed: true });
  const reject = code => {
    if (failure || shuttingDown) return;
    failure = code;
    write(path.join(work, 'provider-failed'), { failure: code });
  };
  function finish(tag) {
    const turn = turns.get(tag);
    checked(isOpen(turn), 'cannot-release-disconnected-request');
    const id = randomUUID().replaceAll('-', '');
    const item = { id: 'msg_' + id, type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer',
      content: [{ type: 'output_text', text: JSON.stringify(turn.answer), annotations: [] }] };
    turn.released = true;
    writeEventStream(turn.res, turn.model, item, id);
    mark(tag + '-released');
  }
  function observeAbort(tag, turn) {
    turn.res.once('close', () => {
      if (shuttingDown || turn.released) return;
      if (!['A_STOP', 'A_CLOSE'].includes(tag) || !isOpen(turns.get('B_HOLD'))) {
        reject('unexpected-held-request-disconnect');
        return;
      }
      turn.aborted = true;
      mark(tag + '-aborted');
      signal('provider-aborted-' + tag);
      if (tag === 'A_CLOSE') {
        // The socket can close before Electron actually destroys the owner.
        // Wait for the independent browser-window closed event as well.
        poll = setInterval(() => {
          if (!fs.existsSync(path.join(work, 'ui-closed-A'))) return;
          clearInterval(poll);
          try { mark('A-window-closed'); finish('B_HOLD'); }
          catch (error) { reject(error.check || 'failed-to-release-sibling'); }
        }, 25);
      }
    });
  }
  const server = http.createServer(async (req, res) => {
    try {
      checked(!failure && req.socket.remoteAddress === '127.0.0.1' && req.method === 'POST' && req.url === '/v1/responses' &&
        ['authorization','cookie','x-api-key','api-key'].every(key => req.headers[key] === undefined), 'unexpected-provider-access');
      checked(++httpRequests <= 8, 'unexpected-provider-request-count');
      let size = 0;
      const parts = [];
      for await (const part of req) { size += part.length; checked(size <= 2_000_000, 'provider-request-size'); parts.push(part); }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      checked(Array.isArray(body.input) && body.stream === true && typeof body.model === 'string', 'invalid-provider-payload');
      const tag = reviewTag(body.input), owner = ownerOf(tag);
      const payloadText = JSON.stringify(body.input);
      checked(!payloadText.includes('PROBE-' + (owner === 'a' ? 'B' : 'A') + '-'), 'other-paper-content-in-request');
      if (!turns.has(tag)) {
        checked(tag === sequence[turns.size], 'unexpected-review-order');
        if (tag === 'B_HOLD') checked(turns.get('A_SEED').released, 'seed-not-complete');
        if (tag === 'A_STOP' || tag === 'A_CLOSE') checked(isOpen(turns.get('B_HOLD')), 'sibling-not-pending');
        if (tag === 'A_CLOSE') checked(turns.get('A_STOP').aborted, 'stopped-turn-not-disconnected');
        if (tag === 'A_SEED' || tag === 'B_HOLD') checked(!/PROBE-[AB]-[a-f0-9]{32}/.test(payloadText), 'fresh-draft-leaked-before-read');
        const id = randomUUID().replaceAll('-', ''), callId = 'read_' + id;
        turns.set(tag, { callId, model: body.model });
        writeEventStream(res, body.model, { id: 'ctc_' + id, type: 'custom_tool_call', status: 'completed', namespace: 'functions',
          name: 'exec', input: readInput, call_id: callId }, id);
        mark(tag + '-requested-draft');
        return;
      }
      const turn = turns.get(tag);
      const outputs = body.input.filter(item => item.type === 'custom_tool_call_output' && item.call_id === turn.callId);
      checked(!turn.res && turn.model === body.model && outputs.length === 1, 'unexpected-draft-reply');
      const source = verifiedDraft(outputs[0].output, expected[owner]);
      turn.answer = proposal(source);
      turn.res = res;
      mark(tag + '-verified-draft');
      if (tag === 'A_SEED') { finish(tag); return; }
      if (tag !== 'B_HOLD') {
        checked(isOpen(turns.get('B_HOLD')) && isOpen(turn), 'parallel-requests-not-live');
        mark(tag + '-overlapped-B');
      }
      observeAbort(tag, turn);
      signal('provider-ready-' + (tag === 'B_HOLD' ? 'B' : tag));
    } catch (error) {
      reject(error.check || 'invalid-local-request');
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise((resolve, abort) => { server.once('error', abort); server.listen(0, '127.0.0.1', resolve); });
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const close = () => new Promise(resolve => {
    shuttingDown = true; clearInterval(poll); server.close(resolve); server.closeAllConnections();
  });
  try {
    const home = path.join(work, 'runtime', 'codex-home');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    checked(fs.readdirSync(home).length === 0, 'private-codex-home-not-empty');
    fs.writeFileSync(path.join(home, 'config.toml'), [
      'model = "gpt-6.2-sol"', 'model_provider = "modern_editor_loopback"', '[model_providers.modern_editor_loopback]',
      'name = "Modern Editor parallel fixture"', 'base_url = "' + url + '"', 'wire_api = "responses"',
      'requires_openai_auth = false', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0',
      'stream_idle_timeout_ms = 180000', ''
    ].join('\n'), { flag: 'wx', mode: 0o600 });
  } catch (error) { await close(); throw error; }
  const evidence = () => ({ httpRequests, events, failure, requestedReviews: turns.size,
    verifiedReads: [...turns.values()].filter(turn => turn.res).length,
    overlappingReviews: events.filter(item => item.event.endsWith('-overlapped-B')).length,
    cancelledSockets: [...turns.values()].filter(turn => turn.aborted).length,
    siblingReleasedAfterClose: turns.get('B_HOLD')?.released === true });
  const verify = () => {
    const r = evidence();
    checked(!failure, failure || 'provider-failed');
    checked(r.httpRequests === 8 && r.requestedReviews === 4 && r.verifiedReads === 4 && r.overlappingReviews === 2 &&
      r.cancelledSockets === 2 && r.siblingReleasedAfterClose, 'parallel-provider-evidence-incomplete');
    return r;
  };
  return { url, close, evidence, verify };
}
module.exports = { startParallelProvider };
