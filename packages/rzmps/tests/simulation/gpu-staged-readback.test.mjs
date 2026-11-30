import assert from 'node:assert/strict';
import test from 'node:test';
import { Particle, ParticleSystem, createEmptyGPUParticleBufferState } from '../../build/index.mjs';

test('staged GPU births remain eligible for renderer readback without CPU slot identities', () => {
  const system = new ParticleSystem({ emitters: [], renderers: [], gpuProcessing: true });
  const simulation = system.gpuSimulation;
  simulation.execution.nativeEmission = () => false;
  simulation._gpuBuffers = createEmptyGPUParticleBufferState(4);
  simulation._gpuBuffers.ensureCount(4);

  assert.deepEqual(simulation._createReadbackRequests(), [], 'untracked CPU-mirrored slots remain excluded');
  system.emissionRuntime._stagingBirths = true;
  const requests = simulation._createReadbackRequests();
  assert.deepEqual(requests.map(request => request.slot), [0, 1, 2, 3]);
  assert(requests.every(request => request.generation === 0 && request.identity === undefined),
    'read the authoritative GPU generation instead of requiring a CPU mirror');
  assert.equal(simulation._createReadbackRequests(2).length, 2);

  const particle = new Particle();
  const generation = simulation._getGPUParticleSlotGeneration(particle, 0);
  const known = simulation._createReadbackRequests()[0];
  assert.equal(known.generation, generation);
  assert.equal(known.identity.id, particle.id, 'known CPU identities remain preserved');
  system.destroy();
});
