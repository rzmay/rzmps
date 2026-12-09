import { Vector3 } from 'three';
import { Module, Particle, ParticleSystem } from '../../build/index.mjs';

interface Label { name: string; target: Vector3 }

// Typed systems carry the data type through particles, listeners and record emission.
const system = new ParticleSystem<Label>({ renderers: [], seed: 1 });
system.onSpawn(particle => particle.data.name.toUpperCase());
system.onDeath(particle => particle.data.target.length());
const births = system.emitRecords([{ id: 1, label: 'a' }], (particle, record, index) => {
  particle.data = { name: `${record.label}:${record.id}:${index}`, target: new Vector3() };
});
births[0]?.data.target.clone();
const first: Particle<Label> | undefined = system.particles[0];
first?.data.name.trim();
// @ts-expect-error The data type is checked.
system.onSpawn(particle => particle.data.missing);

// Typed module callbacks, conditions and initializers.
const seek = new Module<Label>((particle, deltaTime) => {
  particle.velocity.add(particle.data.target.clone().sub(particle.position).multiplyScalar(deltaTime));
}, {
  condition: particle => particle.data.name !== '',
  initializeParticle: (particle, context) => {
    particle.data = { name: String(context.recordIndex ?? ''), target: new Vector3() };
  },
});
system.addModule(seek);
// @ts-expect-error Initializers must assign the declared shape.
new Module<Label>(() => {}, { initializeParticle: particle => { particle.data = { name: 1 }; } });

// Untyped code is unchanged: data stays any.
const untyped = new ParticleSystem({ renderers: [] });
untyped.onSpawn(particle => particle.data.anything.goes);
new Module(particle => { particle.data.free = true; });
const random: number = system.random();
void random;
