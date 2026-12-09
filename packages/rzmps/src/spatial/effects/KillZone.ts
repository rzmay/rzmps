import Particle from '../../core/Particle';
import SpatialEffect, {
  type SpatialEffectModifier,
  type SpatialEffectOptions,
} from './SpatialEffect';
import * as THREE from 'three';
import Priority from '../../enums/Priority';
import { float, If } from 'three/tsl';
import type { GPUSpatialEffectType } from './gpu/GPUSpatialEffectRegistry';
import { libraryCreated } from '../../utils/ownership.utils';

export type KillZoneOptions = SpatialEffectOptions;
type BoxGeometryArgs = ConstructorParameters<typeof THREE.BoxGeometry>;
type SphereGeometryArgs = ConstructorParameters<typeof THREE.SphereGeometry>;
type ConeGeometryArgs = ConstructorParameters<typeof THREE.ConeGeometry>;
type TorusGeometryArgs = ConstructorParameters<typeof THREE.TorusGeometry>;

const KILL_ZONE_GPU_SPATIAL_TYPE: GPUSpatialEffectType = {
  key: 'rzmps.kill-zone.v1',
  parameterLayout: {
    id: 'rzmps.kill-zone.params.v1',
    fields: SpatialEffect.GPU_INFLUENCE_FIELDS,
  },
  testGPU: (particle, _context, params) => SpatialEffect.testGPUInfluence(particle, params),
  modifyGPU(particle, _deltaTime, _context, _params, strength) {
    If(strength.greaterThan(float(0)), () => {
      particle.realtime.assign(particle.lifetime.mul(1000).add(1));
    });
  },
};

// Super simple implementation -- just a spatial effect whose modifier calls particle.kill()
// Exists mainly as a shortcut rather than any sophisticated implementation
/** Volume that expires matching particles through the normal lifecycle rather than directly splicing the population. */
class KillZone extends SpatialEffect {
  /** @deprecated Primitive-shape batch; kill zones now evaluate their geometry. Retained for custom use. */
  static get GPU_SPATIAL_TYPE(): GPUSpatialEffectType {
    return KILL_ZONE_GPU_SPATIAL_TYPE;
  }

  static Box(
    modify: SpatialEffectModifier | null,
    options: Partial<KillZoneOptions> | null,
    ...args: BoxGeometryArgs
  ): KillZone;
  static Box(
    options?: Partial<KillZoneOptions>,
    ...args: BoxGeometryArgs
  ): KillZone;
  static Box(
    ...args: BoxGeometryArgs
  ): KillZone;
  static Box(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): KillZone {
    const { options, geometryArgs } = KillZone.resolveFactoryArgs<BoxGeometryArgs>(
      first,
      second,
      args,
    );
    return new KillZone({ ...options, geometry: libraryCreated(new THREE.BoxGeometry(...geometryArgs)) });
  }

  static Sphere(
    modify: SpatialEffectModifier | null,
    options: Partial<KillZoneOptions> | null,
    ...args: SphereGeometryArgs
  ): KillZone;
  static Sphere(
    options?: Partial<KillZoneOptions>,
    ...args: SphereGeometryArgs
  ): KillZone;
  static Sphere(
    ...args: SphereGeometryArgs
  ): KillZone;
  static Sphere(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): KillZone {
    const { options, geometryArgs } = KillZone.resolveFactoryArgs<SphereGeometryArgs>(
      first,
      second,
      args,
    );
    return new KillZone({ ...options, geometry: libraryCreated(new THREE.SphereGeometry(...geometryArgs)) });
  }

  static Cone(
    modify: SpatialEffectModifier | null,
    options: Partial<KillZoneOptions> | null,
    ...args: ConeGeometryArgs
  ): KillZone;
  static Cone(
    options?: Partial<KillZoneOptions>,
    ...args: ConeGeometryArgs
  ): KillZone;
  static Cone(
    ...args: ConeGeometryArgs
  ): KillZone;
  static Cone(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): KillZone {
    const { options, geometryArgs } = KillZone.resolveFactoryArgs<ConeGeometryArgs>(
      first,
      second,
      args,
    );
    return new KillZone({ ...options, geometry: libraryCreated(new THREE.ConeGeometry(...geometryArgs)) });
  }

  static Torus(
    modify: SpatialEffectModifier | null,
    options: Partial<KillZoneOptions> | null,
    ...args: TorusGeometryArgs
  ): KillZone;
  static Torus(
    options?: Partial<KillZoneOptions>,
    ...args: TorusGeometryArgs
  ): KillZone;
  static Torus(
    ...args: TorusGeometryArgs
  ): KillZone;
  static Torus(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): KillZone {
    const { options, geometryArgs } = KillZone.resolveFactoryArgs<TorusGeometryArgs>(
      first,
      second,
      args,
    );
    return new KillZone({ ...options, geometry: libraryCreated(new THREE.TorusGeometry(...geometryArgs)) });
  }

  private static resolveFactoryArgs<T extends unknown[]>(
    first: unknown,
    second: unknown,
    rest: unknown[],
  ): { options: Partial<KillZoneOptions>; geometryArgs: T } {
    if (typeof first === 'function' || first === null) {
      return {
        options: (second && typeof second === 'object' && !Array.isArray(second)
          ? second as Partial<KillZoneOptions>
          : {}) ?? {},
        geometryArgs: rest as T,
      };
    }

    return {
      options: first && typeof first === 'object' && !Array.isArray(first)
        ? first as Partial<KillZoneOptions>
        : {},
      geometryArgs: (
        first && typeof first === 'object' && !Array.isArray(first)
          ? (second === undefined ? rest : [second, ...rest])
          : [first, second, ...rest].filter((value) => value !== undefined)
      ) as T,
    };
  }

  constructor(options: Partial<KillZoneOptions> = {}) {
    super((particle: Particle) => {
      particle.kill();
    }, {
      priority: Priority.Permanent,
      ...options,
      // Kill state is discrete; any positive spatial strength is a hit.
      automaticFeather: false,
      modifyGPU: (particle, _deltaTime, _context, strength) => {
        If(strength.greaterThan(float(0)), () => {
          particle.realtime.assign(particle.lifetime.mul(1000).add(1));
        });
      },
    });
  }
}

export default KillZone;
