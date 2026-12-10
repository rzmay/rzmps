import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { EmissionShape, Emitter, ParticleSystem, SpriteRenderer, Textures } from '@rzmps/rzmps';

const size = 64;
const litPixels = pixels => {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 0) count += 1;
  return count;
};

// One large square sprite at the group's origin. Billboards facing the camera keep their area as the parent
// group rotates after the first render; an edge-on quad nearly disappears.
async function scenario(renderer, texture, gpuProcessing, simulationSpace) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 8);
  const group = new THREE.Group();
  scene.add(group);
  const system = new ParticleSystem({
    gpuProcessing, simulationSpace, gravityModifier: 0, renderers: new SpriteRenderer(texture),
    emitters: new Emitter({
      source: EmissionShape.Sphere({}, 0.001), rate: 0, radialSpeed: 0, bursts: [{ time: 0, count: 1 }],
      initialValues: { lifetime: 1000, scale: 2 },
    }),
  });
  group.add(system);
  const target = new THREE.RenderTarget(size, size);
  const draw = async () => {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    return litPixels(await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size));
  };
  const step = async () => {
    system.advanceFrames(1);
    await draw();
    system.advanceFrames(1);
    return draw();
  };
  await draw();
  const counts = { reference: await step() };
  for (const [name, x, y] of [['yaw45', 0, Math.PI / 4], ['yaw90', 0, Math.PI / 2], ['pitch60', Math.PI / 3, 0]]) {
    group.rotation.set(x, y, 0);
    counts[name] = await step();
  }
  counts.gpu = system.isGPUProcessingActive;
  system.destroy();
  target.dispose();
  return counts;
}

window.runBillboardRotationChecks = async () => {
  const texture = await new THREE.TextureLoader().loadAsync(Textures.Default);
  const renderer = new WebGPURenderer();
  await renderer.init();
  const results = {};
  for (const gpuProcessing of [false, true]) {
    for (const space of ['local', 'world']) {
      results[`${gpuProcessing ? 'gpu' : 'cpu'}/${space}`] = await scenario(renderer, texture, gpuProcessing, space);
    }
  }
  renderer.dispose();
  texture.dispose();
  return results;
};
window.ready = true;
