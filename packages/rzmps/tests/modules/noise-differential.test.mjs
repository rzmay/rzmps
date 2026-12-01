import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { NoiseModule, Particle, TransformByNoise, ParticleSystem,
  generateParticleNoiseVector as vector, generateParticleNoiseDerivative as derivative,
  generateParticleCurlNoise as curl, generateParticleBitangentNoise as bitangent } from '../../build/index.mjs';

const settings = { frequency: 1.25, octaves: 2, lacunarity: 2, persistence: 0.5,
  time: 0.37, offset: new THREE.Vector3(0.3, -0.4, 0.1) };
const epsilon = 0.001;
const scalar = (point, time) => {
  const values = new NoiseModule('test', { ...settings, time: time ?? 0 })
    .generateNoise(new Particle({ position: point }));
  return time === null ? values.noise : values.noise4d;
};
const finite = (fn, point, axis) => {
  const a = point.clone(), b = point.clone();
  a.setComponent(axis, a.getComponent(axis) + epsilon);
  b.setComponent(axis, b.getComponent(axis) - epsilon);
  return (fn(a) - fn(b)) / (2 * epsilon);
};

test('analytic derivatives include world-space octave frequency and preserve scalar values', () => {
  for (const time of [null, 0, 0.37, 2.1]) for (let i = 0; i < 12; i++) {
    const p = new THREE.Vector3(i * 0.137 - 0.6, -0.31 + i * 0.023, 0.9 - i * 0.03);
    const d = derivative(p, settings, time);
    assert(Math.abs(d.value - scalar(p, time)) < 1e-6);
    assert(Math.abs(vector(p, settings, time).x - d.value) < 1e-6);
    for (let axis = 0; axis < 3; axis++) {
      assert(Math.abs(d.gradient.getComponent(axis) - finite(q => scalar(q, time), p, axis)) < 0.003);
    }
  }
});

test('curl and bitangent are divergence-free without vector normalization', () => {
  for (const fn of [curl, bitangent]) for (const time of [null, 0.37]) for (let i = 0; i < 16; i++) {
    const p = new THREE.Vector3(0.2 + i * 0.11, -0.7 + i * 0.03, 1.1 - i * 0.07);
    const terms = [0, 1, 2].map(axis => finite(q => fn(q, settings, time).getComponent(axis), p, axis));
    const divergence = terms.reduce((a, b) => a + b, 0);
    assert(Math.abs(divergence) / (1 + terms.reduce((sum, value) => sum + Math.abs(value), 0)) < 0.01,
      `${fn.name}: divergence=${divergence}`);
  }
});

test('vector channels remain decorrelated and normalized in both static and evolving fields', () => {
  let seed = 4356;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };
  const count = 20000, config = { ...settings, octaves: 1, offset: new THREE.Vector3() };
  for (const time of [null, 0.37]) {
    const sum = [0, 0, 0], square = [0, 0, 0], cross = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const value = vector(new THREE.Vector3(random() * 64, random() * 64, random() * 64), config, time);
      const values = value.toArray();
      assert(values.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
      for (let axis = 0; axis < 3; axis++) { sum[axis] += values[axis]; square[axis] += values[axis] ** 2; }
      cross[0] += value.x * value.y; cross[1] += value.x * value.z; cross[2] += value.y * value.z;
    }
    for (let axis = 0; axis < 3; axis++) {
      const mean = sum[axis] / count, variance = square[axis] / count - mean * mean;
      assert(Math.abs(mean - 0.5) < 0.03 && variance > 0.01 && variance < 0.08);
    }
    for (const [pair, [a, b]] of [[0, [0, 1]], [1, [0, 2]], [2, [1, 2]]]) {
      const covariance = cross[pair] / count - sum[a] * sum[b] / count ** 2;
      const denominator = Math.sqrt((square[a] / count - (sum[a] / count) ** 2)
        * (square[b] / count - (sum[b] / count) ** 2));
      assert(Math.abs(covariance / denominator) < 0.06, `channel correlation=${covariance / denominator}`);
    }
  }
});

test('vector modifier avoids unused scalar samples and preserves filtering/integration', () => {
  const system = new ParticleSystem({ emitters: [], renderers: [] });
  const module = new TransformByNoise({ strength: 1, scrollSpeed: 0, condition: () => true });
  module.generateNoise = () => { throw Error('Unused scalar field sampled'); };
  const particle = new Particle({ position: new THREE.Vector3(0.2, -0.3, 0.7) });
  module.modify([particle], 0.25, { system, deltaTime: 0.25, events: [] });
  assert(particle.velocity.length() > 0);
  const expected = vector(particle.position, module).multiplyScalar(2).addScalar(-1).multiplyScalar(0.25);
  assert(particle.velocity.distanceTo(expected) < 1e-12);
  system.destroy();
});


test('curl and bitangent use the expected right-handed derivatives, and vector time does not loop', () => {
  const point = new THREE.Vector3(0.2, -0.7, 1.1), time = 0.37;
  const jacobian = [0, 1, 2].map(channel => [0, 1, 2].map(axis =>
    finite(p => vector(p, settings, time).getComponent(channel), point, axis)));
  const expected = new THREE.Vector3(jacobian[2][1] - jacobian[1][2],
    jacobian[0][2] - jacobian[2][0], jacobian[1][0] - jacobian[0][1]);
  assert(curl(point, settings, time).distanceTo(expected) < 0.005);

  const single = { ...settings, octaves: 1 };
  const gradients = [0, 1].map(channel => new THREE.Vector3(...[0, 1, 2].map(axis =>
    finite(p => vector(p, single, time).getComponent(channel), point, axis))));
  assert(bitangent(point, single, time).distanceTo(gradients[0].cross(gradients[1])) < 0.005);
  const current = vector(point, settings, time);
  assert(current.distanceTo(vector(point, settings, time + 0.0001)) < 0.002);
  assert(current.distanceTo(vector(point, settings, time + 289)) > 0.05);
});
