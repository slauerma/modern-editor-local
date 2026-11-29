import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import type { EditorAPI } from '../src/shared/contracts.ts';

test('preload delivers an early system close when the renderer mounts, once per pending close', () => {
  const ipcRenderer = new EventEmitter();
  let editor!: EditorAPI;
  const contextBridge = { exposeInMainWorld(_key: string, value: EditorAPI) { editor = value; } };
  const preload = readFileSync(new URL('../src/preload/editor-api.ts', import.meta.url), 'utf8');
  vm.runInNewContext(transformSync(preload, { loader: 'ts', format: 'cjs' }).code, {
    require(name: string) { assert.equal(name, 'electron'); return { contextBridge, ipcRenderer }; }
  });
  const close = () => { ipcRenderer.emit('window:close-requested'); };
  let delivered = 0;
  close(); close();
  const off = editor.onCloseRequested(() => { delivered++; });
  assert.equal(delivered, 1);
  off();
  const next = editor.onCloseRequested(() => { delivered++; });
  assert.equal(delivered, 1);
  close();
  assert.equal(delivered, 2);
  next();
  close();
  editor.onCloseRequested(() => { delivered++; });
  assert.equal(delivered, 3);
});
