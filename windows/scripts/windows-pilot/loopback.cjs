// The deterministic provider learns the challenge only from the editor’s dynamic
// current-draft response. Never read fixture.json or the paper from this server.
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { reviewInstructions, chatQuestion, hash } = require('./live-data.cjs');

function requireStage(condition, message) { if (!condition) throw new Error(message); }

const references = ['references_list', 'references_read', 'references_search'];
function allowedInventory(turn, model) {
  const sixTwo = ['gpt-6.2-sol', 'gpt-6.2-astra'].includes(model);
  return {
    controls: ['exec', 'wait', sixTwo ? 'send_message_to_user_async' : 'request_user_input'].sort(),
    tools: [...references, 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
      // CLI 0.170.0 advertises apply_patch even when the verified thread has
      // no execution environment. Its presence alone is not a write grant.
      'apply_patch', ...(sixTwo ? ['clock__curr_time'] : []), ...(turn === 'review' ? ['publish_comments', 'review_history'] : [])].sort()
  };
}

function checkAdvertised(payload, turn) {
  const extra = payload.input.filter(i => i.type === 'additional_tools').flatMap(i => i.tools || []);
  const all = [...(payload.tools || []), ...extra];
  const allowed = allowedInventory(turn, payload.model), names = [];
  let exec;
  for (const tool of all) {
    requireStage(tool.type === 'namespace' && tool.name === 'functions' && Array.isArray(tool.tools),
      'Unexpected model-facing tool namespace.');
    for (const nested of tool.tools) {
      requireStage(['custom', 'function'].includes(nested.type) && allowed.controls.includes(nested.name),
        'Unexpected model-facing control.');
      names.push(nested.name);
      if (nested.name === 'exec') exec = nested;
    }
  }
  requireStage(exec && new Set(names).size === names.length && names.includes('wait') &&
    (allowed.controls.includes('request_user_input') || names.length === allowed.controls.length), 'The code-mode controls changed.');
  requireStage(references.every(name => exec.description?.includes('tools: { ' + name + '(')), 'The CLI did not advertise the editor’s reader.');
}

function toolOutput(output, turn, model) {
  const blocks = typeof output === 'string' ? [output] : output.map(block => block.text);
  for (let block of blocks) {
    if (typeof block !== 'string') continue;
    try { block = JSON.parse(block); } catch { continue; }
    const draft = block?.draft, text = draft?.excerpts?.[0]?.text;
    if (typeof text !== 'string' || draft.nextOffset !== null || draft.excerpts.length !== 1 || hash(text) !== draft.hash) continue;
    const allowed = allowedInventory(turn, model).tools;
    requireStage(Array.isArray(block.tools) && block.tools.length === allowed.length &&
      block.tools.every((name, index) => name === allowed[index]), 'The actual CLI tool inventory changed.');
    return text;
  }
  throw new Error('The current-draft tool did not return a complete, hash-verified excerpt.');
}

function answer(turn, text, previous) {
  const code = text.match(/^The batch code is (BATCH-[0-9a-f]{16})\.$/m)?.[1];
  const counts = text.match(/^The North group contains (\d{3}) observations and the South group contains (\d{3}) observations\.$/m);
  const together = text.match(/^Together the two groups contain (\d{3}) observations\.$/m);
  requireStage(code && counts && together, 'The reader returned an unexpected disposable manuscript.');
  const north = Number(counts[1]), south = Number(counts[2]);
  if (turn === 'review') {
    requireStage(Number(together[1]) !== north + south, 'The review reader did not receive the original challenge.');
    return { code, north, south, message: { comments: [{ title: 'Correct the combined count', category: 'Accuracy',
      explanation: 'The combined count must equal the sum of the two groups.', original: together[0],
      replacement: together[0].replace(together[1], String(north + south)), before: '', after: '', packages: [] }] } };
  }
  requireStage(previous && code !== previous.code && north === previous.north && south === previous.south &&
    Number(together[1]) === north + south, 'The Side Chat reader did not receive the corrected, unsaved challenge.');
  return { message: { reply: 'Batch ' + code + '. North group: ' + north + '. South group: ' + south + '.', suggestions: [] } };
}

function writeEventStream(res, model, item, id) {
  const response = { id: 'resp_' + id, object: 'response', created_at: Math.floor(Date.now() / 1000), model,
    status: 'completed', output: [item], error: null, incomplete_details: null,
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' });
  const event = (type, sequence_number, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number, ...data }) + '\n\n');
  event('response.created', 0, { response: { ...response, status: 'in_progress', output: [] } });
  event('response.output_item.added', 1, { output_index: 0, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : { input: '' }) } });
  event('response.output_item.done', 2, { output_index: 0, item });
  event('response.completed', 3, { response });
  res.end();
}

async function startLoopback(work) {
  let requests = 0, failure, outstanding, previous;
  const finished = [];
  const server = http.createServer(async (req, res) => {
    try {
      requireStage(req.socket.remoteAddress === '127.0.0.1' && req.method === 'POST' && req.url === '/v1/responses' &&
        !req.headers.authorization && !req.headers.cookie && !req.headers['x-api-key'] && !req.headers['api-key'], 'Unexpected local provider route or authentication.');
      requireStage(++requests <= 4 && !failure, 'Unexpected number of local model requests.');
      const parts = []; let size = 0;
      for await (const part of req) {
        size += part.length;
        requireStage(size <= 2_000_000, 'Local model request exceeded its fixture limit.');
        parts.push(part);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(parts)); } catch { throw new Error('Malformed local model request.'); }
      const turn = finished.length === 0 ? 'review' : 'chat';
      requireStage(Array.isArray(payload.input) && typeof payload.model === 'string' && payload.stream === true, 'Invalid Responses stream request.');
      checkAdvertised(payload, turn);
      const outputs = payload.input.filter(i => i.type === 'custom_tool_call_output' || i.type === 'function_call_output');
      const prompt = JSON.stringify({ ...payload, input: payload.input.filter(i => !outputs.includes(i)) });
      requireStage(prompt.includes(turn === 'review' ? reviewInstructions : chatQuestion), 'The request did not use the expected pilot instruction.');
      requireStage(!/BATCH-[0-9a-f]{16}|North group contains \d{3} observations|Together the two groups contain \d{3} observations/i.test(prompt), 'Challenge plaintext appeared outside a dynamic tool response.');
      const id = randomUUID().replaceAll('-', '');
      let item;
      if (!outstanding) {
        requireStage(outputs.length === 0, 'Unexpected tool output before current-draft was requested.');
        outstanding = 'read_' + id;
        item = { id: 'ctc_' + id, type: 'custom_tool_call', status: 'completed', namespace: 'functions', name: 'exec',
          input: 'const saved=await tools.references_read({fileId:"current-draft"}); text({tools:ALL_TOOLS.map(t=>t.name).sort(),draft:typeof saved==="string"?JSON.parse(saved):saved});', call_id: outstanding };
      } else {
        requireStage(outputs.length === 1 && outputs[0].call_id === outstanding, 'The dynamic reply did not match the issued call.');
        const result = answer(turn, toolOutput(outputs[0].output, turn, payload.model), previous);
        if (turn === 'review') previous = { code: result.code, north: result.north, south: result.south };
        item = { id: 'msg_' + id, type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer',
          content: [{ type: 'output_text', text: JSON.stringify(result.message), annotations: [] }] };
        finished.push(turn); outstanding = null;
      }
      writeEventStream(res, payload.model, item, id);
    } catch (error) {
      failure ??= error;
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Invalid deterministic pilot request.');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port + '/v1';
  try {
    const home = path.join(work, 'runtime', 'codex-home');
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    requireStage((await fs.readdir(home)).length === 0, 'Local fixture provider requires an empty disposable Codex home.');
    const config = [
      'model = "gpt-6.2-sol"', 'model_provider = "modern_editor_loopback"', '[model_providers.modern_editor_loopback]',
      'name = "Modern Editor local fixture"', 'base_url = "' + url + '"', 'wire_api = "responses"',
      'requires_openai_auth = false', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 15000', ''
    ].join('\n');
    await fs.writeFile(path.join(home, 'config.toml'), config, { flag: 'wx', mode: 0o600 });
  } catch (error) { await close(); throw error; }
  function verify() {
    if (failure) throw failure;
    requireStage(requests === 4 && !outstanding && finished.join(',') === 'review,chat', 'The local provider did not verify both paper reads.');
    return { httpRequests: requests, verifiedReviewDraftReads: 1, verifiedSideChatDraftReads: 1, challengeAbsentFromPrompt: true, authorizationAbsent: true, verifiedToolInventories: 2 };
  }
  return { url, close, verify };
}
module.exports = { startLoopback, writeEventStream };
