import type { EditorState, Text } from '@codemirror/state';
import { activateHover, closeHoverTooltips, EditorView, hasHoverTooltips, hoverTooltip, keymap } from '@codemirror/view';
import { autocompletion, completionStatus, insertCompletionText, type CompletionContext } from '@codemirror/autocomplete';
import { documentOutline, type OutlineEntry } from '../shared/document-outline.ts';
import { controls } from '../shared/tex-structure.ts';

type Index = { commands: Set<number>; labels: Map<string, OutlineEntry[]> };
const cache = new WeakMap<Text, Index>();
function index(doc: Text): Index {
  const known = cache.get(doc);
  if (known) return known;
  const text = doc.toString(), labels = new Map<string, OutlineEntry[]>();
  for (const item of documentOutline(text)) {
    if (item.label) labels.set(item.label, [...(labels.get(item.label) ?? []), item]);
  }
  const commands = new Set(controls(text, true).filter(c => c.name === 'ref').map(c => c.from));
  const result = { commands, labels };
  cache.set(doc, result);
  return result;
}

function referenceAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos), at = pos - line.from;
  for (const m of line.text.matchAll(/\\ref[ \t]*\{([^{}\s\\%]*)(\})?/g)) {
    const from = m.index!, end = from + m[0].length;
    if (at < from || at > end || !index(state.doc).commands.has(line.from + from)) continue;
    const keyFrom = line.from + from + m[0].indexOf('{') + 1;
    return { key: m[1], from: line.from + from, keyFrom, keyTo: keyFrom + m[1].length, closed: !!m[2], end: line.from + end };
  }
  return null;
}

export function completeReference(context: CompletionContext) {
  const match = referenceAt(context.state, context.pos);
  if (!match || context.pos < match.keyFrom || context.pos > match.keyTo) return null;
  const options = [...index(context.state.doc).labels].filter(([, entries]) => entries.length === 1).map(([label, [entry]]) => ({
    label, detail: entry.title,
    apply(view: EditorView, _: unknown, from: number, to: number) {
      const brace = view.state.sliceDoc(to, to + 1) === '}';
      view.dispatch(insertCompletionText(view.state, label + '}', from, to + (brace ? 1 : 0)));
    }
  }));
  return options.length ? { from: match.keyFrom, to: match.keyTo, options, validFor: /^[^{}\s\\%]*$/ } : null;
}

const preview = hoverTooltip((view, pos) => {
  const ref = referenceAt(view.state, pos);
  if (!ref?.closed || !ref.key || completionStatus(view.state) === 'active') return null;
  const entries = index(view.state.doc).labels.get(ref.key);
  const item = entries?.length === 1 ? entries[0] : null;
  const title = item ? item.title + ' · line ' + item.line : entries ? 'Label appears more than once in this file' : 'Label not found in this file';
  return { pos: ref.from, end: ref.end, above: true, create() {
    const dom = document.createElement('div');
    dom.className = 'latex-reference-preview'; dom.setAttribute('role', 'status');
    const key = document.createElement('code'); key.textContent = ref.key;
    const description = document.createElement('div'); description.textContent = title;
    dom.append(key, description);
    if (item?.excerpt) { const example = document.createElement('div'); example.textContent = item.excerpt; dom.append(example); }
    return { dom };
  } };
}, { hideOnChange: true });

export const latexReferences = [
  autocompletion({ override: [completeReference], icons: false }), preview,
  EditorView.updateListener.of(update => {
    if ((!update.selectionSet && !update.focusChanged) || update.docChanged || !update.view.hasFocus || !update.state.selection.main.empty) return;
    const pos = update.state.selection.main.head;
    if (!referenceAt(update.state, pos)?.closed) return;
    queueMicrotask(() => { if (update.view.hasFocus && update.view.state === update.state) activateHover(update.view, pos, 1, { tooltip: preview }); });
  }),
  keymap.of([{ key: 'Escape', run(view) {
    if (completionStatus(view.state) || !hasHoverTooltips(view.state)) return false;
    view.dispatch({ effects: closeHoverTooltips }); return true;
  } }]),
  EditorView.baseTheme({ '.latex-reference-preview': { padding: '6px 9px', maxWidth: '34em', whiteSpace: 'normal', overflowWrap: 'anywhere' } })
];
