import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as THREE from 'three';
import { DecalRenderer, Particle, ParticleSystem } from '../../build/index.mjs';

function fixture(options = {}, geometry = new THREE.PlaneGeometry(20, 20)) {
  const renderer = new DecalRenderer(new THREE.MeshBasicMaterial(), {
    rateOverDistance: 2,
    maxDistance: 10,
    size: 0.1,
    depth: 0.1,
    offset: 0,
    inheritMaterial: false,
    ...options,
  });
  const system = new ParticleSystem({ emitters: [], renderers: [renderer] });
  const receiver = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  receiver.rotation.x = -Math.PI / 2;
  const scene = new THREE.Scene();
  scene.add(receiver, system);
  scene.updateMatrixWorld(true);
  after(() => {
    system.destroy();
    geometry.dispose();
    receiver.material.dispose();
  });
  return {
    renderer,
    receiver,
    system,
    scene,
    visit(x, z = 0) {
      scene.updateMatrixWorld(true);
      system._notifySpawn(new Particle({ position: new THREE.Vector3(x, 3, z), lifetime: 10 }));
    },
    positions: () => renderer.decals.map(decal => receiver.localToWorld(decal.position.clone())),
  };
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b}`);
const xs = f => f.positions().map(point => Math.round(point.x * 1e6) / 1e6);

test('resetting distance emission starts a separate stroke without interpolating across a miss', () => {
  const f = fixture();
  f.visit(0);
  f.visit(1);
  f.renderer.resetDistanceEmission();
  f.visit(5);
  f.visit(6);
  assert.deepEqual(xs(f), [0, 0.5, 1, 5, 5.5, 6]);
});

test('distance emission accumulates short candidates and fills a long jump in insertion order', () => {
  const f = fixture();
  f.visit(0);
  for (const x of [0.1, 0.2, 0.3, 0.4]) f.visit(x);
  assert.equal(f.renderer.count, 1);
  f.visit(1.6);
  assert.deepEqual(xs(f), [0, 0.5, 1, 1.5]);
  f.visit(1.6);
  assert.equal(f.renderer.count, 4, 'stationary candidates add no distance credit');
});

test('distance credit follows the traveled path rather than displacement from the last decal', () => {
  const f = fixture();
  f.visit(0);
  f.visit(0.3);
  f.visit(0.3, 0.3);
  assert.equal(f.renderer.count, 2);
  const last = f.positions().at(-1);
  near(last.x, 0.3);
  near(last.z, 0.2);
});

test('straight-path placement is independent of candidate frequency and particle identity', () => {
  const jump = fixture({ rateOverDistance: 4 }),
    steps = fixture({ rateOverDistance: 4 });
  jump.visit(0);
  jump.visit(2);
  for (let i = 0; i <= 100; i++) steps.visit(i / 50);
  assert.deepEqual(xs(jump), xs(steps));
  assert.equal(jump.renderer.count, 9);
});

test('receiver motion does not emit marks when the candidate stays at the same receiver-local point', () => {
  const f = fixture();
  f.visit(0);
  f.receiver.position.x = 3;
  f.visit(3);
  assert.equal(f.renderer.count, 1);
  f.receiver.scale.x = 2;
  f.visit(3.5);
  assert.equal(f.renderer.count, 2);
  near(f.positions()[0].x, 3);
  near(f.positions()[1].x, 3.5);
});

test('distance rate measures world units when the particle system is transformed', () => {
  const f = fixture();
  f.system.position.x = 3;
  f.system.scale.x = 2;
  f.visit(0); f.visit(0.3);
  assert.deepEqual(xs(f), [3, 3.5]);
});

test('clear, rate changes and receiver switches start fresh paths; minDistance remains independent', () => {
  const f = fixture({ minDistance: 0.6 });
  f.visit(0);
  f.visit(2);
  assert.deepEqual(xs(f), [0, 1, 2]);
  f.renderer.clear();
  f.visit(0.2);
  assert.equal(f.renderer.count, 1);
  f.renderer.rateOverDistance = 4;
  f.visit(2);
  assert.equal(f.renderer.count, 2);
  f.renderer.rateOverDistance = 0;
  f.visit(4);
  f.visit(6);
  assert.equal(f.renderer.count, 4);
  // Invalid rates clamp to zero, which disables distance-based placement.
  for (const rate of [-1, Infinity, NaN]) {
    f.renderer.rateOverDistance = rate;
    assert.equal(f.renderer.rateOverDistance, 0);
  }
  f.renderer.minDistance = -5;
  assert.equal(f.renderer.minDistance, -1);
  f.renderer.minDistance = NaN;
  assert.equal(f.renderer.minDistance, -1);

  const other = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial());
  other.rotation.x = -Math.PI / 2;
  other.position.x = 30;
  f.scene.add(other);
  after(() => {
    other.geometry.dispose();
    other.material.dispose();
  });
  f.renderer.rateOverDistance = 2;
  f.visit(30);
  assert.equal(f.renderer.decals.at(-1).receiver, other);
  f.visit(0.9);
  assert.equal(f.renderer.decals.at(-1).receiver, f.receiver);
});

test('interpolated placements run callbacks and expose the preceding newly placed mark', () => {
  const pairs = [],
    f = fixture({
      onSpawn: (_hit, _source, parameters) => (parameters.position.x === 1 ? false : parameters),
      warp: (particle, ray, hit) => {
        const last = f.renderer.decals.at(-1);
        const from = last ? f.receiver.localToWorld(last.position.clone()) : hit.point;
        pairs.push([from.x, hit.point.x]);
        return DecalRenderer.Warp.FromPoints(from, hit.point, 4, 2, 0)(particle, ray, hit);
      },
    });
  f.visit(0);
  f.visit(2);
  assert.deepEqual(xs(f), [0, 0.5, 1.5, 2]);
  assert.deepEqual(pairs, [
    [0, 0],
    [0, 0.5],
    [0.5, 1.5],
    [1.5, 2],
  ]);
  f.renderer.decals[0].age = 0;
  f.renderer.decals[0].lifetime = 20;
  f.visit(2.5);
  assert.deepEqual(pairs.at(-1), [2, 2.5], 'reheating an older mark cannot redirect a new placement');
});

test('interpolation reprojects curved receivers instead of registering sources inside their chord', () => {
  const f = fixture({ rateOverDistance: 5, emissionTags: ['path'] }, new THREE.SphereGeometry(1, 64, 32));
  f.visit(0);
  f.visit(0.8);
  assert.ok(f.renderer.count >= 5);
  for (const decal of f.renderer.decals) {
    const point = f.receiver.localToWorld(decal.position.clone());
    assert.ok(point.length() > 0.99 && point.length() < 1.001);
    const emitted = new THREE.Vector3()
      .setFromMatrixPosition(decal.emissionTransform)
      .applyMatrix4(f.receiver.matrixWorld);
    near(point.distanceTo(emitted), 0);
  }
});

test('missing receiver surface skips interpolated placements rather than spanning a hole', () => {
  const left = new THREE.PlaneGeometry(1, 2).toNonIndexed().translate(-1.5, 0, 0);
  const right = new THREE.PlaneGeometry(1, 2).toNonIndexed().translate(1.5, 0, 0);
  const geometry = new THREE.BufferGeometry();
  for (const key of ['position', 'normal', 'uv']) {
    const a = left.getAttribute(key),
      b = right.getAttribute(key);
    const values = new Float32Array(a.array.length + b.array.length);
    values.set(a.array);
    values.set(b.array, a.array.length);
    geometry.setAttribute(key, new THREE.BufferAttribute(values, a.itemSize));
  }
  left.dispose();
  right.dispose();
  const f = fixture({}, geometry);
  f.visit(-1.5);
  f.visit(1.5);
  assert.ok(f.renderer.count >= 2);
  assert.ok(xs(f).every(x => x <= -1 || x >= 1));
});

