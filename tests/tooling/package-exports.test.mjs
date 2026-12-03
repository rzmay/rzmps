import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

test('ESM and CommonJS share exports and retain public runtime names', async () => {
  const esm = await import('@rzmps/rzmps');
  const cjs = createRequire(import.meta.url)('@rzmps/rzmps');
  assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort());
  for (const name of Object.keys(esm)) assert.equal(cjs[name], esm[name], name);

  for (const name of [
    'ParticleSystem',
    'Particle',
    'Emitter',
    'Module',
    'Renderer',
    'GasSimulation',
    'FLIPSimulation',
    'VolumeRenderer',
    'SurfaceRenderer',
    'LightRenderer',
    'DecalRenderer',
    'TrailRenderer',
  ]) {
    assert.equal(esm[name].name, name);
  }
  const system = new cjs.ParticleSystem({ emitters: [], renderers: [], gpuProcessing: false });
  assert.ok(system instanceof esm.ParticleSystem);
  system.destroy();
});
