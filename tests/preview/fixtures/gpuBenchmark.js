import workloads from '../../../apps/demo/benchmarks/standard.benchmark.js';
import { createSystem } from '../../../apps/demo/benchmarks/benchmark.utils.js';

/** The standard 10k GPU baseline, unchanged, through the preview initialization path. */
export default function createGPUBenchmark() {
  const workload = workloads.createCases({ ciProfile: true }).find(entry => entry.id === 'baseline-10k:gpu');
  return createSystem({ particleCount: workload.particleCount, ...workload.create() });
}
