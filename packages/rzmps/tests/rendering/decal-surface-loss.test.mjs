import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as THREE from 'three';
import { DecalRenderer, Particle, ParticleSystem, SurfaceLossPolicy } from '../../build/index.mjs';

function fixture(options = {}, parentX = 0) {
  const material = new THREE.MeshBasicMaterial();
  const renderer = new DecalRenderer(material, {
    emissionTags: ['burn'],
    inheritMaterial: false,
    lifetime: 10,
    size: 0.3,
    offset: 0,
    ...options,
  });
  const system = new ParticleSystem({ emitters: [], renderers: [renderer] });
  const scene = new THREE.Scene(),
    parent = new THREE.Group();
  parent.position.x = parentX;
  const receiver = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial());
  receiver.rotation.x = -Math.PI / 2;
  parent.add(receiver);
  scene.add(parent, system);
  const backgrounds = [];
  const behind = (y = -1, visible = true) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial());
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    mesh.visible = visible;
    scene.add(mesh);
    backgrounds.push(mesh);
    return mesh;
  };
  scene.updateMatrixWorld(true);
  system._notifySpawn(new Particle({ position: new THREE.Vector3(parentX, 0.5, 0), lifetime: 10 }));
  const decal = renderer.decals[0],
    source = decal.source;
  after(() => {
    system.destroy();
    material.dispose();
    receiver.geometry.dispose();
    receiver.material.dispose();
    backgrounds.forEach(mesh => {
      mesh.geometry.dispose();
      mesh.material.dispose();
    });
  });
  return {
    renderer,
    system,
    receiver,
    parent,
    scene,
    decal,
    source,
    behind,
    update: dt => renderer.update([], system, dt),
  };
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b}`);

test('Destroy is the default and releases geometry, index entries and registered sources', () => {
  const f = fixture({ rateOverDistance: 2 });
  let disposed = 0;
  f.decal.geometry.addEventListener('dispose', () => disposed++);
  assert.equal(f.renderer.surfaceLossPolicy, SurfaceLossPolicy.Destroy);
  f.parent.removeFromParent();
  f.update(0);
  assert.equal(f.renderer.count, 0);
  assert.equal(f.source.alive, false);
  assert.equal(disposed, 1);
  assert.equal(f.renderer.queryDecals(f.receiver, new THREE.Vector3(), 1).length, 0);
  f.scene.add(f.parent);
  f.system._notifySpawn(new Particle({ position: new THREE.Vector3(0, 0.5, 0), lifetime: 10 }));
  assert.equal(f.renderer.count, 1, 'a returning receiver starts a fresh distance path');
});

test('None preserves legacy orphan behavior and ordinary lifetime expiry', () => {
  const f = fixture({ surfaceLossPolicy: SurfaceLossPolicy.None });
  f.receiver.removeFromParent();
  f.update(0.2);
  assert.equal(f.renderer.count, 1);
  assert.equal(f.source.alive, true);
  near(f.decal.age, 0.2);
  f.update(10);
  assert.equal(f.renderer.count, 0);
  assert.equal(f.source.alive, false);
});

test('hidden or reparented receivers still in the scene are not lost', () => {
  const f = fixture();
  f.receiver.visible = false;
  f.update(0.1);
  assert.equal(f.renderer.count, 1);
  f.scene.add(f.receiver);
  f.update(0.1);
  assert.equal(f.renderer.count, 1);
});

test('Reproject preserves mark/source identity, age, appearance, warp and custom metadata', () => {
  let callbacks = 0;
  const f = fixture({
    surfaceLossPolicy: SurfaceLossPolicy.Reproject,
    inheritMaterial: true,
    rotation: 0.4,
    warp: DecalRenderer.Warp.Scale(new THREE.Vector2(1.5, 1)),
    onSpawn: () => {
      callbacks++;
    },
  });
  const back = f.behind();
  f.source.update({ metadata: { ...f.source.metadata, heat: 0.6 } });
  f.update(0.2);
  const oldGeometry = f.decal.geometry;
  const attributes = Object.keys(oldGeometry.attributes);
  const coefficients = Array.from(oldGeometry.getAttribute('decalWarp0').array.slice(0, 4));
  f.receiver.removeFromParent();
  f.update(0.3);
  assert.equal(f.renderer.count, 1);
  assert.equal(f.renderer.decals[0], f.decal);
  assert.equal(f.decal.receiver, back);
  assert.equal(f.decal.source, f.source);
  assert.equal(f.source.alive, true);
  near(f.decal.age, 0.5);
  near(f.source.age, 0.5);
  assert.equal(callbacks, 1, 'reprojection is not a fresh placement');
  assert.equal(f.source.metadata.heat, 0.6);
  assert.notEqual(f.decal.geometry, oldGeometry);
  for (const name of attributes) {
    assert.ok(f.decal.geometry.getAttribute(name), `reprojected geometry retains ${name}`);
  }
  assert.deepEqual(Array.from(f.decal.geometry.getAttribute('decalWarp0').array.slice(0, 4)), coefficients);
  near(back.localToWorld(f.decal.position.clone()).y, -1);
  near(new THREE.Vector3().setFromMatrixPosition(f.decal.emissionTransform).applyMatrix4(back.matrixWorld).y, -1);
  assert.equal(f.renderer.queryDecals(f.receiver, new THREE.Vector3(), 2).length, 0);
  assert.equal(f.renderer.queryDecals(back, new THREE.Vector3(0, -1, 0), 1).length, 1);
  back.position.x = 1;
  f.update(0.1);
  near(new THREE.Vector3().setFromMatrixPosition(f.decal.emissionTransform).applyMatrix4(back.matrixWorld).x, 1);
});

test('Reproject retains the last world pose after detaching from a transformed parent', () => {
  const f = fixture({ surfaceLossPolicy: SurfaceLossPolicy.Reproject }, 3);
  const back = f.behind();
  f.receiver.removeFromParent();
  f.receiver.updateWorldMatrix(true, false);
  f.update(0);
  assert.equal(f.decal.receiver, back);
  const point = back.localToWorld(f.decal.position.clone());
  near(point.x, 3);
  near(point.y, -1);
});

test('a failed or out-of-range reproject destroys the orphan and ignores hidden receivers', () => {
  for (const [distance, visible] of [
    [-3, true],
    [-1, false],
  ]) {
    const f = fixture({ surfaceLossPolicy: SurfaceLossPolicy.Reproject });
    f.behind(distance, visible);
    f.receiver.removeFromParent();
    f.update(0);
    assert.equal(f.renderer.count, 0);
    assert.equal(f.source.alive, false);
  }
});
