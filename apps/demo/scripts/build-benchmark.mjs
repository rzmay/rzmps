import path from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: { 'out-dir': { type: 'string', default: path.join(root, 'benchmark-dist') } },
});

// Use this revision's existing Vite aliases and workloads, with a benchmark-only entry point.
await build({
  root,
  configFile: path.join(root, 'vite.config.mjs'),
  build: {
    outDir: path.resolve(values['out-dir']),
    emptyOutDir: true,
    rollupOptions: { input: path.join(root, 'benchmark.html') },
  },
});
