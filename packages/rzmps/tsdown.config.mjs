import { defineConfig } from 'tsdown';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

export default defineConfig(({ watch }) => ({
  entry: ['src/index.ts'],
  outDir: 'build',
  // One implementation preserves ESM tree shaking without shipping a second runtime for require().
  format: ['esm'],
  dts: false,
  platform: 'neutral',
  fixedExtension: true,
  target: 'es2015',
  // The declaration watcher shares this directory; only one-shot builds may clean it.
  clean: !watch,
  // Preserve identifiers and expressions used by shader callbacks, serializers and live profiling.
  minify: watch ? false : { compress: false, mangle: false, codegen: { legalComments: 'inline' } },
  outputOptions: { keepNames: true },
  hooks: {
    'build:done': ({ options }) => {
      writeFileSync(
        path.join(options.outDir, 'index.cjs'),
        "// Node.js 24+ CommonJS shares the native ESM implementation.\nmodule.exports = require('./index.mjs');\n",
      );
    },
  },
  loader: {
    '.frag': 'text',
    '.vert': 'text',
    '.png': 'dataurl',
    '.jpg': 'dataurl',
    '.jpeg': 'dataurl',
  },
}));
