import GlobalSettings from '../../core/GlobalSettings';
import { transformPointGPU } from '../../simulation/gpu/transforms.utils';
import * as THREE from 'three';
import { MeshBVH, type MeshBVHOptions } from 'three-mesh-bvh';
import tagsIntersect from '../../core/tags/tagsIntersect';
import type { Tag } from '../../types/tag.types';
import type Particle from '../../core/Particle';
import type ParticleSystem from '../../core/ParticleSystem';
import getParticleWorldPosition from '../../simulation/getParticleWorldPosition';
import SpatialEffect, {
  type SpatialEffectModifier,
  type SpatialEffectOptions,
} from './SpatialEffect';
import type { Node } from 'three/webgpu';
import { vec3 } from 'three/tsl';
import { libraryCreated } from '../../utils/ownership.utils';

// No custom test allowed here
export interface BoidAffectorOptions extends Omit<SpatialEffectOptions, 'test'> {
  weight: number;
  distance: number;
  range: number;
  bvhOptions: MeshBVHOptions;
}

enum Weight {
  Target = 1,
  Obstacle = -1,
}

const BoidWeight = Weight;

/** Scene-space flocking target or obstacle, collected by Boids modules and filtered by tags. */
class BoidAffector extends SpatialEffect {
  // Decides default range for boid affectors

  static get Weight() {
    return BoidWeight;
  }

  override get modifiesParticles(): boolean { return false; }

  static Box(
    modify: SpatialEffectModifier | null,
    options: Partial<BoidAffectorOptions> | null,
    ...args: ConstructorParameters<typeof THREE.BoxGeometry>
  ): BoidAffector;
  static Box(
    options?: Partial<BoidAffectorOptions>,
    ...args: ConstructorParameters<typeof THREE.BoxGeometry>
  ): BoidAffector;
  static Box(
    ...args: ConstructorParameters<typeof THREE.BoxGeometry>
  ): BoidAffector;
  static Box(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): BoidAffector {
    const { options, geometryArgs } = BoidAffector.resolveFactoryArgs<
      ConstructorParameters<typeof THREE.BoxGeometry>
    >(first, second, args);
    return new BoidAffector({ ...options, geometry: libraryCreated(new THREE.BoxGeometry(...geometryArgs)) });
  }

  static Sphere(
    modify: SpatialEffectModifier | null,
    options: Partial<BoidAffectorOptions> | null,
    ...args: ConstructorParameters<typeof THREE.SphereGeometry>
  ): BoidAffector;
  static Sphere(
    options?: Partial<BoidAffectorOptions>,
    ...args: ConstructorParameters<typeof THREE.SphereGeometry>
  ): BoidAffector;
  static Sphere(
    ...args: ConstructorParameters<typeof THREE.SphereGeometry>
  ): BoidAffector;
  static Sphere(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): BoidAffector {
    const resolved = BoidAffector.resolveFactoryArgs<
      ConstructorParameters<typeof THREE.SphereGeometry>
    >(first, second, args);
    return new BoidAffector({
      ...resolved.options,
      geometry: libraryCreated(new THREE.SphereGeometry(...resolved.geometryArgs)),
    });
  }

  static Cone(
    modify: SpatialEffectModifier | null,
    options: Partial<BoidAffectorOptions> | null,
    ...args: ConstructorParameters<typeof THREE.ConeGeometry>
  ): BoidAffector;
  static Cone(
    options?: Partial<BoidAffectorOptions>,
    ...args: ConstructorParameters<typeof THREE.ConeGeometry>
  ): BoidAffector;
  static Cone(
    ...args: ConstructorParameters<typeof THREE.ConeGeometry>
  ): BoidAffector;
  static Cone(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): BoidAffector {
    const resolved = BoidAffector.resolveFactoryArgs<
      ConstructorParameters<typeof THREE.ConeGeometry>
    >(first, second, args);
    return new BoidAffector({
      ...resolved.options,
      geometry: libraryCreated(new THREE.ConeGeometry(...resolved.geometryArgs)),
    });
  }

  static Torus(
    modify: SpatialEffectModifier | null,
    options: Partial<BoidAffectorOptions> | null,
    ...args: ConstructorParameters<typeof THREE.TorusGeometry>
  ): BoidAffector;
  static Torus(
    options?: Partial<BoidAffectorOptions>,
    ...args: ConstructorParameters<typeof THREE.TorusGeometry>
  ): BoidAffector;
  static Torus(
    ...args: ConstructorParameters<typeof THREE.TorusGeometry>
  ): BoidAffector;
  static Torus(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): BoidAffector {
    const resolved = BoidAffector.resolveFactoryArgs<
      ConstructorParameters<typeof THREE.TorusGeometry>
    >(first, second, args);
    return new BoidAffector({
      ...resolved.options,
      geometry: libraryCreated(new THREE.TorusGeometry(...resolved.geometryArgs)),
    });
  }

  private static resolveFactoryArgs<T extends unknown[]>(
    first: unknown,
    second: unknown,
    rest: unknown[],
  ): { options: Partial<BoidAffectorOptions>; geometryArgs: T } {
    if (typeof first === 'function' || first === null) {
      return {
        options: (second && typeof second === 'object' && !Array.isArray(second)
          ? second as Partial<BoidAffectorOptions>
          : {}) ?? {},
        geometryArgs: rest as T,
      };
    }

    return {
      options: first && typeof first === 'object' && !Array.isArray(first)
        ? first as Partial<BoidAffectorOptions>
        : {},
      geometryArgs: (
        first && typeof first === 'object' && !Array.isArray(first)
          ? (second === undefined ? rest : [second, ...rest])
          : [first, second, ...rest].filter((value) => value !== undefined)
      ) as T,
    };
  }

  weight: number;
  distance: number;
  range: number;
  bvhOptions?: MeshBVHOptions;

  private _affectorBVH?: MeshBVH;
  private _affectorBVHGeometry?: THREE.BufferGeometry;
  private localSamplePoint = new THREE.Vector3();
  private worldSamplePoint = new THREE.Vector3();
  private influenceSamplePoint = new THREE.Vector3();
  private influenceLocalPosition = new THREE.Vector3();
  private particleWorldPosition = new THREE.Vector3();
  private affectorWorldPosition = new THREE.Vector3();

  get bvh(): MeshBVH | undefined {
    if (!this.geometry) return undefined;

    if (!this._affectorBVH || this._affectorBVHGeometry !== this.geometry) {
      // Indirect keeps the geometry's triangle order, which the inherited containment BVH indexes into.
      this._affectorBVH = new MeshBVH(this.geometry, { ...this.bvhOptions, indirect: true });
      this._affectorBVHGeometry = this.geometry;
    }

    return this._affectorBVH;
  }

  constructor(options: Partial<BoidAffectorOptions> = {}) {
    super(null, {
      ...options,
      feather: 0,
      // Boids consumes this effect directly. The no-op keeps the effect GPU-compatible
      // when ParticleSystem also encounters it in the scene spatial-effect list.
      modifyGPU: () => {},
    });

    this.weight = options.weight ?? Weight.Target;
    this.distance = options.distance ?? 1;
    this.range = options.range ?? this.getDefaultRange();
    this.bvhOptions = options.bvhOptions;
  }

  matchesTags(tags?: Tag[]): boolean {
    return !this.tags?.length || tagsIntersect(this.tags, tags ?? []);
  }

  override test(particle: Particle, particleSystem: ParticleSystem): boolean {
    if (!this.matchesTags(particle.tags)) return false;
    if (!this.condition(particle)) return false;
    getParticleWorldPosition(particle, particleSystem, this.particleWorldPosition);
    if (!this.isWithinRange(this.particleWorldPosition)) return false;

    return true;
  }

  samplePoint(
    position: THREE.Vector3,
    target = new THREE.Vector3(),
    updateMatrix = true,
  ): THREE.Vector3 {
    if (updateMatrix) this.updateWorldMatrix(true, false);

    const bvh = this.bvh;

    if (!bvh) {
      return this.getWorldPosition(target);
    }

    this.localSamplePoint.copy(position);
    this.worldToLocal(this.localSamplePoint);

    const hit = bvh.closestPointToPoint(this.localSamplePoint);

    if (!hit) {
      return this.getWorldPosition(target);
    }

    this.worldSamplePoint.copy(hit.point);
    this.localToWorld(this.worldSamplePoint);

    return target.copy(this.worldSamplePoint);
  }

  getInfluenceDirection(
    position: THREE.Vector3,
    target = new THREE.Vector3(),
    updateMatrix = true,
  ): THREE.Vector3 {
    this.samplePoint(position, this.influenceSamplePoint, updateMatrix);
    target.copy(position).sub(this.influenceSamplePoint);

    if (!this.geometry || target.lengthSq() === 0) return target;

    this.influenceLocalPosition.copy(position);
    this.worldToLocal(this.influenceLocalPosition);

    const contains = this.containsWorldPosition(position, updateMatrix);
    const inside = this.inverted ? !contains : contains;
    if (inside !== this.inverted) target.multiplyScalar(-1);

    return target;
  }

  /** Returns the closest world-space surface point and approximate solid containment on GPU. */
  getGPUWorldPosition(): Node<'vec3'> {
    return transformPointGPU(vec3(0), this.getGPULocalToWorldMatrix());
  }

  samplePointGPU(worldPosition: Node<'vec3'>): {
    point: Node<'vec3'>;
    inside: Node<'bool'>;
  } {
    const local = transformPointGPU(worldPosition, this.getGPUWorldToLocalMatrix());
    if (!this.geometry) {
      return {
        point: transformPointGPU(vec3(0), this.getGPULocalToWorldMatrix()),
        inside: local.lengthSq().lessThanEqual(0),
      };
    }

    // Built-in shapes only supply geometry; every geometry uses the shared baked surface field.
    const surface = this.sampleSurfaceGPU(local);
    return {
      point: transformPointGPU(surface.point, this.getGPULocalToWorldMatrix()),
      inside: surface.distance.lessThan(0),
    };
  }

  private isWithinRange(position: THREE.Vector3): boolean {
    this.affectorWorldPosition.setFromMatrixPosition(this.matrixWorld);

    return position.distanceToSquared(this.affectorWorldPosition)
      <= this.range * this.range;
  }

  private getDefaultRange(): number {
    // Default range can be approximated from weight and bounding box
    const influenceRange = Math.sqrt(
      Math.abs(this.weight) / GlobalSettings.BOID_RANGE_INFLUENCE_THRESHOLD,
    );

    if (!this.geometry) return influenceRange;

    this.geometry.computeBoundingBox();

    const box = this.geometry.boundingBox;
    if (!box) return influenceRange;

    const geometryRadius = Math.max(
      box.min.length(),
      box.max.length(),
    );

    return geometryRadius + influenceRange;
  }
}

export default BoidAffector;
