import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import path from 'node:path';
import { selectBenchmarkCases } from '../../../benchmarks/lib/benchmark-selection.mjs';

const demo = path.resolve(import.meta.dirname, '..');

test('all browser workload modules construct unique cases and preserve the reported/PR selections', async () => {
  const server = await createServer({
    root: demo,
    configFile: path.join(demo, 'vite.config.mjs'),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  });
  try {
    const { createBenchmarkCases } = await server.ssrLoadModule('/benchmarks/index.js');
    const full = createBenchmarkCases({ ciProfile: true });
    const reported = selectBenchmarkCases(full, 'reported');
    const pr = selectBenchmarkCases(full, 'pr');
    const gas = selectBenchmarkCases(full, 'gas');
    const liquid = selectBenchmarkCases(full, 'liquid');
    assert.equal(liquid.length, 11);
    assert.ok(liquid.every(entry => entry.backend === 'gpu' && entry.reportKey === 'liquid'));
    assert.ok(liquid.every(entry => typeof entry.prepare === 'function' && typeof entry.validate === 'function'));
    assert.equal(gas.length, 8);
    assert.ok(gas.every(entry => entry.backend === 'gpu' && typeof entry.prepare === 'function'));
    assert.ok(full.length > reported.length);
    assert.equal(new Set(full.map(entry => entry.id)).size, full.length);
    assert.equal(reported.length, 33);
    assert.equal(pr.length, 16);
    assert.ok(pr.every(entry => entry.rendererBackend === (entry.backend === 'cpu' ? 'webgl' : 'webgpu')));
    assert.ok(reported.every(entry => !entry.name.endsWith('[CPU/WebGPU]')));
    const additional = full.filter(
      entry => entry.path.endsWith('/standard.benchmark.js') && entry.name.endsWith('[CPU/WebGPU]'),
    );
    assert.equal(additional.length, 17);
    assert.ok(
      additional.every(entry => entry.backend === 'cpu' && entry.rendererBackend === 'webgpu' && !entry.requireGPU),
    );
    assert.ok(pr.some(entry => entry.name === 'TrailRenderer 2k rendered [CPU]'));
    assert.ok(pr.some(entry => entry.name === 'TrailRenderer 2k rendered [GPU]'));
    const spatialGPU = selectBenchmarkCases(full, 'spatial', { backend: '^gpu$' });
    assert.ok(spatialGPU.length > 0);
    assert.ok(spatialGPU.every(entry => entry.backend === 'gpu' && entry.feature.startsWith('spatial')));
    assert.ok(full.every(entry => typeof entry.readbackRate === 'number' && entry.path.endsWith('.benchmark.js')));
  } finally {
    await server.close();
  }
});
