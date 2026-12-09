// Optional advanced features: fluids, gas, volumes, surfaces, collision and decals.
import { WebGPURenderer } from 'three/webgpu';
import {
  Collision, DecalRenderer, FLIPSimulation, GasSimulation, ParticleSystem, SurfaceRenderer, VolumeRenderer,
} from '@rzmps/rzmps';

export const renderer = new WebGPURenderer();
export const systems = [
  new ParticleSystem({ modules: [new FLIPSimulation(), new Collision()], renderers: new SurfaceRenderer() }),
  new ParticleSystem({ modules: new GasSimulation(), renderers: new VolumeRenderer() }),
  new ParticleSystem({ renderers: new DecalRenderer() }),
];
