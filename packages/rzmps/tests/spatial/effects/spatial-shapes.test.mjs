import assert from 'node:assert/strict';
import test from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import * as THREE from 'three';
import {
  Particle, ParticleForceField, ParticleSystem, SpatialEffect, SpatialEffectHelper, SpatialShape,
} from '../../../build/index.mjs';

const system = () => new ParticleSystem({ emitters: [], renderers: [], gpuProcessing: false, gravityModifier: 0 });
const particleAt = (x, y, z, id = `p:${x}:${y}:${z}`) => {
  const particle = new Particle({ lifetime: 1e9, position: new THREE.Vector3(x, y, z) });
  particle.id = id;
  return particle;
};
// Deterministic points spread across [-extent, extent]^3.
const points = (count, extent) => Array.from({ length: count }, (_, i) =>
  new THREE.Vector3(Math.sin(i * 12.9898), Math.sin(i * 78.233), Math.sin(i * 37.719)).multiplyScalar(extent));

test('analytic shapes report exact signed distances with bounding geometry', () => {
  const sphere = SpatialShape.Sphere(2);
  assert.equal(sphere.signedDistance(new THREE.Vector3(0, 3, 0)), 1);
  assert.equal(sphere.signedDistance(new THREE.Vector3()), -2);
  const box = SpatialShape.Box(new THREE.Vector3(2, 4, 6));
  assert.equal(box.signedDistance(new THREE.Vector3(0, 0, 0)), -1);
  assert.equal(box.signedDistance(new THREE.Vector3(4, 0, 0)), 3);
  assert(Math.abs(box.signedDistance(new THREE.Vector3(4, 6, 0)) - Math.hypot(3, 4)) < 1e-12);
  const capsule = SpatialShape.Capsule(0.5, 2);
  assert.equal(capsule.signedDistance(new THREE.Vector3(0, 2, 0)), 0.5);
  assert.equal(capsule.signedDistance(new THREE.Vector3(1, 0.5, 0)), 0.5);
  capsule.geometry.computeBoundingBox();
  assert(capsule.geometry.boundingBox.max.distanceTo(new THREE.Vector3(0.5, 1.5, 0.5)) < 1e-6);
  assert.equal(SpatialShape.Box(-1).signedDistance(new THREE.Vector3(1, 0, 0)), 1, 'negative sizes clamp to zero');
});

test('an analytic distance on an existing factory replaces every geometry query', () => {
  const owner = system();
  // The consumer pattern: keep the sphere factory for bounds and helpers, supply the exact distance.
  const field = ParticleForceField.Sphere({ gravity: 1, radialFalloff: true, feather: 0.5,
    signedDistance: position => position.length() - 1 }, 1, 8, 6);
  field.updateMatrixWorld(true);
  let bvhBuilt = false;
  Object.defineProperty(field, '_bvh', { get: () => undefined, set: value => { bvhBuilt ||= value !== undefined; } });
  const inside = particleAt(0.25, 0, 0);
  assert(Math.abs(field.getForce(inside, owner).length() - 0.75) < 1e-12, 'exact falloff (1 - r) inside');
  assert.deepEqual(field.getForce(particleAt(1.25, 0, 0), owner).toArray(), [0, 0, 0], 'no falloff depth outside');
  const feathered = ParticleForceField.Sphere({ gravity: 1, feather: 0.5,
    signedDistance: position => position.length() - 1 }, 1, 8, 6);
  feathered.updateMatrixWorld(true);
  assert(Math.abs(feathered.getForce(particleAt(1.25, 0, 0), owner).length() - 0.5) < 1e-12, 'feather from distance');
  field.modify([inside], 1 / 60, owner);
  assert.equal(bvhBuilt, false, 'no BVH is built');
  // Geometry still supplies bounds for culling.
  assert.deepEqual(field.getWorldBounds().max.toArray().map(v => Number(v.toFixed(3))), [1.5, 1.5, 1.5]);
  owner.destroy();
});

test('precedence: a boolean test decides acceptance, the signed distance still drives falloff', () => {
  const owner = system();
  const field = new ParticleForceField({ gravity: 1, radialFalloff: true, test: particle => particle.position.y >= 0,
    signedDistance: position => position.length() - 1 });
  field.updateMatrixWorld(true);
  assert.deepEqual(field.getForce(particleAt(0.5, -0.1, 0), owner).toArray(), [0, 0, 0], 'rejected by the test');
  const accepted = field.getForce(particleAt(0, 0.5, 0), owner);
  assert(Math.abs(accepted.length() - 0.5) < 1e-12, 'full strength scaled by the distance falloff');
  owner.destroy();
});

test('a signed distance without geometry or bounds is unbounded and never culled', () => {
  const effect = new SpatialEffect(() => {}, { signedDistance: position => position.y });
  assert.equal(effect.getWorldBounds().max.x, Infinity);
  const bounded = new SpatialEffect(() => {}, { signedDistance: position => position.y,
    bounds: new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 0, 1)) });
  bounded.position.x = 2;
  assert(bounded.getWorldBounds().max.distanceTo(new THREE.Vector3(3, 0, 1)) < 1e-9);
});

test('shape effects match equivalent geometry away from the tessellated surface', () => {
  const owner = system();
  const shaped = new SpatialEffect(() => {}, SpatialShape.Sphere(1));
  const meshed = SpatialEffect.Sphere(() => {}, {}, 1, 64, 32);
  for (const effect of [shaped, meshed]) {
    effect.position.set(0.5, 0, -0.25);
    effect.updateMatrixWorld(true);
  }
  let compared = 0;
  for (const point of points(500, 1.6)) {
    if (Math.abs(point.distanceTo(shaped.position) - 1) < 0.02) continue;
    const particle = particleAt(point.x, point.y, point.z);
    assert.equal(shaped.test(particle, owner), meshed.test(particle, owner), `containment at ${point.toArray()}`);
    compared += 1;
  }
  assert(compared > 400);
  // Bounds come from the shape's geometry.
  assert(shaped.getWorldBounds().max.distanceTo(new THREE.Vector3(1.5, 1, 0.75)) < 1e-6);
  owner.destroy();
});

test('shape feathering follows the signed distance outside the volume', () => {
  const effect = new SpatialEffect(() => {}, { feather: 1, ...SpatialShape.Box(2) });
  effect.updateMatrixWorld(true);
  assert.equal(effect.getFeather(new THREE.Vector3(0.5, 0, 0)), 1);
  assert(Math.abs(effect.getFeather(new THREE.Vector3(1.25, 0, 0)) - 0.75) < 1e-12);
  assert.equal(effect.getFeather(new THREE.Vector3(2.5, 0, 0)), 0);
  const inverted = new SpatialEffect(() => {}, { inverted: true, ...SpatialShape.Box(2) });
  inverted.updateMatrixWorld(true);
  assert.equal(inverted.getFeather(new THREE.Vector3()), 0);
  assert.equal(inverted.getFeather(new THREE.Vector3(3, 0, 0)), 1);
});

test('moving effects invalidate the cached transform', () => {
  const owner = system();
  const effect = new SpatialEffect(() => {}, SpatialShape.Sphere(0.5));
  const particle = particleAt(2, 0, 0);
  effect.updateMatrixWorld(true);
  assert.equal(effect.test(particle, owner), false);
  effect.position.x = 2;
  effect.updateMatrixWorld(true);
  assert.equal(effect.test(particle, owner), true);
  owner.destroy();
});

test('getForce queries without applying; the field applies multiplier, mass and delta time itself', () => {
  const owner = system();
  const field = new ParticleForceField({ gravity: 2, multiplier: 3, ...SpatialShape.Sphere(2) });
  field.updateMatrixWorld(true);
  const particle = particleAt(1, 0, 0);
  particle.mass = 2;
  const target = new THREE.Vector3();
  assert.equal(field.getForce(particle, owner, target), target, 'an explicit target is reused');
  assert(target.distanceTo(new THREE.Vector3(-2, 0, 0)) < 1e-12);
  assert.deepEqual(particle.velocity.toArray(), [0, 0, 0], 'getForce leaves the particle unchanged');
  field.modify([particle], 0.5, owner);
  assert(particle.velocity.distanceTo(new THREE.Vector3(-2 * 3 * 0.5 / 2, 0, 0)) < 1e-12);
  assert.deepEqual(field.getForce(particleAt(5, 0, 0), owner).toArray(), [0, 0, 0], 'outside the volume');
  owner.destroy();
});

test('random force ranges are sampled once per particle, as on the GPU', () => {
  const owner = system();
  const field = new ParticleForceField({ gravity: [1, 3], ...SpatialShape.Sphere(2) });
  field.updateMatrixWorld(true);
  const first = particleAt(1, 0, 0, 'first'), second = particleAt(1, 0, 0, 'second');
  const a = field.getForce(first, owner).length();
  assert.equal(field.getForce(first, owner).length(), a, 'stable across evaluations');
  assert(a >= 1 && a <= 3);
  assert.notEqual(field.getForce(second, owner).length(), a, 'independent between particles');
  owner.destroy();
});

test('radial falloff reuses the volume test and matches the exact mesh depth on simple geometry', () => {
  const owner = system();
  const shaped = new ParticleForceField({ gravity: 1, radialFalloff: true, ...SpatialShape.Sphere(1) });
  const meshed = ParticleForceField.Sphere({ gravity: 1, radialFalloff: true }, 1, 64, 32);
  for (const field of [shaped, meshed]) field.updateMatrixWorld(true);
  for (const radius of [0.1, 0.4, 0.7]) {
    const particle = particleAt(radius, 0, 0);
    // At distance r the depth is 1 - r, so falloff is 1 - r and gravity has unit magnitude.
    assert(Math.abs(shaped.getForce(particle, owner).length() - (1 - radius)) < 1e-9);
    assert(Math.abs(meshed.getForce(particle, owner).length() - (1 - radius)) < 0.06, `mesh falloff at ${radius}`);
  }
  owner.destroy();
});

test('helpers draw a shape from its bounding geometry', () => {
  const effect = new SpatialEffect(() => {}, { feather: 0.5, ...SpatialShape.Capsule(0.5, 1) });
  const helper = new SpatialEffectHelper(effect);
  assert.equal(helper.children.length, 2, 'shape and feather outlines');
  helper.dispose?.();
});

test('shape effects modify populations without per-particle allocation', () => {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const owner = system();
  const field = new ParticleForceField({ gravity: 2, drag: 0.1, radialFalloff: true, ...SpatialShape.Sphere(1) });
  field.updateMatrixWorld(true);
  const particles = points(5000, 0.8).map((point, i) => particleAt(point.x, point.y, point.z, `a${i}`));
  field.modify(particles, 1 / 60, owner);
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let frame = 0; frame < 20; frame += 1) field.modify(particles, 1 / 60, owner);
  const perParticle = (process.memoryUsage().heapUsed - before) / (particles.length * 20);
  // The previous implementation allocated several vectors, quaternions and closures (over 260 bytes) per
  // particle. What remains is V8 boxing of numbers returned from non-inlined callbacks.
  assert(perParticle < 160, `${perParticle.toFixed(1)} bytes allocated per particle update`);
  owner.destroy();
});
