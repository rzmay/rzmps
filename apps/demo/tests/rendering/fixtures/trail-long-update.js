import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import {
  EmissionShape, Emitter, ParticleSystem, TrailMode, TrailRenderer, TransformByNoise,
} from '@rzmps/rzmps';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Trail history is private; the test reads it to measure each trail's retained span and shape.
function describe(trails) {
  const states = [...trails.trails.values()];
  const now = trails.elapsedTime;
  let maxSpan = 0, points = 0;
  const bends = [];
  for (const state of states) {
    points += state.points.length;
    let length = 0;
    for (let i = 1; i < state.points.length; i++) {
      length += state.points[i].position.distanceTo(state.points[i - 1].position);
    }
    if (state.points.length) maxSpan = Math.max(maxSpan, now - state.points[0].createdAt);
    // Path length over chord length: 1 for a straight trail, larger as noise bends it.
    const chord = state.points.length > 2 ? state.points.at(-1).position.distanceTo(state.points[0].position) : 0;
    if (chord > 0.2) bends.push(length / chord);
  }
  bends.sort((a, b) => a - b);
  const bend = bends.length ? +bends[Math.floor(bends.length / 2)].toFixed(3) : 1;
  return { trails: states.length, points, maxSpan: +maxSpan.toFixed(3), bend };
}

// Runs a trail system for a second, then once after a 30 s gap, and summarizes its trails each time.
async function scenario(renderer, gpuProcessing) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.z = 8;
  const trails = new TrailRenderer({ mode: TrailMode.Particle, lifetime: 0.5, width: 0.08 });
  const system = new ParticleSystem({
    gpuProcessing, seed: 1, renderers: trails,
    emitters: new Emitter({ source: EmissionShape.Sphere(0.2), rate: 20, radialSpeed: 1.5,
      initialValues: { lifetime: 2, scale: 0.15 } }),
    modules: new TransformByNoise({ strength: new THREE.Vector3(100, 100, 100), frequency: 5 }),
  });
  scene.add(system);
  const target = new THREE.RenderTarget(32, 32);
  renderer.setRenderTarget(target);
  await system.prepare(renderer, camera);
  // update() measures time itself, so a gap moves its last frame back.
  const frame = async (gap = 0) => {
    system.lastFrame -= gap * 1000;
    system.update();
    renderer.render(scene, camera);
    await wait(20);
  };
  for (let i = 0; i < 60; i++) await frame();
  const before = describe(trails);
  await frame(30);
  // The catch-up's recorded steps are read back asynchronously before the drawn step.
  await wait(500);
  const long = describe(trails);
  renderer.setRenderTarget(null);
  const gpuActive = system.isGPUProcessingActive;
  system.destroy();
  return { gpuActive, before, long };
}

window.runTrailLongUpdateChecks = async () => {
  const renderer = new WebGPURenderer();
  await renderer.init();
  return { cpu: await scenario(renderer, false), gpu: await scenario(renderer, true) };
};
window.ready = true;
