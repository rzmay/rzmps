import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { NoiseModule, Particle } from '../../build/index.mjs';

const sample = (position, options = {}) => new NoiseModule('test', options).generateNoise(new Particle({ position }));

test('simplex fields are deterministic, finite, and static 3D is independent of time', () => {
  for (const position of [new THREE.Vector3(0.3, -0.7, 1.1), new THREE.Vector3(-16384.5, 4096.25, -8192)]) {
    const first = sample(position), second = sample(position);
    assert.deepEqual(first, second);
    assert.equal(first.noise, sample(position, { time: 0.75 }).noise);
    assert.notEqual(first.noise4d, sample(position, { time: 0.75 }).noise4d);
    assert(Object.values(first).every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  }
  const values = sample(new THREE.Vector3(0.3, 0.9, -1.2));
  assert.notEqual(values.noise, values.noise4d, 'static 3D and 4D at t=0 are distinct fields');
});

test('octave frequency scales space but not the independent temporal coordinate', () => {
  const position = new THREE.Vector3(0.25, -0.5, 0.75);
  assert.deepEqual(sample(position, { frequency: 2, time: 0.37, octaves: 3 }),
    sample(position.clone().multiplyScalar(2), { frequency: 1, time: 0.37, octaves: 3 }));
  assert.deepEqual(sample(position, { octaves: 4, persistence: 0 }), sample(position, { octaves: 1 }));
  const module = new NoiseModule('test', { frequency: 1, octaves: 3 });
  const particle = new Particle({ position });
  const before = module.generateNoise(particle);
  module.frequency = 2;
  assert.notDeepEqual(module.generateNoise(particle), before, 'mutable settings invalidate precomputed coefficients');
});

test('4D kernel contributions vanish at rank boundaries instead of producing temporal jumps', () => {
  const position = new THREE.Vector3(59.30089735984802, -19.578580677509308, 21.855173379182816);
  const start = 0.3763769194483757;
  let previous = sample(position, { time: start }).noise4d;
  for (let i = 1; i <= 4; i++) {
    const value = sample(position, { time: start + i * 0.000025 }).noise4d;
    assert(Math.abs(value - previous) < 0.0005, 'temporal noise must remain continuous across a simplex boundary');
    previous = value;
  }
});
