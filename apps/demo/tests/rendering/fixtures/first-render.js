import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { Emitter, ParticleSystem, SpriteRenderer, Textures } from '@rzmps/rzmps';

const size = 64;
const litPixels = pixels => {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 0) count += 1;
  return count;
};

// Advances a system once in the given order, then counts lit pixels over three renders; the system advances
// again only before the third.
async function scenario(renderer, order, texture, billboard) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.z = 8;
  const emitter = new Emitter({
    rate: 0, bursts: [{ time: 0, count: 500 }], initialValues: { lifetime: 100, scale: 0.3 },
  });
  const system = new ParticleSystem({ gpuProcessing: false, renderers: new SpriteRenderer(texture, { billboard }),
    emitters: emitter });
  scene.add(system);
  const target = renderer.isWebGPURenderer
    ? new THREE.RenderTarget(size, size)
    : new THREE.WebGLRenderTarget(size, size);
  const draw = async () => {
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    if (renderer.isWebGPURenderer) {
      return litPixels(await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size));
    }
    const pixels = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
    return litPixels(pixels);
  };
  if (order === 'prepare') await system.prepare(renderer, camera);
  if (order === 'render-first') await draw();
  system.advanceFrames(1);
  const renders = [await draw(), await draw()];
  system.advanceFrames(1);
  renders.push(await draw());
  system.destroy();
  target.dispose();
  return renders;
}

window.runFirstRenderChecks = async () => {
  const texture = await new THREE.TextureLoader().loadAsync(Textures.Circle);
  const webgl = new THREE.WebGLRenderer();
  const webgpu = new WebGPURenderer();
  await webgpu.init();
  const results = {};
  for (const [backend, renderer] of [['webgl', webgl], ['webgpu', webgpu]]) {
    for (const billboard of [true, false]) {
      for (const order of ['advance-first', 'prepare', 'render-first']) {
        results[`${backend}/${billboard ? 'points' : 'quads'}/${order}`] =
          await scenario(renderer, order, texture, billboard);
      }
    }
  }
  webgl.dispose();
  webgpu.dispose();
  texture.dispose();
  return results;
};
window.ready = true;
