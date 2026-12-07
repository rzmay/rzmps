import * as THREE from 'three';
import acceptVector3 from '../../values/acceptVector3';

/** Explicit depths or world-space travel; travel is converted in the selected quality lattice. */
export type SpatialGuardDepth = readonly number[] | { travel: readonly number[] };

export interface SpatialDomainOptions {
  minBounds?: number | THREE.Vector3;
  maxBounds?: number | THREE.Vector3;
  minVolumeQuality?: number;
  maxVolumeQuality?: number;
  powerOfTwoBounds?: boolean;
  cubicBounds?: boolean;
  centeredAtOrigin?: boolean;
}

export interface SpatialGridDomain {
  target: THREE.Box3;
  bounds: THREE.Box3;
  gridDimensions: THREE.Vector3;
  brickDimensions: THREE.Vector3;
  cellSize: number;
  brickSize: number;
  equivalentVolumeSide: number;
  qualitySide: number;
  hardCapBreach: boolean;
}

/** Physical bounds are nonnegative per axis; NaN components use the documented fallback. */
export function boundsVector(value: number | THREE.Vector3 | undefined, fallback: number): THREE.Vector3 {
  const result = acceptVector3(value ?? fallback).clone();
  return result.set(...result.toArray().map(component =>
    Number.isNaN(component) ? fallback : Math.max(0, component)) as [number, number, number]);
}

/**
 * Keeps volume quality limits positive and ordered. A non-positive or non-finite minimum uses the
 * default of 2, a NaN maximum is unbounded and a maximum below the minimum is raised to it.
 */
export function normalizeQualityLimits(minimum: number | undefined, maximum: number | undefined): [number, number] {
  const low = minimum !== undefined && minimum > 0 && Number.isFinite(minimum) ? minimum : 2;
  const high = maximum === undefined || Number.isNaN(maximum) ? Infinity : Math.max(low, maximum);
  return [low, high];
}

/** Quality is derived before snapping. Cubic cells do not require a cubic world domain. */
export function createSpatialDomain(target: THREE.Box3, referenceResolution: number, cellsPerBrick: number,
  options: SpatialDomainOptions = {}, previousQuality?: number): SpatialGridDomain {
  const requested = target.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)) : target;
  // Infinite minimums are unbounded requests, so they fall back to no minimum. Maximums are raised to
  // the minimum; the brick fit below expands a zero maximum to one brick.
  const minimum = boundsVector(options.minBounds, 0);
  minimum.set(...minimum.toArray().map(v => Number.isFinite(v) ? v : 0) as [number, number, number]);
  const maximum = boundsVector(options.maxBounds, Infinity).max(minimum);
  const center = options.centeredAtOrigin ? new THREE.Vector3() : requested.getCenter(new THREE.Vector3());
  const size = options.centeredAtOrigin
    ? new THREE.Vector3(...(['x', 'y', 'z'] as const).map(axis =>
      2 * Math.max(Math.abs(requested.min[axis]), Math.abs(requested.max[axis]))))
    : requested.getSize(new THREE.Vector3());
  const hardCapBreach = size.toArray().some((value, i) => value > maximum.getComponent(i) + 1e-6);
  size.max(minimum).min(maximum).max(new THREE.Vector3().setScalar(1e-6));
  if (options.cubicBounds) {
    size.setScalar(Math.min(Math.max(size.x, size.y, size.z), maximum.x, maximum.y, maximum.z));
  }
  const equivalentVolumeSide = Math.cbrt(size.x * size.y * size.z);
  const [minQuality, maxQuality] = normalizeQualityLimits(options.minVolumeQuality, options.maxVolumeQuality);
  // Bound implicit linear refinement by the enclosing-cube reference scale. Rectangular coverage
  // saves empty bricks without increasing samples along the longest axis as aspect ratio grows.
  // Explicit quality limits (including a fixed volumeQuality) remain authoritative.
  const referenceSide = Math.max(equivalentVolumeSide, size.x, size.y, size.z);
  const metric = THREE.MathUtils.clamp(referenceSide, minQuality, maxQuality);
  const powerOfTwo = options.powerOfTwoBounds !== false;
  const minimumTier = powerOfTwo ? 2 ** Math.ceil(Math.log2(minQuality) - 1e-6) : minQuality;
  // An interval between two power-of-two tiers resolves to the next tier above its minimum.
  const maximumTier = Math.max(minimumTier, powerOfTwo ? 2 ** Math.floor(Math.log2(maxQuality) + 1e-6) : maxQuality);
  let qualitySide = powerOfTwo ? 2 ** Math.ceil(Math.log2(metric) - 1e-6) : metric;
  // Bounds coverage is independent: keep the current tier through a bounded 10% crossing
  // in either direction, rather than letting domain growth force an immediate quality change.
  if (previousQuality && powerOfTwo && previousQuality >= minimumTier && previousQuality <= maximumTier
    && metric <= previousQuality * 1.1 && metric > previousQuality * 0.45) qualitySide = previousQuality;
  qualitySide = THREE.MathUtils.clamp(qualitySide, minimumTier, maximumTier);
  const cellSize = qualitySide / referenceResolution, brickSize = cellSize * cellsPerBrick;
  const bounds = new THREE.Box3().setFromCenterAndSize(center, size);
  const bricks = new THREE.Vector3();
  for (const axis of ['x', 'y', 'z'] as const) {
    // Limits that cannot hold a whole brick expand to the smallest brick count that satisfies the minimum.
    const minimumBricks = Math.max(1, Math.ceil(minimum[axis] / brickSize - 1e-6));
    const maximumBricks = Math.max(minimumBricks, Math.floor(maximum[axis] / brickSize + 1e-6));
    let low = Math.floor(bounds.min[axis] / brickSize);
    let high = Math.ceil(bounds.max[axis] / brickSize);
    const count = Math.min(maximumBricks, Math.max(minimumBricks, high - low));
    if (count !== high - low) low = Math.floor(center[axis] / brickSize - count / 2);
    high = low + count;
    bounds.min[axis] = low * brickSize; bounds.max[axis] = high * brickSize;
    bricks[axis] = count;
  }
  return { target: requested.clone(), bounds, brickDimensions: bricks,
    gridDimensions: bricks.clone().multiplyScalar(cellsPerBrick),
    cellSize, brickSize, equivalentVolumeSide, qualitySide, hardCapBreach };
}

/** Occupancy alone chooses quality; final guards never feed snapped allocation back into that choice. */
export function createGuardedSpatialDomain(occupied: THREE.Box3, referenceResolution: number, cellsPerBrick: number,
  options: SpatialDomainOptions, previousQuality?: number, guardBricks?: SpatialGuardDepth): SpatialGridDomain {
  const nominal = createSpatialDomain(occupied, referenceResolution, cellsPerBrick, options);
  const required = occupied.clone();
  for (let face = 0; face < 6; face++) {
    const axis = (['x', 'y', 'z'] as const)[Math.floor(face / 2)];
    const travel = guardBricks && 'travel' in guardBricks ? guardBricks.travel[face] ?? 0 : 0;
    const padding = Math.max(nominal.brickSize, Number.isFinite(travel) ? travel : 0);
    required[face % 2 ? 'max' : 'min'][axis] += (face % 2 ? 1 : -1) * padding;
  }
  const quality = createSpatialDomain(required, referenceResolution, cellsPerBrick, options, previousQuality);
  // Rebuild the guard in the selected lattice without another quality decision.
  const guarded = occupied.clone();
  for (let face = 0; face < 6; face++) {
    const axis = (['x', 'y', 'z'] as const)[Math.floor(face / 2)];
    const requested = guardBricks && 'travel' in guardBricks
      ? (guardBricks.travel[face] ?? 0) / quality.brickSize : guardBricks?.[face] ?? 1;
    const depth = Number.isFinite(requested) ? Math.max(1, Math.ceil(requested)) : 1;
    guarded[face % 2 ? 'max' : 'min'][axis] += (face % 2 ? 1 : -1) * depth * quality.brickSize;
  }
  const domain = createSpatialDomain(guarded, referenceResolution, cellsPerBrick,
    { ...options, minBounds: options.minBounds, maxBounds: options.maxBounds,
      minVolumeQuality: quality.qualitySide, maxVolumeQuality: quality.qualitySide });
  domain.hardCapBreach ||= nominal.hardCapBreach || quality.hardCapBreach;
  domain.target.copy(required);
  domain.equivalentVolumeSide = quality.equivalentVolumeSide;
  return domain;
}
