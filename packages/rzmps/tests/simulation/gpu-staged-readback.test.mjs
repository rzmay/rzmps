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

test('slot uploads reuse unobserved snapshots and preserve retained generations and readbacks', () => {
  const system = new ParticleSystem({ emitters: [], renderers: [] });
  const simulation = system.gpuSimulation;
  const particle = new Particle({ tags: ['initial'] });
  let clones = 0;
  const clone = particle.clone;
  particle.clone = function () { clones++; return clone.call(this); };
  const generation = simulation._getGPUParticleSlotGeneration(particle, 0);
  const storage = [...simulation._gpuParticleSlotIdentities.values()][0].particle;
  const position = storage.position;
  const startPosition = storage.start.position;
  particle.position.x = 2;
  particle.tags = ['updated'];
  particle.data.value = 3;
  simulation._getGPUParticleSlotGeneration(particle, 0);
  assert.equal(clones, 1, 'repeated uploads must not allocate new deep clones');
  assert.equal(storage.position, position);
  assert.equal(storage.start.position, startPosition);
  assert.equal(storage.position.x, 2);
  assert.equal(storage.start.position.x, 2);
  assert.deepEqual(storage.tags, ['updated']);
  assert.equal(storage.data.value, 3);
  assert.notEqual(storage.data, particle.data);

  const retained = simulation._getGPUParticleIdentity(0, generation);
  particle.position.x = 5;
  simulation._getGPUParticleSlotGeneration(particle, 0);
  assert.equal(clones, 2, 'a retained readback snapshot must be detached before the next upload');
  assert.equal(retained.position.x, 2);
  assert.equal(retained.start.position.x, 2);
  assert.equal(simulation._getGPUParticleIdentity(0, generation).position.x, 5);

  const replacement = new Particle();
  const nextGeneration = simulation._getGPUParticleSlotGeneration(replacement, 0);
  assert.equal(nextGeneration, generation + 1);
  assert.equal(simulation._getGPUParticleIdentity(0, generation).id, particle.id);
  assert.equal(simulation._getGPUParticleIdentity(0, nextGeneration).id, replacement.id);
  system.destroy();
});
