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
    // Offline volumes render at full resolution regardless of how slowly the host executes them.
    if (example.startsWith('volumetric')) assert.deepEqual(result.captures[0].volumeResolutionScales, [1]);
    assert.ok((await fs.stat(path.join(output, 'frame-000.png'))).size > 100);
    const events = result.browserDiagnostics;
    assert.ok(events.gpu['device-ready']);
    assert.ok(events.lastCompleted['simulation-updated']);
    assert.equal(events.lastCompleted['warmup-progress'].step, 2);
    assert.ok(!events.events.some(event => ['gpu-error', 'device-request-failed'].includes(event.phase)));
    assert.deepEqual(events.failures, []);
  });
}

test(
  'GPU video settles particle-light readback before a single scene draw per frame',
  { timeout: 180000 },
  async () => {
    const output = path.resolve('tests/output/preview-diagnostics/light-readback-video-reliability');
    const result = await capturePreview(
      parseOptions([
        '--example=gpuLightReadback',
        '--backend=webgpu',
        '--format=mp4',
        '--frames=3',
        '--warmup=2',
        '--width=64',
        '--height=48',
        `--output=${output}`,
      ]),
    );
    assert.equal(result.actualBackend, 'webgpu');
    assert.equal(result.captures.length, 3);
    assert.ok(result.captures.every(frame => frame.systems[0].gpuProcessingActive));
    assert.deepEqual(result.browserDiagnostics.failures, []);
    const renders = result.measurement.metrics['capture/sceneRenders'];
    assert.equal(renders.min, renders.max, 'readback must not trigger an extra complete scene render');
    assert.equal(result.measurement.metrics['capture/renderSubmission'].count, 3);
    assert.ok(result.preparationMeasurement.metrics['capture/populatedRenderPreparation'].sum > 0);
    assert.ok(result.measurement.metrics['capture/lightReadback'].count > 0);
  },
);
