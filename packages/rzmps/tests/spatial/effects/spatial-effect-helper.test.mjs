import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ParticleForceField, ParticleForceFieldHelper, SpatialEffect, SpatialEffectHelper } from '../../../build/index.mjs';

// Wireframe vertices of each drawn surface, in the helper's local space.
const lines = helper => helper.children.filter(child => child.isLineSegments);
const radii = segments => {
  const position = segments.geometry.getAttribute('position');
  return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).length());
};
const sphere = radius => position => position.length() - radius;

// A signed distance without geometry is drawn at its zero surface, and its feather at the feather distance.
const effect = new SpatialEffect(() => {}, { signedDistance: sphere(2), feather: 0.5 });
const helper = new SpatialEffectHelper(effect, 0xffffff, { resolution: 24 });
const [shape, feather] = lines(helper);
assert.ok(shape && feather, 'draws the volume and feather surfaces');
const spacing = 2 * 2.5 / 24;
for (const radius of radii(shape)) assert.ok(Math.abs(radius - 2) < spacing, `surface vertex at ${radius}`);
for (const radius of radii(feather)) assert.ok(Math.abs(radius - 2.5) < spacing, `feather vertex at ${radius}`);

// Moving the effect reuses the sample; a new field function resamples it.
effect.position.set(3, 0, 0);
helper.update();
assert.equal(lines(helper)[0], shape, 'transform changes do not resample');
assert.ok(helper.position.equals(effect.position));
effect.signedDistance = sphere(1);
helper.update();
assert.notEqual(lines(helper)[0], shape);
for (const radius of radii(lines(helper)[0])) assert.ok(radius < 1.3);
helper.dispose();

// Tracing from the origin finds elongated volumes; a volume away from its origin needs bounds.
const capsule = new SpatialEffect(() => {}, {
  signedDistance: p => Math.hypot(p.x, p.y - THREE.MathUtils.clamp(p.y, -3, 3), p.z) - 0.5,
});
const capsuleHeight = new THREE.Box3().setFromObject(lines(new SpatialEffectHelper(capsule))[0]).getSize(new THREE.Vector3()).y;
assert.ok(Math.abs(capsuleHeight - 7) < 0.5, `capsule height ${capsuleHeight}`);
const offset = new SpatialEffect(() => {}, { signedDistance: p => p.distanceTo(new THREE.Vector3(5, 0, 0)) - 1 });
assert.equal(lines(new SpatialEffectHelper(offset)).length, 0, 'nothing to trace from outside the volume');
const offsetBounds = new THREE.Box3(new THREE.Vector3(4, -1, -1), new THREE.Vector3(6, 1, 1));
const offsetLines = lines(new SpatialEffectHelper(offset, 0xffffff, { bounds: offsetBounds }));
assert.equal(offsetLines.length, 1);
const center = new THREE.Box3().setFromObject(offsetLines[0]).getCenter(new THREE.Vector3());
assert.ok(center.distanceTo(new THREE.Vector3(5, 0, 0)) < 0.2);

// A force field defined only by a signed distance has no stand-in sphere, and its helper still samples arrows.
const field = new ParticleForceField({ signedDistance: sphere(3), signedDistanceGPU: p => p.length().sub(3),
  direction: new THREE.Vector3(0, 1, 0) });
assert.equal(field.geometry, undefined);
const fieldHelper = new ParticleForceFieldHelper(field);
assert.ok(fieldHelper.children.some(child => child.type === 'ArrowHelper'));
const fieldExtent = new THREE.Box3().setFromObject(lines(fieldHelper)[0]).getSize(new THREE.Vector3()).x;
assert.ok(Math.abs(fieldExtent - 6) < 0.5, `field surface width ${fieldExtent}`);

// Geometry still draws as before.
const box = SpatialEffect.Box(() => {}, {}, 2, 2, 2);
assert.equal(lines(new SpatialEffectHelper(box)).length, 1);

console.log('spatial effect helper tests passed');
