import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { ColorOverLifetime, EmissionShape, Emitter, ParticleSystem, TrailMode, TrailRenderer } from '@rzmps/rzmps';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Trail state is private; the test reads it to check what a draw would use. Particles move straight out from
// the origin, so each trail's points must grow in distance, and every particle is red with alpha 1 - time.
function inspect(trails) {
  const states = [...trails.trails.values()];
  let reversals = 0;
  for (const state of states) {
    for (let i = 1; i < state.points.length; i++) {
      if (state.points[i].position.length() < state.points[i - 1].position.length() - 1e-4) reversals += 1;
    }
  }
  return {
    colors: [...new Set(states.map(state => `#${state.particleColor.getHexString()}`))],
    alphaError: Math.max(0, ...states.map(state => Math.abs(state.particleAlpha - (1 - state.particleTime)))),
    reversals,
  };
}

// Runs a second of frames, then a long update straight after a drawn frame, so that frame's readback is
// still in flight during the catch-up. Inspects the trails after each following frame and trail update.
async function scenario(renderer, gpuProcessing, seed) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 2, 0.1, 100);
  camera.position.z = 8;
  const trails = new TrailRenderer({ mode: TrailMode.Particle, lifetime: 0.6, width: 0.12,
    inheritParticleColor: true });
  const system = new ParticleSystem({
    gpuProcessing, seed, renderers: trails,
    emitters: new Emitter({ source: EmissionShape.Sphere(0.2), rate: 12, radialSpeed: 1.2,
      initialValues: { lifetime: 3, scale: 0.15 } }),
    modules: new ColorOverLifetime({ color: new THREE.Color('#ff0000'), alpha: time => 1 - time }),
  });
  scene.add(system);
  // A replayed step can show stale values until the next drawn readback, so check after every trail update.
  const updates = [];
  const updateParticleTrails = trails.updateParticleTrails;
  trails.updateParticleTrails = function (...args) {
    updateParticleTrails.apply(this, args);
    updates.push(inspect(trails));
  };
  const target = new THREE.RenderTarget(32, 32);
  renderer.setRenderTarget(target);
  await system.prepare(renderer, camera);
  // update() measures time itself, so a gap moves its last frame back.
  const frame = (gap = 0) => {
    system.lastFrame -= gap * 1000;
    system.update();
    renderer.render(scene, camera);
  };
  for (let i = 0; i < 60; i++) {
    frame();
    await wait(16);
  }
  frame();
  frame(1.5);
  updates.length = 0;
  const frames = [inspect(trails)];
  for (let i = 0; i < 10; i++) {
    await wait(16);
    frame();
    frames.push(inspect(trails));
  }
  await wait(100);
  frames.push(...updates);
  renderer.setRenderTarget(null);
  const gpuActive = system.isGPUProcessingActive;
  system.destroy();
  return { gpuActive, frames };
}

window.runTrailCatchUpSeamChecks = async () => {
  const renderer = new WebGPURenderer();
  await renderer.init();
  const results = {};
  for (const gpu of [false, true]) {
    for (const seed of [1, 2, 3, 4, 5]) results[`${gpu ? 'gpu' : 'cpu'}/${seed}`] = await scenario(renderer, gpu, seed);
  }
  return results;
};
window.ready = true;
