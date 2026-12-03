import * as THREE from 'three';
import type Particle from '../../core/Particle';
import type ParticleSystem from '../../core/ParticleSystem';

/** Projector-space footprint deformation. Skew components are shear coefficients; angles are radians. */
export interface DecalWarp {
  scale?: THREE.Vector2;
  rotation?: number;
  skew?: THREE.Vector2;
  perspective?: THREE.Vector2;
}

export type DecalWarpSampler = ((particle: Particle, ray: THREE.Ray, hit: THREE.Intersection) => DecalWarp) & {
  /** Optional compact GPU metadata preparation for CPU placement samplers. */
  prepareReadback?: (particles: Particle[], system: ParticleSystem) => Promise<void>;
};
export type DecalWarpInput = DecalWarp | DecalWarpSampler;
const composed = new WeakMap<DecalWarp, THREE.Matrix3>();
const placementFrames = new WeakMap<Particle, THREE.Matrix4>();
const placementProjectors = new WeakMap<Particle, {
  rotation: number; size: THREE.Vector2; position?: THREE.Vector3;
}>();

/** Forward map on centered unit UVs. Combined warps retain their exact matrix rather than decomposing it. */
export function decalWarpMatrix(warp: DecalWarp): THREE.Matrix3 {
  const stored = composed.get(warp);
  if (stored) return stored.clone();
  const scale = warp.scale ?? new THREE.Vector2(1, 1),
    skew = warp.skew ?? new THREE.Vector2();
  const perspective = warp.perspective ?? new THREE.Vector2(),
    angle = warp.rotation ?? 0;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return new THREE.Matrix3()
    .set(c, -s, 0, s, c, 0, 0, 0, 1)
    .multiply(new THREE.Matrix3().set(1, skew.x, 0, skew.y, 1, 0, 0, 0, 1))
    .multiply(new THREE.Matrix3().set(scale.x, 0, 0, 0, scale.y, 0, 0, 0, 1))
    .multiply(new THREE.Matrix3().set(1, 0, 0, 0, 1, 0, perspective.x, perspective.y, 1));
}

export function sampleDecalWarp(
  warp: DecalWarpInput | undefined,
  particle: Particle,
  ray: THREE.Ray,
  hit: THREE.Intersection,
  system?: ParticleSystem,
  projectionRotation?: number,
  projectionSize?: THREE.Vector3,
  projectionPosition?: THREE.Vector3,
): THREE.Matrix3 {
  const previousProjector = placementProjectors.get(particle);
  if (projectionRotation !== undefined) placementProjectors.set(particle, { rotation: projectionRotation,
    size: new THREE.Vector2(projectionSize?.x ?? 1, projectionSize?.y ?? 1), position: projectionPosition });
  const previous = placementFrames.get(particle);
  if (system) placementFrames.set(particle, system.getSimulationToWorldMatrix());
  try {
    const matrix = decalWarpMatrix(typeof warp === 'function' ? warp(particle, ray, hit) : (warp ?? {}));
    if (projectionRotation === undefined) return matrix;
    // Geometry keeps its rolled projector, but the warp acts after base rotation in the fixed surface frame.
    // Conjugate by S^-1 R S to include rectangular projector dimensions, not just square textures.
    const sx = projectionSize?.x ?? 1, sy = projectionSize?.y ?? 1;
    const c = Math.cos(projectionRotation), s = Math.sin(projectionRotation);
    const base = new THREE.Matrix3().set(c, -s * sy / sx, 0, s * sx / sy, c, 0, 0, 0, 1);
    return base.clone().invert().multiply(matrix).multiply(base);
  } finally {
    if (previousProjector === undefined) placementProjectors.delete(particle);
    else placementProjectors.set(particle, previousProjector);
    if (system) {
      if (previous) placementFrames.set(particle, previous);
      else placementFrames.delete(particle);
    }
  }
}

/** Bound the actual transformed square. Poles/singular transforms safely reject placement. */
export function decalWarpBounds(matrix: THREE.Matrix3): THREE.Box2 | undefined {
  if (!matrix.elements.every(Number.isFinite) || Math.abs(matrix.determinant()) < 1e-8) return;
  const bounds = new THREE.Box2(),
    denominator = [];
  for (const x of [-0.5, 0.5])
    for (const y of [-0.5, 0.5]) {
      const p = new THREE.Vector3(x, y, 1).applyMatrix3(matrix);
      denominator.push(p.z);
      if (Math.abs(p.z) < 1e-5) return;
      bounds.expandByPoint(new THREE.Vector2(p.x / p.z, p.y / p.z));
    }
  if (Math.min(...denominator) < 0 && Math.max(...denominator) > 0) return;
  if (!bounds.min.toArray().concat(bounds.max.toArray()).every(Number.isFinite)) return;
  return bounds;
}

/** Normal in world space, matching DecalGeometry's projector orientation convention. */
export function decalHitNormal(hit: THREE.Intersection): THREE.Vector3 {
  const normal = (hit.normal ?? hit.face?.normal ?? new THREE.Vector3(0, 0, 1)).clone();
  if (hit.face && normal.dot(hit.face.normal) < 0) normal.negate();
  return normal.applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
}

/** Stretch the tangent footprint using either ray incidence or world-space tangential speed. */
function incidenceWarp(
  particle: Particle,
  direction: THREE.Vector3,
  hit: THREE.Intersection,
  maxStretch: number,
  velocityFactor?: number,
): DecalWarp {
  if (!direction.toArray().every(Number.isFinite) || direction.lengthSq() < 1e-12) return {};
  const incoming = direction.clone();
  const normal = decalHitNormal(hit),
    incidence = Math.abs(normal.dot(incoming)) / incoming.length();
  const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  const projector = placementProjectors.get(particle);
  const roll = projector ? 0 : particle.rotation.z;
  orientation.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
  const projected = incoming.clone().applyQuaternion(orientation.invert());
  const length = Math.hypot(projected.x, projected.y);
  if (length < 1e-6) return {};
  const x = projected.x / length,
    y = projected.y / length;
  const scale = Math.min(
    maxStretch,
    velocityFactor === undefined ? 1 / Math.max(1e-6, incidence) : 1 + velocityFactor * length,
  );

  // Ray projection stays symmetric. Velocity splats keep the rear extent and extend forward instead.
  // The square's support radius bounds the denominator even for diagonal motion at the stretch cap.
  const c = Math.cos(projector?.rotation ?? 0), s = Math.sin(projector?.rotation ?? 0);
  const support = projector
    ? (Math.abs(x * c + y * s) * projector.size.x + Math.abs(-x * s + y * c) * projector.size.y) / 2
    : (Math.abs(x) + Math.abs(y)) / 2;
  const perspective = velocityFactor === undefined ? 0 : (scale - 1) / (scale * support);
  const stretch = velocityFactor === undefined ? scale - 1 : 1 - 1 / scale;
  const result = {};
  const matrix = new THREE.Matrix3().set(
      1 + stretch * x * x,
      stretch * x * y,
      0,
      stretch * x * y,
      1 + stretch * y * y,
      0,
      -perspective * x,
      -perspective * y,
      1,
    );
  if (projector) {
    const size = new THREE.Matrix3().set(projector.size.x, 0, 0, 0, projector.size.y, 0, 0, 0, 1);
    matrix.premultiply(size.clone().invert()).multiply(size);
  }
  composed.set(result, matrix);
  return result;
}

export const decalWarps = {
  Scale: (scale: THREE.Vector2 | number): DecalWarp => ({
    scale: typeof scale === 'number' ? new THREE.Vector2(scale, scale) : scale.clone(),
  }),
  Rotate: (rotation: number): DecalWarp => ({ rotation }),
  Skew: (skew: THREE.Vector2): DecalWarp => ({ skew: skew.clone() }),
  Perspective: (perspective: THREE.Vector2): DecalWarp => ({ perspective: perspective.clone() }),
  /** Stretch along the placement ray. maxStretch caps the length multiplier (default 4, minimum 1). */
  FromRay(maxStretch = 4): DecalWarpSampler {
    const limit = Number.isFinite(maxStretch) ? Math.max(1, maxStretch) : 4;
    return (particle, ray, hit) => incidenceWarp(particle, ray.direction, hit, limit);
  },
  /**
   * Projectively splatter forward along world-space incoming motion, anchoring the impact and rear extent.
   * Total extent along motion scales by min(maxStretch, 1 + factor * world-space tangential speed).
   * The rear remains close to its original shape while the front stretches and flares; the footprint is off-center.
   * @param maxStretch Maximum length multiplier; defaults to 4 and is clamped to at least 1.
   * @param factor Additional stretch per world unit/second of tangential speed; defaults to 1, minimum 0.
   */
  FromVelocity(maxStretch = 4, factor = 1): DecalWarpSampler {
    const strength = Number.isFinite(factor) ? Math.max(0, factor) : 1;
    const limit = Number.isFinite(maxStretch) ? Math.max(1, maxStretch) : 4;
    return (particle, _ray, hit) => {
      const velocity = particle.velocity.clone().multiplyScalar(particle.speed);
      const frame = placementFrames.get(particle);
      if (frame) velocity.applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame));
      return incidenceWarp(particle, velocity, hit, limit, strength);
    };
  },
  /**
   * Fit the tangent footprint between two world-space points, centered halfway between them.
   * Preserve its crosswise width and do not shrink below its original length along the connection.
   * Stretch starts beyond stretchThreshold times the original footprint length. Overlap scales the
   * extra length beyond that coverage, extending both ends equally; the stretch cap can limit coverage.
   * Point vectors are read at placement time, so callers can update them between collision events.
   * Base texture rotation is applied before this deformation, as with the other warp factories.
   * @param from Previous world-space contact point.
   * @param to Current world-space contact point.
   * @param maxStretch Maximum length multiplier; defaults to 4 and is clamped to at least 1.
   * @param overlap Multiplier of required extra length; 1 fits, 1.2 adds 20% to that extension. Default/minimum 1.
   * @param stretchThreshold Nonnegative cutoff in footprint widths; default 1. Zero disables the cutoff.
   * Use 0.5 to start stretching beyond half a width. Negative/nonfinite values fall back to 1.
   */
  FromPoints(
    from: THREE.Vector3,
    to: THREE.Vector3,
    maxStretch = 4,
    overlap = 1,
    stretchThreshold = 1,
  ): DecalWarpSampler {
    const multiplier = Number.isFinite(overlap) ? Math.max(1, overlap) : 1;
    const limit = Number.isFinite(maxStretch) ? Math.max(1, maxStretch) : 4;
    const coverage = Number.isFinite(stretchThreshold) && stretchThreshold >= 0 ? stretchThreshold : 1;
    return (particle, _ray, hit) => {
      const normal = decalHitNormal(hit);
      const frame = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const projector = placementProjectors.get(particle);
      if (!projector) frame.multiply(new THREE.Quaternion()
        .setFromAxisAngle(new THREE.Vector3(0, 0, 1), particle.rotation.z));
      frame.invert();
      const delta = to.clone().sub(from).applyQuaternion(frame);
      const distance = Math.hypot(delta.x, delta.y);
      if (!delta.toArray().every(Number.isFinite) || distance < 1e-6) return {};

      // Measure the already-rotated rectangle along the connection in physical surface units.
      const x = delta.x / distance, y = delta.y / distance;
      const sx = projector?.size.x ?? 1, sy = projector?.size.y ?? 1;
      const c = Math.cos(projector?.rotation ?? 0), s = Math.sin(projector?.rotation ?? 0);
      const width = Math.abs(x * c + y * s) * sx + Math.abs(-x * s + y * c) * sy;
      // Soft/clipped edges can use less than the full footprint as their visible coverage.
      const extension = Math.max(0, distance / width - coverage);
      const stretch = Math.min(limit, 1 + extension * multiplier) - 1;
      const center = from.clone().add(to).multiplyScalar(0.5)
        .sub(projector?.position ?? hit.point).applyQuaternion(frame);
      const result = {};
      const matrix = new THREE.Matrix3().set(
        1 + stretch * x * x, stretch * x * y * sy / sx, center.x / sx,
        stretch * x * y * sx / sy, 1 + stretch * y * y, center.y / sy,
        0, 0, 1,
      );
      composed.set(result, matrix);
      return result;
    };
  },
  /** Arguments apply left to right: Combine(A, B) maps p to B * A * p. */
  Combine(...warps: readonly DecalWarpInput[]): DecalWarpSampler {
    const sampler: DecalWarpSampler = (particle, ray, hit) => {
      const matrix = new THREE.Matrix3();
      for (const warp of warps) matrix.premultiply(sampleDecalWarp(warp, particle, ray, hit));
      const result = {};
      composed.set(result, matrix);
      return result;
    };
    sampler.prepareReadback = async (particles, system) => {
      const prepare = new Set(
        warps
          .filter(warp => typeof warp === 'function')
          .map(warp => (warp as DecalWarpSampler).prepareReadback)
          .filter(Boolean),
      );
      for (const callback of prepare) await callback!(particles, system);
    };
    return sampler;
  },
};
