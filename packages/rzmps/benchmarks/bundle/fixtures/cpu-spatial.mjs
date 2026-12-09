// CPU simulation with spatial effects and a seeded record burst.
import { WebGLRenderer } from 'three';
import { Emitter, KillZone, ParticleForceField, ParticleSystem, SpatialShape, SpriteRenderer } from '@rzmps/rzmps';

export const renderer = new WebGLRenderer();
export const system = new ParticleSystem({ gpuProcessing: false, seed: 1, renderers: new SpriteRenderer(),
  emitters: new Emitter({ rate: 0 }),
  spatialEffects: [new ParticleForceField({ gravity: 1, ...SpatialShape.Sphere(2) }), KillZone.Box({}, 4, 4, 4)] });
system.emitRecords([{ x: 1 }], (particle, record) => { particle.position.x = record.x; });
