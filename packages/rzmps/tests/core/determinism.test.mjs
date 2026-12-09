import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { EmissionShape, EmissionSource, Emitter, Module, ParticleSystem } from '../../build/index.mjs';

// Every stochastic CPU path: shape sampling (volume, surface, vertices), random ranges and sets, the
// emission phase, tag selection, particle identity and a custom initializer drawing from system.random().
const make = (options = {}) => {
  const emitter = (source, extra = {}) => new Emitter({
    source, rate: 40, radialSpeed: [0.5, 2], bursts: [{ time: 0, count: 5 }],
    initialValues: {
      lifetime: [0.5, 1.5], mass: new Set([1, 2, 3]), color: [new THREE.Color(0), new THREE.Color(1, 1, 1)],
    },
    ...extra,
  });
  const system = new ParticleSystem({
    renderers: [], gpuProcessing: false, gravityModifier: 0, ...options,
    emitters: [
      emitter(EmissionShape.Sphere({ source: EmissionSource.Volume })),
      emitter(EmissionShape.Box({ source: EmissionSource.Surface }), { tags: ['a', 'b', 'c'] }),
      emitter(EmissionShape.Sphere({ source: EmissionSource.Vertices }, 1, 8, 6)),
    ],
    modules: new Module(() => {}, {
      initializeParticle: (particle, context) => { particle.data.custom = context.system.random(); },
    }),
  });
  return system;
};
const snapshot = system => system.particles.map(particle => [
  particle.id, ...particle.position.toArray(), ...particle.velocity.toArray(), particle.lifetime, particle.mass,
  particle.color.r, particle.lodPriority, particle.data.custom, ...(particle.tags ?? []),
]);
const run = (system, frames = 30) => {
  system.advanceFrames(frames, 1 / 30);
  return snapshot(system);
};

test('systems with the same seed replay identical stochastic choices', () => {
  const a = make({ seed: 42 }), b = make({ seed: 42 }), c = make({ seed: 'other' });
  const first = run(a);
  assert(first.length > 50, 'the scenario emits a population');
  assert.deepEqual(run(b), first);
  assert.notDeepEqual(run(c), first);
  for (const system of [a, b, c]) system.destroy();
});

test('seeded systems are independent of other systems and of Math.random', () => {
  const solo = make({ seed: 7 });
  const expected = run(solo);
  const seeded = make({ seed: 7 }), other = make({ seed: 8 }), unseeded = make();
  for (let frame = 0; frame < 30; frame += 1) {
    other.advanceFrames(1, 1 / 30);
    Math.random();
    seeded.advanceFrames(1, 1 / 30);
    unseeded.advanceFrames(1, 1 / 30);
  }
  assert.deepEqual(snapshot(seeded), expected);
  for (const system of [solo, seeded, other, unseeded]) system.destroy();
});

test('seeded choices ignore Math.random, which the library never replaces', () => {
  const expected = run(make({ seed: 3 }));
  // A degenerate global generator must not change a seeded run. (three still calls Math.random for
  // object UUIDs, for example when cloning geometry, but those are not simulation choices.)
  const system = make({ seed: 3 });
  const original = Math.random;
  Math.random = () => 0.5;
  let rows;
  try {
    rows = run(system);
    assert.notEqual(globalThis.Math.random, original, 'the library leaves a caller-installed generator in place');
  } finally {
    Math.random = original;
    system.destroy();
  }
  assert.deepEqual(rows, expected);
});

test('reset replays a seeded run; clearing particles continues the stream', () => {
  const system = make({ seed: 'replay' });
  const first = run(system);
  system.reset();
  assert.deepEqual(run(system), first);
  system.clearParticles();
  assert.notDeepEqual(run(system).slice(0, 5), first.slice(0, 5));
  system.seed = 'replay';
  system.reset();
  assert.deepEqual(run(system), first, 'assigning the same seed and resetting restarts the stream');
  system.destroy();
});

test('unseeded systems keep independent random behavior', () => {
  const a = make(), b = make();
  assert.equal(a.seed, undefined);
  assert.notDeepEqual(run(a).map(row => row.slice(1)), run(b).map(row => row.slice(1)));
  for (const system of [a, b]) system.destroy();
});

test('unseeded subsystems draw from their parent stream; seeded ones from their own', () => {
  const build = childSeed => {
    const parent = make({ seed: 11 });
    const child = new ParticleSystem({ renderers: [], gpuProcessing: false, gravityModifier: 0, seed: childSeed,
      emitters: new Emitter({ source: EmissionShape.Sphere(), rate: 0, radialSpeed: [0, 1],
        bursts: [{ time: 0, count: 2 }], initialValues: { lifetime: [1, 2] } }) });
    parent.addSubSystem(child, { emitContinuous: false, emitOnSpawn: true });
    run(parent, 10);
    return { parent, child, rows: snapshot(child) };
  };
  const a = build(), b = build();
  assert(a.rows.length > 0);
  assert.deepEqual(a.rows, b.rows);
  const c = build(5), d = build(5);
  assert.deepEqual(c.rows, d.rows);
  assert.notDeepEqual(c.rows, a.rows);
  for (const { parent } of [a, b, c, d]) parent.destroy();
});

test('system.random is a reproducible stream for custom code', () => {
  const a = new ParticleSystem({ emitters: [], renderers: [], seed: 1 });
  const b = new ParticleSystem({ emitters: [], renderers: [], seed: 1 });
  const values = Array.from({ length: 5 }, () => a.random());
  assert.deepEqual(Array.from({ length: 5 }, () => b.random()), values);
  assert(values.every(value => value >= 0 && value < 1));
  a.destroy(); b.destroy();
});
