import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Emitter, EmissionShape, MaxCulling, Module, ParticleSystem } from '../../build/index.mjs';

const records = count => Array.from({ length: count }, (_, i) => ({ name: `record-${i}`, x: i * 2 }));
const make = (options = {}) => new ParticleSystem({
  renderers: [], gpuProcessing: false, gravityModifier: 0,
  emitters: new Emitter({ rate: 0, radialSpeed: 0, initialValues: { lifetime: 100, alpha: 0.5 } }), ...options,
});

test('each record becomes one initialized particle, in order, through the ordinary birth path', () => {
  const order = [];
  const system = make({
    modules: new Module(() => {}, { initializeParticle: (particle, context) => {
      order.push(['module', context.recordIndex]);
      // Module initializers see the record and the attributes the record initializer assigned.
      assert.equal(context.record.name, `record-${context.recordIndex}`);
      assert.equal(particle.position.x, context.record.x);
    } }),
  });
  const spawned = [];
  system.onSpawn(particle => spawned.push(particle));
  const input = records(5);
  const births = system.emitRecords(input, (particle, record, index) => {
    order.push(['record', index]);
    assert.equal(particle.alpha, 0.5, 'emitter initial values are applied first');
    particle.position.set(record.x, 0, 0);
    particle.data.record = record;
  });
  assert.deepEqual(order.slice(0, 4), [['record', 0], ['module', 0], ['record', 1], ['module', 1]]);
  assert.equal(births.length, 5);
  births.forEach((particle, index) => assert.equal(particle.data.record, input[index]));
  assert.deepEqual(spawned, births, 'spawn listeners have run on return');
  assert.equal(system.particles.length, 5);
  system.destroy();
});

test('association survives storage reordering and particle death', () => {
  const system = make();
  const input = records(20);
  system.emitRecords(input, (particle, record) => {
    particle.data.record = record;
    particle.lifetime = record.x % 4 === 0 ? 0.05 : 100;
  });
  system.advanceFrames(10, 1 / 30);
  assert.equal(system.particles.filter(particle => particle.alive).length, 10);
  for (const particle of system.particles.filter(candidate => candidate.alive)) {
    assert.notEqual(particle.data.record.x % 4, 0);
  }
  system.destroy();
});

test('one-shot emission leaves no persistent sources or emitter state behind', () => {
  const system = make();
  system.emitRecords(records(100));
  assert.equal(system.emissionRuntime._emissionSources.size, 0);
  assert.equal(system.emissionRuntime._emitterInstances.size, 0);
  system.advanceFrames(5, 1 / 60);
  assert.equal(system.particles.length, 100, 'no further births');
  system.destroy();
});

test('capacity policy: MaxCulling.New drops excess records, Old replaces the oldest', () => {
  const dropping = make({ maxParticles: 3 });
  const births = dropping.emitRecords(records(5), (particle, record) => { particle.data.record = record; });
  assert.deepEqual(births.map(particle => particle?.data.record.name),
    ['record-0', 'record-1', 'record-2', undefined, undefined]);
  dropping.destroy();
  const replacing = make({ maxParticles: 3, maxCullingMode: MaxCulling.Old });
  replacing.emitRecords(records(5), (particle, record) => { particle.data.record = record; });
  replacing.advanceFrames(1, 1 / 60);
  const names = replacing.particles.map(particle => particle.data.record.name);
  assert.deepEqual(names, ['record-2', 'record-3', 'record-4']);
  replacing.destroy();
});

test('records use the chosen emitter, or a default emitter when the system has none', () => {
  const system = make({ emitters: [] });
  assert.equal(system.emitRecords(records(2)).filter(Boolean).length, 2);
  const shaped = new Emitter({ source: EmissionShape.Box(), rate: 0, initialValues: { lifetime: 7 } });
  const [particle] = system.emitRecords(records(1), undefined, { emitter: shaped });
  assert.equal(particle.lifetime, 7);
  system.destroy();
  assert.deepEqual(system.emitRecords(records(2)), [undefined, undefined], 'destroyed systems emit nothing');
});

test('seeded systems emit records reproducibly', () => {
  const run = () => {
    const system = make({ seed: 9, emitters: new Emitter({ source: EmissionShape.Sphere(), rate: 0,
      radialSpeed: [0, 1], initialValues: { lifetime: [1, 2] } }) });
    const rows = system.emitRecords(records(10)).map(particle =>
      [particle.id, ...particle.position.toArray(), particle.lifetime]);
    system.destroy();
    return rows;
  };
  assert.deepEqual(run(), run());
});

test('records follow the system transform like ordinary world-space births', () => {
  const system = make({ simulationSpace: 'world', emitters: new Emitter({ source: EmissionShape.Sphere(0.001),
    rate: 0, radialSpeed: 0 }) });
  system.position.set(5, 0, 0);
  system.updateMatrixWorld(true);
  const [particle] = system.emitRecords([{}]);
  assert(particle.position.distanceTo(new THREE.Vector3(5, 0, 0)) < 0.01);
  system.destroy();
});
