/** Normalizes a numeric tuning value without propagating non-finite input into GPU uniforms. */
export function clampFinite(value: number, minimum: number, maximum: number, fallback: number): number {
  return Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : fallback));
}

/** Keeps a remapping interval finite and strictly increasing. */
export function normalizeRange(
  range: readonly [number, number],
  fallback: readonly [number, number] = [0, 1],
  minimum = -Infinity,
): [number, number] {
  const low = clampFinite(range[0], minimum, Infinity, fallback[0]);
  const high = Number.isFinite(range[1]) && range[1] > low ? range[1] : low + (fallback[1] - fallback[0]);
  return [low, high];
}
