import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { completeReference } from '../src/renderer/latex-references.ts';

test('reference completion uses the current source, excludes duplicate and commented labels, and replaces the complete key', () => {
  const text = [
    '\\section{Model}\\label{sec:model}', '\\label{duplicate}', '\\label{duplicate}',
    '% \\label{hidden}', '\\begin{verbatim}', '\\label{literal}', '\\end{verbatim}',
    'See \\ref{sec:old}.', '% \\ref{ignored}'
  ].join('\n');
  const state = EditorState.create({ doc: text }), pos = text.indexOf('sec:old') + 3;
  const result = completeReference(new CompletionContext(state, pos, false));
  assert.ok(result); assert.equal(text.slice(result.from, result.to), 'sec:old');
  assert.deepEqual(result.options.map(o => o.label), ['sec:model']);
  assert.equal(result.options[0].detail, 'Model');
  assert.equal(completeReference(new CompletionContext(state, text.indexOf('ignored') + 1, true)), null);
});
