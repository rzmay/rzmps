// GPU simulation and sprites with WebGPU.
import { WebGPURenderer } from 'three/webgpu';
import { Emitter, ParticleSystem, SpriteRenderer } from '@rzmps/rzmps';

export const renderer = new WebGPURenderer();
export const system = new ParticleSystem({ renderers: new SpriteRenderer(), emitters: new Emitter({ rate: 50 }) });
