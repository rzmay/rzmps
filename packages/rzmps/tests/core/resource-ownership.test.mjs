import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  EmissionShape, Emitter, ParticleForceField, ParticleSystem, SpatialEffect, SpatialShape,
} from '../../build/index.mjs';

const watch = resource => {
  const state = { disposed: 0 };
  resource.addEventListener('dispose', () => { state.disposed += 1; });
  return state;
};
const system = source => new ParticleSystem({ renderers: [], gpuProcessing: false,
  emitters: new Emitter({ source, rate: 10 }) });

test('systems release factory and default shape geometry, never geometry passed in', () => {
  const factory = EmissionShape.Box({}, 1, 2, 3);
  const fallback = new EmissionShape();
  const external = new THREE.SphereGeometry();
  const passed = new EmissionShape({ geometry: external });
  const transferred = new EmissionShape({ geometry: new THREE.SphereGeometry(), ownsGeometry: true });
  const kept = EmissionShape.Sphere({ ownsGeometry: false });
  const states = [factory, fallback, passed, transferred, kept].map(shape => watch(shape.geometry));
  for (const shape of [factory, fallback, passed, transferred, kept]) {
    const owner = system(shape);
    owner.advanceFrames(2, 0.1);
    owner.destroy();
  }
  assert.deepEqual(states.map(state => state.disposed), [1, 1, 0, 1, 0]);
  assert(passed.getPoint().position.length() <= 1 + 1e-6, 'external geometry remains usable');
});

test('repeated create and destroy with shared external resources leaves them intact', () => {
  const geometry = new THREE.TorusGeometry(1, 0.3, 8, 16);
  const state = watch(geometry);
  for (let cycle = 0; cycle < 20; cycle += 1) {
    const owner = system(new EmissionShape({ geometry }));
    owner.advanceFrames(3, 0.1);
    assert(owner.particles.length > 0);
    owner.destroy();
  }
  assert.equal(state.disposed, 0);
  // A library shape shared by two emitters stays usable for CPU sampling after one system is destroyed.
  const shared = EmissionShape.Sphere();
  const [a, b] = [system(shared), system(shared)];
  a.advanceFrames(2, 0.1);
  a.destroy();
  b.advanceFrames(5, 0.1);
  assert(b.particles.length > 0);
  b.destroy();
});

test('spatial effects release owned geometry when disposed by the application', () => {
  const shaped = new ParticleForceField({ gravity: 1, ...SpatialShape.Sphere(1) });
  const factory = SpatialEffect.Box(() => {}, {}, 1, 1, 1);
  const fallback = new ParticleForceField({ gravity: 1 });
  const external = new THREE.BoxGeometry();
  const passed = new SpatialEffect(() => {}, { geometry: external });
  const transferred = new SpatialEffect(() => {}, { geometry: new THREE.BoxGeometry(), ownsGeometry: true });
  const effects = [shaped, factory, fallback, passed, transferred];
  const states = effects.map(effect => watch(effect.geometry));
  // Systems never dispose effects: they are application scene objects.
  const owner = new ParticleSystem({ renderers: [], gpuProcessing: false, emitters: [], spatialEffects: effects });
  owner.destroy();
  assert.deepEqual(states.map(state => state.disposed), [0, 0, 0, 0, 0]);
  effects.forEach(effect => effect.dispose());
  assert.deepEqual(states.map(state => state.disposed), [1, 1, 1, 0, 1]);
  assert.equal(passed.geometry, undefined);
});
// Renderer-loaded textures need a DOM; apps/demo/tests/rendering/webgl-prepare.browser.test.mjs covers them.
