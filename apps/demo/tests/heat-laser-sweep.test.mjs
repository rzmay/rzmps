import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import path from 'node:path';
import * as THREE from 'three';
import { createServer } from 'vite';

// Load the actual preset through Vite for its asset imports, without a browser or factory setup.
const demo = path.resolve(import.meta.dirname, '..');
const server = await createServer({
  root: demo,
  configFile: path.join(demo, 'vite.config.mjs'),
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
});
after(() => server.close());
const { createHeatLaserSweep } = await server.ssrLoadModule(
  '/@fs' + path.resolve(demo, '../../examples/presets/heatLaser.js'),
);
const { decalWarps: Warp, sampleDecalWarp } = await server.ssrLoadModule(
  '/@fs' + path.resolve(demo, '../../packages/rzmps/src/rendering/decals/decalWarp.utils.ts'),
);

test('beam trimming remembers the latest contact and expires after a gap or disable', () => {
  const sweep = createHeatLaserSweep(),
    receiver = new THREE.Object3D();
  const point = new THREE.Vector3(1, 2, 3);
  sweep.contact({ object: receiver, point });
  point.set(9, 9, 9);
  assert.deepEqual(sweep.to.toArray(), [1, 2, 3]);
  assert.equal(sweep.receiver, receiver);
  sweep.advance(0.11);
  assert.ok(sweep.age > 0.1);
  sweep.advance(0, false);
  assert.equal(sweep.receiver, undefined);
  assert.equal(sweep.age, Infinity);
  sweep.contact({ object: receiver, point });
  assert.equal(sweep.age, 0);
  sweep.reset();
  assert.equal(sweep.receiver, undefined);
});

function transformedCovariance(matrix, covariance) {
  const m = matrix.elements,
    { xx, yy, xy } = covariance;
  const a = m[0],
    b = m[3],
    c = m[1],
    d = m[4];
  return {
    xx: a * a * xx + 2 * a * b * xy + b * b * yy,
    yy: c * c * xx + 2 * c * d * xy + d * d * yy,
    xy: a * c * xx + (a * d + b * c) * xy + b * d * yy,
  };
}

function principalAngle({ xx, yy, xy }) {
  return Math.atan2(2 * xy, xx - yy) / 2;
}

function scorchTransform(from, to, roll) {
  const particle = { rotation: new THREE.Vector3() };
  const receiver = new THREE.Object3D();
  receiver.updateMatrixWorld(true);
  const hit = { object: receiver, point: to, face: { normal: new THREE.Vector3(0, 0, 1) } };
  const matrix = sampleDecalWarp(
    Warp.FromPoints(from, to, 4, 1.1),
    particle,
    new THREE.Ray(),
    hit,
    undefined,
    roll,
    new THREE.Vector3(1.15, 1.15, 1),
  );
  // Bring projector UVs back into the unrolled surface frame for the direction comparison.
  return new THREE.Matrix3()
    .set(Math.cos(roll), -Math.sin(roll), 0, Math.sin(roll), Math.cos(roll), 0, 0, 0, 1)
    .multiply(matrix);
}

test('scorch deformation follows an arc independently of random texture roll', () => {
  for (let step = 1; step <= 36; step++) {
    const from = new THREE.Vector3(20 * Math.cos((step - 1) / 6), 20 * Math.sin((step - 1) / 6), 0);
    const to = new THREE.Vector3(20 * Math.cos(step / 6), 20 * Math.sin(step / 6), 0);
    const direction = Math.atan2(to.y - from.y, to.x - from.x);
    for (const roll of [0, 0.4, 1.2, 2.7, 4.1, 5.8]) {
      const covariance = transformedCovariance(scorchTransform(from, to, roll), { xx: 1, yy: 1, xy: 0 });
      assert.ok(
        Math.abs(Math.cos(principalAngle(covariance) - direction)) > 0.999999,
        'the stretch axis must not swap with its perpendicular as the arc or base roll changes',
      );
    }
  }
});
