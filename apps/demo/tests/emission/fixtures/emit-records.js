import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { Emitter, EmissionShape, ParticleSystem } from '@rzmps/rzmps';

const renderer = new WebGPURenderer();
renderer.setSize(64, 64);
document.body.append(renderer.domElement);
await renderer.init();
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
camera.position.z = 8;

const readAlive = async system => (await system.selectiveReadback(256, ['position', 'color']))
  .filter(({ particle }) => particle.alive)
  .map(({ particle }) => [...particle.position.toArray(), particle.color.r].map(value => Number(value.toFixed(4))));
const sorted = rows => rows.map(row => row.join(',')).sort();
const make = (options = {}) => {
  const system = new ParticleSystem({ gpuProcessing: true, renderers: [], gravityModifier: 0, maxParticles: 128,
    emitters: new Emitter({ source: EmissionShape.Sphere(1e-6), rate: 0, radialSpeed: 0,
      initialValues: { lifetime: 100, velocity: new THREE.Vector3() } }), ...options });
  scene.add(system);
  return system;
};
const records = count =>
  Array.from({ length: count }, (_, i) => ({ x: i % 8, y: Math.floor(i / 8), shade: i / count }));
const place = (particle, record) => {
  particle.position.set(record.x, record.y, 0);
  particle.color.setRGB(record.shade, 0, 0);
};
const expected = list => sorted(list.map(record => [record.x, record.y, 0, record.shade]
  .map(value => Number(value.toFixed(4)))));

window.runEmitRecordsChecks = async () => {
  const result = {};
  // After GPU activation: births are staged and claimed on the next step.
  const active = make();
  await renderer.renderAsync(scene, camera);
  active.advanceFrames(1, 1 / 60);
  result.active = active.isGPUProcessingActive;
  const input = records(48);
  const births = active.emitRecords(input, place);
  result.returned = births.filter(Boolean).length;
  active.advanceFrames(1, 1 / 60);
  result.activeMatches = JSON.stringify(sorted(await readAlive(active))) === JSON.stringify(expected(input));
  active.advanceFrames(5, 1 / 60);
  result.persistentSources = active.emissionRuntime._emissionSources.size;
  result.stillAlive = (await readAlive(active)).length;
  active.destroy(); active.removeFromParent();

  // Before activation: births enter the initial GPU upload.
  const early = make();
  early.emitRecords(input, place);
  await renderer.renderAsync(scene, camera);
  early.advanceFrames(1, 1 / 60);
  result.earlyMatches = JSON.stringify(sorted(await readAlive(early))) === JSON.stringify(expected(input));
  early.destroy(); early.removeFromParent();

  // Capacity: the GPU allocator claims only free slots.
  const small = make({ maxParticles: 16 });
  await renderer.renderAsync(scene, camera);
  small.advanceFrames(1, 1 / 60);
  small.emitRecords(records(40), place);
  small.advanceFrames(1, 1 / 60);
  result.capacityAlive = (await readAlive(small)).length;
  small.destroy(); small.removeFromParent();

  // Seeded GPU emission: the same seed reproduces the sampled population; slot order may differ.
  const seeded = async (seed, source = EmissionShape.Sphere(1)) => {
    const system = make({ seed, emitters: new Emitter({ source, rate: 0,
      radialSpeed: 0, bursts: [{ time: 0, count: 32 }],
      initialValues: { lifetime: 100, velocity: new THREE.Vector3() } }) });
    await renderer.renderAsync(scene, camera);
    system.advanceFrames(1, 1 / 60);
    const rows = sorted(await readAlive(system));
    system.destroy(); system.removeFromParent();
    return rows;
  };
  const [a, b, c] = [await seeded(4), await seeded(4), await seeded(5)];
  result.seedCount = a.length;
  result.sameSeed = JSON.stringify(a) === JSON.stringify(b);
  result.differentSeed = JSON.stringify(a) !== JSON.stringify(c);
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const surface = () => EmissionShape.Sphere({ source: 'surface' }, 1);
  const vertices = () => EmissionShape.Sphere({ source: 'vertices' }, 1);
  result.sameSeedSurface = same(await seeded(4, surface()), await seeded(4, surface()));
  result.sameSeedVertices = same(await seeded(4, vertices()), await seeded(4, vertices()));
  return result;
};
// Repeated create/destroy of GPU systems must not accumulate GPU memory.
window.runLifecycleMemoryChecks = async () => {
  const snapshot = () => {
    const { storageAttributes, storageAttributesSize, textures, attributes, total } = renderer.info.memory;
    return { storageAttributes, storageAttributesSize, textures, attributes, total };
  };
  const cycle = async () => {
    const system = make({ emitters: [
      new Emitter({ source: EmissionShape.Sphere(1), rate: 50, initialValues: { lifetime: 1 } }),
      new Emitter({
        source: EmissionShape.Torus({ source: 'surface' }, 1, 0.3, 8, 16), rate: 50, initialValues: { lifetime: 1 },
      }),
    ] });
    await renderer.renderAsync(scene, camera);
    system.advanceFrames(3, 1 / 60);
    await renderer.renderAsync(scene, camera);
    system.destroy(); system.removeFromParent();
    await renderer.renderAsync(scene, camera);
  };
  await cycle(); await cycle();
  const before = snapshot();
  // Record where each surviving storage buffer was created, for a useful failure message.
  const live = new Map();
  const info = renderer.info, create = info.createStorageAttribute, destroy = info.destroyAttribute;
  info.createStorageAttribute = function (attribute) {
    live.set(attribute, new Error().stack.split('\n').slice(2, 9).map(line => line.trim()).join(' < '));
    return create.call(this, attribute);
  };
  info.destroyAttribute = function (attribute) { live.delete(attribute); return destroy.call(this, attribute); };
  for (let index = 0; index < 4; index += 1) await cycle();
  info.createStorageAttribute = create; info.destroyAttribute = destroy;
  const leaked = [...live.entries()].map(([attribute, stack]) => `${attribute.count}x${attribute.itemSize} ${stack}`);
  return { before, after: snapshot(), leaked };
};
window.ready = true;
