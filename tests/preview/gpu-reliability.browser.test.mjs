import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { capturePreview, parseOptions } from '../../scripts/preview/capture.mjs';

// Diagnostic render size only: simulation quality/counts remain those of the actual workload.
// Opt in to expensive cold-fluid fixtures on software adapters; ordinary browser checks stay bounded.
const presets = [
  'gpuBenchmark',
  'gpuKill',
  ...(process.env.RZMPS_GPU_CAPTURE_EXTENDED === 'true' ? ['flipFluid', 'volumetricSmoke', 'volumetricFire'] : []),
];
for (const example of presets) {
  test(`WebGPU preview completes simulation, rendering and export: ${example}`, { timeout: 300000 }, async () => {
    const output = path.resolve('tests/output/preview-diagnostics', `${example}-reliability`);
    const result = await capturePreview(
      parseOptions([
        `--example=${example}`,
        '--backend=webgpu',
        '--format=png',
        '--frames=1',
        '--warmup=2',
        '--width=64',
        '--height=48',
        '--timeout-ms=240000',
        `--output=${output}`,
      ]),
    );
    assert.equal(result.actualBackend, 'webgpu');
    assert.equal(result.captures.length, 1);
    if (example === 'gpuBenchmark') assert.equal(result.captures[0].particles, 10000);
    assert.ok((await fs.stat(path.join(output, 'frame-000.png'))).size > 100);
    const events = result.browserDiagnostics;
    assert.ok(events.gpu['device-ready']);
    assert.ok(events.events.some(event => event.phase === 'simulation-updated'));
    assert.ok(events.events.some(event => event.phase === 'warmup-progress' && event.step === 2));
    assert.ok(!events.events.some(event => ['gpu-error', 'device-request-failed'].includes(event.phase)));
  });
}
