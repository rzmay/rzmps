import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { ColorOverLifetime, EmissionShape, Emitter, ParticleSystem, TrailMode, TrailRenderer } from '@rzmps/rzmps';

// Runs one trail system and reports the particle colors and alphas its trails inherited.
async function scenario(renderer, gpuProcessing, birth) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.z = 8;
  const trails = new TrailRenderer({ mode: TrailMode.Particle, lifetime: 0.5, width: 0.08,
    inheritParticleColor: true });
  const system = new ParticleSystem({
    gpuProcessing, seed: 1, renderers: trails,
    emitters: new Emitter({ source: EmissionShape.Sphere(0.2), rate: 20, radialSpeed: 1.5,
      initialValues: { lifetime: 2, scale: 0.15, color: new THREE.Color(birth) } }),
    modules: new ColorOverLifetime({ color: new THREE.Color('#ff0000'), alpha: 0.25 }),
  });
  scene.add(system);
  const target = new THREE.RenderTarget(32, 32);
  renderer.setRenderTarget(target);
  await system.prepare(renderer, camera);
  for (let frame = 0; frame < 60; frame++) {
    system.update(1 / 60);
    renderer.render(scene, camera);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  renderer.setRenderTarget(null);
  const states = [...trails.trails.values()];
  const result = {
    gpuActive: system.isGPUProcessingActive,
    trails: states.length,
    colors: [...new Set(states.map(state => `#${state.particleColor.getHexString()}`))],
    alphas: [...new Set(states.map(state => Number(state.particleAlpha.toFixed(3))))],
  };
  system.destroy();
  return result;
}

window.runTrailColorChecks = async () => {
  const renderer = new WebGPURenderer();
  await renderer.init();
  const results = {};
  for (const birth of ['#ffffff', '#0000ff']) {
    for (const gpu of [false, true]) results[`${birth}/${gpu ? 'gpu' : 'cpu'}`] = await scenario(renderer, gpu, birth);
  }
  return results;
};
window.ready = true;
