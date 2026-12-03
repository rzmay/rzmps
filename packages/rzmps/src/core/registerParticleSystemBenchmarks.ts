import type ParticleSystem from './ParticleSystem';
import { BenchmarkMetricType } from '../enums/BenchmarkMetricType';
import { registerRendererBenchmarks } from '../rendering/benchmarkRenderer.utils';

/** Defines the public system metrics once; snapshots read current runtime state. */
export default function registerParticleSystemBenchmarks(system: ParticleSystem): void {
  const gauge = (name: string, get: () => number | null, unit = 'count') =>
    system.benchmarks.register(name, { type: BenchmarkMetricType.Gauge, unit, get });
  gauge('system/particleCount', () => system.liveParticleCount);
  gauge('system/capacity', () =>
    system.isGPUProcessingActive ? system.gpuBufferStats.allocated : system.maxParticles,
  );
  gauge('system/childrenCount', () =>
    system.renderers.reduce((count, renderer) => count + renderer.renderedChildCount, 0),
  );
  gauge('system/emitterCount', () => system.emitters.length);
  gauge('system/moduleCount', () => system.modules.flatMap(module => module.withDependents()).length);
  gauge('system/rendererCount', () => system.renderers.length);
  gauge('system/gpuActive', () => (system.isGPUProcessingActive ? 1 : 0));
  gauge('system/allocatedSlots', () => (system.isGPUProcessingActive ? system.gpuBufferStats.allocated : 0));
  gauge('system/usedSlots', () => (system.isGPUProcessingActive ? system.gpuBufferStats.activeSlots : 0));
  system.benchmarks.derive('system/slotUtilization', ['system/usedSlots', 'system/allocatedSlots'], values =>
    values['system/allocatedSlots'] > 0 ? values['system/usedSlots'] / values['system/allocatedSlots'] : 0,
  );
  system.benchmarks.register('system/spawnCount', { type: BenchmarkMetricType.Counter, unit: 'count', perFrame: true });
  system.benchmarks.register('system/deathCount', { type: BenchmarkMetricType.Counter, unit: 'count', perFrame: true });
  // The shared renderer describes the whole scene. Never attribute its totals to individual subsystems.
  registerRendererBenchmarks(system.benchmarks, () => (system.isSubSystem ? undefined : system.sceneRenderer));
  system.benchmarks.attach('gpu', system.gpuSimulation.benchmarks);
}
