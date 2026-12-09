// Bundles each fixture as an application would (three included, production minification) and reports
// minified, gzip and brotli sizes plus each package's share. Usage: node benchmarks/bundle/measure.mjs [out.json]
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { rolldown } from 'rolldown';

const root = path.resolve(import.meta.dirname, '../..');
const fixtures = ['sprite-webgl', 'cpu-spatial', 'gpu-webgpu', 'advanced', 'full'];
const packageOf = id => {
  if (id.startsWith(path.join(root, 'build'))) return 'rzmps';
  const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\/(.*)/.exec(id);
  if (!match) return 'other';
  if (match[1] !== 'three') return match[1];
  if (match[2].startsWith('build/')) return 'three (prebuilt)';
  return match[2].startsWith('examples/') ? 'three (addons)' : 'three (source modules)';
};
const kb = bytes => Number((bytes / 1024).toFixed(1));

const results = {};
for (const name of fixtures) {
  const bundle = await rolldown({
    input: path.join(import.meta.dirname, 'fixtures', `${name}.mjs`),
    platform: 'browser',
    resolve: { alias: { '@rzmps/rzmps': path.join(root, 'build/index.mjs') } },
    logLevel: 'silent',
  });
  const { output } = await bundle.generate({ format: 'esm', minify: true, codeSplitting: false });
  await bundle.close();
  const code = output.filter(chunk => chunk.type === 'chunk').map(chunk => chunk.code).join('\n');
  const packages = {};
  for (const chunk of output) {
    for (const [id, info] of Object.entries(chunk.modules ?? {})) {
      packages[packageOf(id)] = (packages[packageOf(id)] ?? 0) + info.renderedLength;
    }
  }
  results[name] = {
    minified: kb(Buffer.byteLength(code)),
    gzip: kb(gzipSync(code, { level: 9 }).length),
    brotli: kb(brotliCompressSync(code).length),
    // Pre-minification rendered lengths after tree shaking, for each package's relative share.
    renderedByPackage: Object.fromEntries(
      Object.entries(packages).sort((a, b) => b[1] - a[1]).map(([key, value]) => [key, kb(value)]),
    ),
  };
}
console.table(Object.fromEntries(Object.entries(results).map(([name, result]) => [name, {
  'min KB': result.minified, 'gzip KB': result.gzip, 'brotli KB': result.brotli,
  'rzmps rendered KB': result.renderedByPackage.rzmps ?? 0,
  'three src KB': result.renderedByPackage['three (source modules)'] ?? 0,
  'three addons KB': result.renderedByPackage['three (addons)'] ?? 0,
}])));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
