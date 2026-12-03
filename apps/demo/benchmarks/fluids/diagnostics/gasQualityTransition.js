import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import createSmoke from '../../../../../examples/presets/volumetricSmoke.js';
import createCheckerboard from '../../../../../examples/scenes/checkerboard.js';
import profileGasQualityTransition from '../profileGasQualityTransition.js';

// Keep this entry independent of the entire example registry and interactive editor.
const renderer = new WebGPURenderer({ trackTimestamp: true });
renderer.setSize(800, 600);
await renderer.init();
document.body.append(renderer.domElement);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.01, 200);
camera.position.set(5, 4, 6);
camera.lookAt(0, 0.6, 0);
createCheckerboard(scene);
const system = await createSmoke();
scene.userData.__rzmps_particleRoot.add(system);
await renderer.renderAsync(scene, camera);
await system.prepare(renderer);
system.advanceFrames(1, 1 / 60);
await renderer.renderAsync(scene, camera);
window.runQualityTransition = () => profileGasQualityTransition({
  system, renderer, scene, camera, flip: system.modules[0],
});
window.ready = true;
