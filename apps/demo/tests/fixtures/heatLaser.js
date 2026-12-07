import * as THREE from 'three';
import {
  createGPUParticleBufferState, DecalRenderer, ParticleSystem, LightRenderer, TrailRenderer,
} from '@rzmps/rzmps';
import { WebGPURenderer, StorageBufferAttribute, MeshBasicNodeMaterial, MeshLambertNodeMaterial } from 'three/webgpu';
import { Break, Fn, If, Loop, float, bool, uint, vec3, vec4, ivec3, int,
  storage, instanceIndex, texture3D, storageTexture, textureStore,
  mx_fractal_noise_float, mx_noise_float } from 'three/tsl';
import createHeatLaser from '../../../../examples/presets/heatLaser.js';
import createScene from '../../../../examples/scenes/wallAndSphere.js';
import { getSceneParticleRoot } from '../../../../examples/utils/particleRoot.js';

const renderer = new WebGPURenderer({ antialias: true });
renderer.setSize(800, 600);
document.body.append(renderer.domElement);
await renderer.init();
if (new URLSearchParams(location.search).has('tracePreparation')) {
  const compile = renderer.compileComputeAsync.bind(renderer);
  renderer.compileComputeAsync = async nodes => {
    const names = (Array.isArray(nodes) ? nodes : [nodes]).map(node => node.name || 'unnamed');
    console.log('preparation begin', names.join(','));
    await compile(nodes);
    console.log('preparation end', names.join(','));
  };
}
let groupingBuilds = 0, computePipelineBuilds = 0, renderPipelineBuilds = 0;
const computePipelineLabels = [];
for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) {
  const create = renderer.backend.device[name].bind(renderer.backend.device);
  renderer.backend.device[name] = (...args) => { renderPipelineBuilds++; return create(...args); };
}
const createPipeline = renderer.backend.device.createComputePipeline.bind(renderer.backend.device);
renderer.backend.device.createComputePipeline = options => {
  computePipelineBuilds++;
  computePipelineLabels.push(options.label ?? 'unnamed');
  if (options.label?.endsWith('rzmps.grouping.reset')) groupingBuilds++;
  return createPipeline(options);
};
const capture = new THREE.RenderTarget(800, 600);
renderer.setRenderTarget(capture);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.1, 100);
camera.position.set(-7, 4, 9); camera.lookAt(0, 1.7, 0);
const lifecycle = createScene(scene), system = await createHeatLaser();
// The normal preset chooses CPU sparks; retain coverage of the supported GPU/readback path as well.
if (new URLSearchParams(location.search).has('gpuSparks')) {
  [...system.subSystems.keys()].find(child => child.name === 'Laser Sparks').gpuProcessing = true;
}
// Growth tests start the plume from a small staged pool instead of relying on the preset's sweep demand.
const fumesCapacity = new URLSearchParams(location.search).get('fumesCapacity');
if (fumesCapacity !== null) {
  [...system.subSystems.keys()].find(child => child.name === 'Laser Fire and Smoke').initialCapacity = Number(fumesCapacity);
}
getSceneParticleRoot(scene).add(system);
const errors = [];
renderer.backend.device.addEventListener('uncapturederror', event => errors.push(event.error.message));
await renderer.renderAsync(scene, camera);
const preparationStarted = performance.now();
await system.prepare(renderer);
const preparationMs = performance.now() - preparationStarted;
const preparedGroupingBuilds = groupingBuilds;
window.laser = {
  renderPipelineBuilds: () => renderPipelineBuilds, pipelineBuilds: () => computePipelineBuilds,
  pipelineLabels: () => computePipelineLabels,
  system, renderer, scene, camera, lifecycle,
  THREE, errors, StorageBufferAttribute, MeshBasicNodeMaterial, MeshLambertNodeMaterial,
  preparationMs, DecalRenderer, TrailRenderer,
  ParticleSystem, createGPUParticleBufferState,
  tsl: { Break, Fn, If, Loop, float, bool, uint, vec3, vec4, ivec3, int,
    storage, instanceIndex, texture3D, storageTexture, textureStore,
  mx_fractal_noise_float, mx_noise_float } };
window.runLaser = async count => {
  const started = performance.now();
  for (let i = 0; i < count; i++) {
    await new Promise(requestAnimationFrame);
    system.advanceFrames(1, 1 / 60);
    if (i % 30 === 0) await renderer.compileAsync(scene, camera);
    await renderer.renderAsync(scene, camera);
  }
  await renderer.backend.device.queue.onSubmittedWorkDone();
  const demo = system.userData.heatLaser;
  return { ...demo.statistics, groupingBuilds, preparedGroupingBuilds, frameMs: (performance.now() - started) / count,
    particles: system.particles.map(p => p.position.toArray()),
    beams: system.renderers.filter(view => view instanceof TrailRenderer).map(view => ({
      vertices: view.geometry.getAttribute('position').count, side: view.material.side,
    })),
    children: [...system.subSystems.keys()].map(child => ({ name: child.name,
      particles: child.liveParticleCount, gpu: child.isGPUProcessingActive,
      renderers: child.renderers.map(view => ({ type: view.constructor.name,
        vertices: view.geometry?.getAttribute('position')?.count ?? 0,
        visible: view.mesh?.visible ?? null, particles: view.particles?.length ?? 0,
        trails: view.trails?.size ?? 0 })),
      bufferVersion: child.gpuParticleBuffers?.version ?? 0,
      lights: child.renderers.filter(view => view instanceof LightRenderer)
        .flatMap(view => view.lights.map(light => light.intensity)) })),
    errors };
};
window.ready = true;
