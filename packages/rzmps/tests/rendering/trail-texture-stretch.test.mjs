import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Easing } from 'eaz';
import { Particle, TrailRenderer, TrailMode, TrailTextureMode } from '../../build/index.mjs';

test('texture stretching receives mode U and world arc distance without changing trail geometry', () => {
  const texture = new THREE.Texture();
  const trail = new TrailRenderer({ texture, mode: TrailMode.Ribbon });
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 10;
  const distances = [0, 0.2, 1, 3, 4, 4.8, 5];
  trail.particles = distances.map((x, index) => {
    const particle = new Particle({ position: new THREE.Vector3(x, 0, 0), lifetime: 10 });
    particle.startTime = index;
    return particle;
  });
  const rebuild = () => {
    trail.rebuildGeometry(camera);
    return distances.map((_, index) => trail.geometry.attributes.uv.getX(index * 2));
  };
  const close = (actual, expected) => actual.forEach((value, index) =>
    assert(Math.abs(value - expected[index]) < 1e-6, `${value} != ${expected[index]}`));

  try {
    close(rebuild(), distances.map(x => x / 5));
    const written = () => [...trail.geometry.attributes.position.array.slice(0, trail.renderedVertexCount * 3)];
    const positions = written();
    trail.textureStretch = TrailRenderer.TextureStretch.CapLength(1);
    close(rebuild(), [0, 0.1, 0.5, 0.5, 0.5, 0.9, 1]);
    assert.deepEqual(written(), positions);
    distances.forEach((_, index) => {
      assert.equal(trail.geometry.attributes.uv.getY(index * 2), 0);
      assert.equal(trail.geometry.attributes.uv.getY(index * 2 + 1), 1);
    });

    // Ordinary easing callbacks need only their first argument; mode and context remain independent.
    trail.textureStretch = Easing.polynomial(0.2).inOut;
    close(rebuild(), distances.map(x => Easing.polynomial(0.2).inOut(x / 5)));
    const inputs = [];
    trail.textureMode = TrailTextureMode.DistributePerSegment;
    trail.textureStretch = (x, worldX, length) => {
      inputs.push([x, worldX, length]);
      return x;
    };
    close(rebuild(), distances.map((_, index) => index / (distances.length - 1)));
    assert.deepEqual(inputs, distances.map((distance, index) => [index / (distances.length - 1), distance, 5]));
  } finally {
    trail.destroy();
    texture.dispose();
  }
});

test('world-space texture caps stay continuous on short and degenerate trails and export without closures', () => {
  const cap = TrailRenderer.TextureStretch.CapLength(1);
  assert.equal(cap(0, 0, 5), 0);
  assert.equal(cap(1, 5, 5), 1);
  assert.equal(cap(0.5, 2.5, 5), 0.5);
  assert.equal(cap(0.25, 0.125, 0.5), 0.25);
  assert.equal(cap(0, 0, 0), 0.5);
  assert.equal(TrailRenderer.TextureStretch.CapLength(0)(0.25, 1, 4), 0.5);
  assert(Math.abs(cap(0, 1 - 1e-8, 5) - cap(0, 1 + 1e-8, 5)) < 1e-8);
  const restored = new Function('TrailRenderer', `return (${cap.toString()})`)(TrailRenderer);
  for (const x of [0, 0.1, 0.5, 0.9, 1]) assert.equal(restored(x, 5 * x, 5), cap(x, 5 * x, 5));
  // Negative and NaN caps clamp to zero; an infinite cap is limited to half the trail.
  for (const invalid of [-1, NaN]) assert.equal(TrailRenderer.TextureStretch.CapLength(invalid)(0.25, 1, 4), 0.5);
  assert.equal(TrailRenderer.TextureStretch.CapLength(Infinity)(0.25, 1, 4), 0.25);
});

test('ribbon vertex distance filters each strand while retaining both endpoints and updating live', () => {
  const texture = new THREE.Texture();
  const trail = new TrailRenderer({ texture, mode: TrailMode.Ribbon, minimumVertexDistance: 0.5 });
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 10;
  const distances = [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4];
  trail.particles = distances.map((x, index) => {
    const particle = new Particle({ position: new THREE.Vector3(x, 0, 0), lifetime: 10 });
    particle.startTime = index;
    return particle;
  });
  const positions = () => trail.getRibbonPaths()[0].map(point => point.position.x);
  try {
    assert.deepEqual(positions(), [0, 0.6, 1.2, 1.4]);
    trail.rebuildGeometry(camera);
    assert.equal(trail.renderedVertexCount, 8);
    trail.minimumVertexDistance = 10;
    assert.deepEqual(positions(), [0, 1.4]);
    trail.rebuildGeometry(camera);
    assert.equal(trail.renderedVertexCount, 4);
    trail.minimumVertexDistance = 0;
    assert.deepEqual(positions(), distances);
    trail.rebuildGeometry(camera);
    assert.equal(trail.renderedVertexCount, distances.length * 2);
  } finally {
    trail.destroy();
    texture.dispose();
  }
});
