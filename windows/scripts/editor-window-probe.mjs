import { readFile } from 'node:fs/promises';

// Native tests install synthetic model replies and file choices in the same window as the real services.
export function editorWindowProbe(body) {
  return {
    name: 'editor-window-probe',
    setup(builder) {
      builder.onLoad({ filter: /src\/main\/editor-window\.ts$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const start = source.lastIndexOf('\n  return { handlers,');
        if (start < 0) throw new Error('Cannot install the per-window test fixture.');
        return { contents: source.slice(0, start) + '\n{\n' + body + '\n}\n' + source.slice(start), loader: 'ts' };
      });
    }
  };
}
