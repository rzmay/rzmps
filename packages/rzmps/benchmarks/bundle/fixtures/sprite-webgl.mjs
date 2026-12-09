// CPU simulation drawn with WebGL sprites.
import { WebGLRenderer } from 'three';
import { EmissionShape, Emitter, ParticleSystem, SpriteRenderer, Textures } from '@rzmps/rzmps';

export const renderer = new WebGLRenderer();
export const system = new ParticleSystem({ gpuProcessing: false, renderers: new SpriteRenderer(Textures.SoftCircle),
  emitters: new Emitter({ source: EmissionShape.Sphere(), rate: 50 }) });
