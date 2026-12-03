import { PressureSolver } from '../../enums/PressureSolver';
import type { MultigridOptions } from '../multigrid.types';

/** Internal geometry estimate; no hierarchy depth is exposed as a user tuning parameter. */
export function pressureHierarchy(dimensions: readonly number[], options: MultigridOptions = {}) {
  const pre = options.preSmoothing ?? 2,
    post = options.postSmoothing ?? 4;
  const bottom = options.bottomIterations ?? 12;
  const fine = dimensions.reduce((a, b) => a * b, 1);
  let shape = [...dimensions],
    levels = 0,
    usefulLevels = 0,
    coarseWork = 0;
  while (Math.max(...shape) > 2 && !shape.some(n => n > 1 && n % 2)) {
    if (shape.every(n => n >= 2)) usefulLevels++;
    const parentFraction = shape.reduce((a, b) => a * b, 1) / fine;
    shape = shape.map(n => Math.max(1, n / 2));
    levels++;
    const last = Math.max(...shape) <= 2 || shape.some(n => n > 1 && n % 2);
    const fraction = shape.reduce((a, b) => a * b, 1) / fine;
    // Residual and prolongation traverse the parent level; restriction/smoothing traverse the child.
    coarseWork += 2 * parentFraction + fraction * (1 + (last ? bottom : pre + post));
    if (last) break;
  }
  return { levels, usefulLevels, cycleWork: pre + post + Math.max(1, Math.ceil(coarseWork)) };
}

/** Validated policy, deliberately absent from normal tuning options. @internal */
export const pressureAutoPolicy = {
  entryCells: 2_500_000,
  exitCells: 2_000_000,
  minimumLevels: 3,
  minimumWork: 64,
  stableSteps: 8,
} as const;

/** Conservative, deterministic crossover. Live topology changes are checked again on the GPU. @internal */
export function selectPressureSolver(activeCells: number, levels: number, previous: PressureSolver) {
  const threshold =
    previous === PressureSolver.Multigrid ? pressureAutoPolicy.exitCells : pressureAutoPolicy.entryCells;
  return levels >= pressureAutoPolicy.minimumLevels && activeCells >= threshold
    ? PressureSolver.Multigrid
    : PressureSolver.Iterative;
}

/** Normalize iteration controls without sending invalid loop counts to the GPU. @internal */
export function normalizePressureControls(
  iterations: number,
  controls?: { minIterations: number; maxIterations: number; tolerance: number },
) {
  const fallback = Math.max(0, Math.round(Number.isFinite(iterations) ? iterations : 0));
  const minimum = Math.max(
    0,
    Math.round(Number.isFinite(controls?.minIterations) ? controls!.minIterations : fallback),
  );
  const maximum = Math.max(
    minimum,
    Math.round(Number.isFinite(controls?.maxIterations) ? controls!.maxIterations : fallback),
  );
  const tolerance = Math.max(0, Number.isFinite(controls?.tolerance) ? controls!.tolerance : 0);
  return { minimum, maximum, tolerance };
}

/** Coarse correction always retains at least one smoothing pass and a finite bottom solve. @internal */
export function normalizeMultigridOptions(options?: {
  preSmooth?: number;
  postSmooth?: number;
  coarseIterations?: number;
}) {
  const count = (value: number | undefined, minimum: number, fallback: number) =>
    Math.round(Math.min(256, Math.max(minimum, Number.isFinite(value) ? value! : fallback)));
  const preSmooth = count(options?.preSmooth, 0, 2);
  const postSmooth = count(options?.postSmooth, 0, 4);
  return {
    preSmooth,
    postSmooth: preSmooth + postSmooth > 0 ? postSmooth : 1,
    coarseIterations: count(options?.coarseIterations, 1, 12),
  };
}
