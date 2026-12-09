import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import * as THREE from 'three';

// Compares three ways to create one particle per application record: registered sources, an ordinary burst
// (no per-record data), and emitRecords. Initial time includes the first step; later time is per frame.
export default {
  id: 'record-emission-node',
  name: 'record emission CPU benchmark',
  feature: 'emission/records',
  runtime: 'node',
  backends: ['cpu'],
  async run(options) {
    const repetitions = Math.max(1, Math.floor(Number(options.repetitions ?? 7)) || 1);
    const count = Math.max(1, Math.floor(Number(options.count ?? 3600)) || 1);
    const { ParticleSystem, Emitter, EmissionShape } = await import('../build/index.mjs');
    const records = Array.from({ length: count }, (_, index) => ({
      position: new THREE.Vector3(index % 60, Math.floor(index / 60), 0),
      color: new THREE.Color(index / count, 0.5, 1 - index / count),
    }));
    const system = emitter => new ParticleSystem({
      emitters: [emitter], renderers: [], gpuProcessing: false, gravityModifier: 0,
      maxParticles: count, duration: 1, looping: false,
    });
    const initialValues = { lifetime: 1e6 };
    const scenarios = {
      sources() {
        const result = system(new Emitter({
          source: EmissionShape.Sphere(0.001), sources: { tags: ['record'] }, rate: 0,
          bursts: [{ time: 0, count: 1 }], radialSpeed: 0, initialValues,
        }));
        for (const record of records) {
          result.registerEmissionSource({
            transform: new THREE.Matrix4().setPosition(record.position), tags: ['record'], color: record.color,
          });
        }
        return result;
      },
      burst: () => system(new Emitter({ rate: 0, bursts: [{ time: 0, count }], radialSpeed: 0, initialValues })),
      records() {
        const result = system(new Emitter({ rate: 0, radialSpeed: 0, initialValues }));
        result.emitRecords(records, (particle, record) => {
          particle.position.copy(record.position);
          particle.color.copy(record.color);
          particle.data = record;
        });
        return result;
      },
    };
    const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];
    const summary = [];
    for (const [scenario, create] of Object.entries(scenarios)) {
      const initial = [], later = [];
      for (let round = 0; round < repetitions; round++) {
        const start = performance.now();
        const particles = create();
        particles.advanceFrames(1, 1 / 60);
        initial.push(performance.now() - start);
        if (particles.particles.length !== count) {
          throw new Error(`${scenario}: expected ${count} particles, found ${particles.particles.length}.`);
        }
        particles.advanceFrames(10, 1 / 60);
        const laterStart = performance.now();
        particles.advanceFrames(60, 1 / 60);
        later.push((performance.now() - laterStart) / 60);
        particles.destroy();
      }
      summary.push({ scenario, count, initialMs: median(initial), laterFrameMs: median(later) });
    }
    const result = { node: process.version, platform: process.platform, arch: process.arch, repetitions, summary };
    if (options.output) await writeFile(options.output, `${JSON.stringify(result, null, 2)}\n`);
    return result;
  },
};
