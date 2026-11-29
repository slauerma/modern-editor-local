const { run } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');

const names = [
  'cleanup preserves exact NTFS file and parent IDs and refuses adjacent replacements',
  'the legacy context registry distinguishes adjacent NTFS folder IDs after reopening',
  'folder-bound context follows ordinary atomic saves and stays with its physical project',
  'existing path-keyed context follows ordinary atomic saves and stays with its physical project',
  'a Side Chat reply arriving after Fresh stays with the review active when the question was sent',
  'a streamed batch survives a failed inbox write, reopen and two local adoption attempts under its original request',
  'invalid final review preserves early batches and records processing failure separately from a completed model response',
  'review service retains early batches while running and after Stop; completed history includes all batches once',
  'a reply-save failure keeps the answer in memory, blocks close and another send, and can be retried',
  'retry recognizes an already committed chat after a post-replacement write error',
];
const suite = path.join(__dirname, 'dist/service-suites.cjs');
function exceptionChain(error, suiteSource) {
  const details = [];
  for (let cause = error; cause && details.length < 4; cause = cause.cause) {
    // Assertions, OS errors and interpolated messages can include absolute
    // paths or document text. Only publish a message if it is a fixed Error
    // literal in this build. Bundled line/column numbers identify other errors.
    const message = cause.message;
    const item = { frames: [] };
    if (typeof message === 'string' && message.length <= 240 &&
        suiteSource.includes('new Error(' + JSON.stringify(message) + ')')) item.message = message;
    if (/^E[A-Z0-9_]{1,40}$/.test(cause.code ?? '')) item.code = cause.code;
    const stack = typeof cause.stack === 'string' ? cause.stack : '';
    for (const frame of stack.split('\n').slice(1, 24)) {
      const location = /^\s*at .*[/\\](service-suites\.cjs:\d{1,7}:\d{1,6})\)?\s*$/.exec(frame);
      if (location) item.frames.push(location[1]);
      if (item.frames.length === 8) break;
    }
    details.push(item);
  }
  return details;
}
async function main() {
  const output = process.argv[2];
  const actual = new Set();
  const failures = new Map();
  let suiteSource;
  function fail(name, error) {
    if (failures.has(name)) return;
    if (suiteSource === undefined) {
      try { suiteSource = fs.readFileSync(suite, 'utf8'); } catch { suiteSource = ''; }
    }
    failures.set(name, exceptionChain(error, suiteSource));
    console.error('Failed: ' + name);
  }
  try {
    for await (const { type, data } of run({ files: [suite],
      testNamePatterns: names.map(name => new RegExp('^' + name + '$')), concurrency: 1 })) {
      if (type === 'test:pass' && !data.skip && !data.todo && names.includes(data.name)) actual.add(data.name);
      if (type === 'test:fail') fail(names.includes(data.name) ? data.name : 'test worker', data.details?.error);
    }
  } catch (error) {
    fail('test worker', error);
  }
  const ok = actual.size === names.length && failures.size === 0;
  const report = { status: ok ? 'PASS' : 'FAIL', passed: [...actual], failed: [...failures.keys()],
    missing: names.filter(name => !actual.has(name) && !failures.has(name)) };
  if (failures.size) report.exceptions = Object.fromEntries(failures);
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' });
  if (!ok) process.exitCode = 1;
}
main().catch(() => { process.exitCode = 1; });
