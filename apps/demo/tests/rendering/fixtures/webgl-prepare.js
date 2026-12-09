import * as THREE from 'three';
import { Emitter, ParticleSystem, SpriteRenderer, Textures, TrailRenderer } from '@rzmps/rzmps';

const renderer = new THREE.WebGLRenderer();
renderer.setSize(64, 64);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
camera.position.z = 8;

window.runWebGLPrepareChecks = async () => {
  // Asset loading is the application's step; prepare compiles and uploads what is already loaded.
  const texture = await new THREE.TextureLoader().loadAsync(Textures.SoftCircle);
  const system = new ParticleSystem({ gpuProcessing: false, renderers: new SpriteRenderer(texture),
    emitters: new Emitter({ rate: 0, bursts: [{ time: 0, count: 10 }] }) });
  scene.add(system);
  const before = renderer.info.programs.length;
  await system.prepare(renderer, camera);
  const prepared = renderer.info.programs.length;
  const uploaded = renderer.properties.get(texture).__webglTexture !== undefined;
  const particlesBeforeUpdate = system.particles.length;
  system.update();
  renderer.render(scene, camera);
  const result = { before, prepared, afterRender: renderer.info.programs.length, uploaded, particlesBeforeUpdate,
    particles: system.particles.length, aliases: Textures.SoftCircle === Textures.Simple };
  system.destroy();
  texture.dispose();
  return result;
};
// Renderers release textures and materials they created, never ones passed in.
window.runOwnershipChecks = () => {
  const disposed = new Set();
  const watch = (name, resource) => resource.addEventListener('dispose', () => disposed.add(name));
  const external = new THREE.Texture();
  watch('external', external);
  const loaded = new SpriteRenderer(Textures.Circle);
  watch('spriteLoaded', loaded.texture);
  const trail = new TrailRenderer();
  watch('trailTexture', trail.texture);
  watch('trailMaterial', trail.material);
  const supplied = new THREE.MeshBasicMaterial();
  watch('suppliedMaterial', supplied);
  const suppliedTrail = new TrailRenderer({ texture: external, material: supplied });
  const suppliedRenderers = [new SpriteRenderer(external), suppliedTrail];
  for (const renderers of [[loaded, trail], suppliedRenderers]) {
    new ParticleSystem({ renderers, gpuProcessing: false, emitters: [] }).destroy();
  }
  return [...disposed].sort();
};
window.ready = true;
