import * as THREE from 'three';
import type { Node } from 'three/webgpu';
import { abs, float, length, max, min, vec3 } from 'three/tsl';
import type { Vector3Input } from '../../values/valueInput.types';
import acceptVector3 from '../../values/acceptVector3';
import type { SpatialEffectOptions } from './SpatialEffect';
import { libraryCreated } from '../../utils/ownership.utils';

/**
 * Spatial-effect options describing an exact analytic volume: CPU and GPU signed distances plus a
 * low-resolution geometry that supplies bounds and helper visualization. Spread into any spatial effect's
 * options, for example `new ParticleForceField({ ...SpatialShape.Sphere(2), gravity: 1 })`. The geometry is
 * never queried for containment or distance, so no BVH is built.
 */
export type SpatialShape = Required<Pick<SpatialEffectOptions, 'geometry' | 'signedDistance' | 'signedDistanceGPU'>>;

/** Exact signed-distance option sets for common primitives, centered at the effect's local origin. */
export const SpatialShape = {
  Sphere(radius = 1): SpatialShape {
    const r = Math.max(0, radius);
    return {
      signedDistance: position => position.length() - r,
      signedDistanceGPU: position => position.length().sub(r) as Node<'float'>,
      geometry: libraryCreated(new THREE.SphereGeometry(r, 16, 12)),
    };
  },

  /** Axis-aligned box; `size` is the full extent per axis. */
  Box(size: Vector3Input = 1): SpatialShape {
    const half = acceptVector3(size).clone().multiplyScalar(0.5).max(new THREE.Vector3());
    const halfNode = vec3(half.x, half.y, half.z);
    return {
      signedDistance: position => {
        const x = Math.abs(position.x) - half.x, y = Math.abs(position.y) - half.y, z = Math.abs(position.z) - half.z;
        return Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0);
      },
      signedDistanceGPU: position => {
        const q = abs(position).sub(halfNode);
        return length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), float(0))) as Node<'float'>;
      },
      geometry: libraryCreated(new THREE.BoxGeometry(2 * half.x, 2 * half.y, 2 * half.z)),
    };
  },

  /** Capsule along local Y; `length` is the straight segment between the hemispherical caps. */
  Capsule(radius = 0.5, length = 1): SpatialShape {
    const r = Math.max(0, radius), h = Math.max(0, length) / 2;
    return {
      signedDistance: position =>
        Math.hypot(position.x, position.y - THREE.MathUtils.clamp(position.y, -h, h), position.z) - r,
      signedDistanceGPU: position => position.sub(vec3(0, position.y.clamp(-h, h), 0)).length().sub(r) as Node<'float'>,
      geometry: libraryCreated(new THREE.CapsuleGeometry(r, 2 * h, 4, 12)),
    };
  },
};
