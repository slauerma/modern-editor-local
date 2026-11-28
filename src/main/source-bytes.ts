import { diff } from '@codemirror/merge';
import { normalize } from './files.ts';

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** CodeMirror uses LF internally. Preserve the original spelling of retained line breaks. */
export function editedSourceBytes(previous: Buffer, text: string) {
  const raw = utf8.decode(previous), original = normalize(raw);
  if (text === original) return previous;
  const endings = raw.match(/\r\n|\r|\n/g) ?? [], first = endings[0] ?? '\n';
  const bom = previous.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? '\uFEFF' : '';
  if (endings.every(ending => ending === first)) return Buffer.from(bom + text.replace(/\n/g, first));

  const changes = diff(original, text, { scanLimit: 500, timeout: 50 });
  let position = 0, line = 0, result = bom;
  let lastBareCR: number | undefined;
  const append = (end: number, nextEnding: () => string) => {
    result += text.slice(position, end).replace(/\n/g, (_, offset: number) => {
      const at = position + offset, ending = nextEnding();
      // A bare CR followed by a separate LF would read back as a single line break.
      if (ending === '\n' && lastBareCR === at - 1) return '\r\n';
      if (ending === '\r') lastBareCR = at;
      return ending;
    });
    position = end;
  };
  const retainedEnding = () => endings[line++];
  for (const change of changes) {
    append(change.fromB, retainedEnding);
    const removed = original.slice(change.fromA, change.toA).split('\n').length - 1;
    let used = 0;
    const localEnding = endings[line - 1] ?? endings[line] ?? first;
    append(change.toB, () => used < removed ? endings[line + used++] : localEnding);
    line += removed;
  }
  append(text.length, retainedEnding);
  return Buffer.from(result);
}
