import assert from 'node:assert/strict';
import * as THREE from 'three';
import { EmissionShape, EmissionSource } from '../../build/index.mjs';

// Points are returned in the shape's parent space, whatever transforms the shape and its ancestors carry.
const geometry = new THREE.BoxGeometry(1, 2, 3);
const shape = new EmissionShape({ geometry, source: EmissionSource.Vertices });
shape.position.set(1, -2, 0.5);
shape.rotation.set(0.3, -0.7, 1.1);
shape.scale.set(2, 0.5, 1.5);
const parent = new THREE.Group();
parent.position.set(-3, 4, 2);
parent.rotation.set(0.9, 0.2, -0.4);
parent.scale.set(1.5, 1.5, 0.75);
new THREE.Group().add(parent);
parent.add(shape);

const positions = geometry.getAttribute('position');
const normals = geometry.getAttribute('normal');
const expected = index => {
  shape.updateWorldMatrix(true, false);
  const world = new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(shape.matrixWorld);
  return parent.worldToLocal(world);
};
shape.updateMatrix();
const normalMatrix = new THREE.Matrix3().getNormalMatrix(shape.matrix);
shape.computeVertexNormals();
const expectedNormal = index =>
  new THREE.Vector3().fromBufferAttribute(normals, index).applyNormalMatrix(normalMatrix).normalize();
// Box corners repeat with different face normals, so a sample must match some vertex in both attributes.
for (let sample = 0; sample < 64; sample += 1) {
  const { position, normal } = shape.getPoint();
  const match = Array.from({ length: positions.count }, (_, i) => i).some(i =>
    expected(i).distanceTo(position) < 1e-5 && expectedNormal(i).distanceTo(normal) < 1e-5);
  assert.ok(match, `sample ${sample} is not a transformed vertex with its normal`);
}

// Moving the shape after sampling is reflected in the next point.
shape.position.x += 10;
const moved = shape.getPoint().position;
assert.ok(Array.from({ length: positions.count }, (_, i) => expected(i)).some(point => point.distanceTo(moved) < 1e-5));

console.log('emission shape transform tests passed');
