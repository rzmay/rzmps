import * as THREE from 'three';
import type { Node } from 'three/webgpu';
import Particle from '../../core/Particle';
import type ParticleSystem from '../../core/ParticleSystem';
import type { DynamicValue } from '../../values/dynamicValue.types';
import evaluateDynamicNumber from '../../values/evaluateDynamicNumber';
import evaluateDynamicVector from '../../values/evaluateDynamicVector';
import type { StrictMultiple } from '../../types/multiple.types';
import type { Tag } from '../../types/tag.types';
import SpatialEffect, {
  type SpatialEffectModifier,
  type SpatialEffectOptions,
} from './SpatialEffect';
import Priority from '../../enums/Priority';
import { cross, float, vec3 } from 'three/tsl';
import {
  evaluateDynamicNumberGPU,
  evaluateDynamicVectorGPU,
} from '../../values/GPUDynamicParameterStore';
import type { GPUParticleLike } from '../../simulation/gpu/Particle';
import type { GPUSpatialEffectType } from './gpu/GPUSpatialEffectRegistry';
import { libraryCreated } from '../../utils/ownership.utils';

export interface ForceFieldOptions extends SpatialEffectOptions {
    direction: DynamicValue<THREE.Vector3>;
    gravity: DynamicValue<number>;
    rotationSpeed: DynamicValue<number>;
    rotationAttraction: DynamicValue<number>;
    drag: DynamicValue<number>;
    multiplier: DynamicValue<number>;
    radialFalloff: boolean;
    radialFalloffEasing: (falloff: number) => number;
    tags: StrictMultiple<Tag>;
}

type BoxGeometryArgs = ConstructorParameters<typeof THREE.BoxGeometry>;
type SphereGeometryArgs = ConstructorParameters<typeof THREE.SphereGeometry>;
type ConeGeometryArgs = ConstructorParameters<typeof THREE.ConeGeometry>;
type TorusGeometryArgs = ConstructorParameters<typeof THREE.TorusGeometry>;

const identityFalloff = (falloff: number): number => falloff;

const FORCE_FIELD_GPU_SPATIAL_TYPE: GPUSpatialEffectType = {
  key: 'rzmps.particle-force-field.v1',
  parameterLayout: {
    id: 'rzmps.particle-force-field.params.v1',
    fields: [
      ...SpatialEffect.GPU_INFLUENCE_FIELDS,
      { name: 'center', type: 'vec3' },
      { name: 'direction', type: 'vec3' },
      { name: 'rotationAxis', type: 'vec3' },
      { name: 'gravity', type: 'float' },
      { name: 'rotationSpeed', type: 'float' },
      { name: 'rotationAttraction', type: 'float' },
      { name: 'drag', type: 'float' },
      { name: 'multiplier', type: 'float' },
    ],
  },
  testGPU: (particle, _context, params) => SpatialEffect.testGPUInfluence(particle, params),
  modifyGPU(particle, deltaTime, _context, params, strength) {
    const center = params.vec3('center');
    const toCenter = center.sub(particle.position);
    const distance = toCenter.length();
    const safeToCenter = toCenter.div(distance.max(float(Number.EPSILON)));
    let force: Node<'vec3'> = params.vec3('direction');

    const gravity = params.float('gravity');
    const gravityForce = safeToCenter.mul(gravity);
    force = force.add(
      distance.greaterThan(float(Number.EPSILON)).select(gravityForce, vec3(0, 0, 0)),
    );

    const fromCenter = particle.position.sub(center);
    const tangent = cross(params.vec3('rotationAxis'), fromCenter);
    const tangentLength = tangent.length();
    const safeTangent = tangent.div(tangentLength.max(float(Number.EPSILON)));
    const tangentForce = safeTangent.mul(params.float('rotationSpeed'));
    force = force.add(
      tangentLength.greaterThan(float(Number.EPSILON)).select(tangentForce, vec3(0, 0, 0)),
    );

    const attractionForce = safeToCenter.mul(params.float('rotationAttraction'));
    force = force.add(
      distance.greaterThan(float(Number.EPSILON)).select(attractionForce, vec3(0, 0, 0)),
    );

    force = force.add(particle.velocity.mul(params.float('drag').negate()));

    const mass = particle.mass.greaterThan(float(0)).select(
      particle.mass,
      float(1),
    ) as Node<'float'>;

    particle.velocity.assign(
      particle.velocity.add(
        force
          .mul(strength)
          .mul(params.float('multiplier'))
          .mul(deltaTime)
          .div(mass),
      ),
    );
  },
};

/** Scene-space force modifier combining direction, attraction, rotation, and drag with delta-time scaling. */
class ParticleForceField extends SpatialEffect {
  /** @deprecated Primitive-shape batch; force fields now evaluate their geometry. Retained for custom use. */
  static get GPU_SPATIAL_TYPE(): GPUSpatialEffectType {
    return FORCE_FIELD_GPU_SPATIAL_TYPE;
  }

  static Box(
    modify: SpatialEffectModifier | null,
    options: Partial<ForceFieldOptions> | null,
    ...args: BoxGeometryArgs
  ): ParticleForceField;
  static Box(
    options?: Partial<ForceFieldOptions>,
    ...args: BoxGeometryArgs
  ): ParticleForceField;
  static Box(
    ...args: BoxGeometryArgs
  ): ParticleForceField;
  static Box(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): ParticleForceField {
    const { options, geometryArgs } = ParticleForceField.resolveFactoryArgs<BoxGeometryArgs>(
      first,
      second,
      args,
    );
    return new ParticleForceField({ ...options, geometry: libraryCreated(new THREE.BoxGeometry(...geometryArgs)) });
  }

  static Sphere(
    modify: SpatialEffectModifier | null,
    options: Partial<ForceFieldOptions> | null,
    ...args: SphereGeometryArgs
  ): ParticleForceField;
  static Sphere(
    options?: Partial<ForceFieldOptions>,
    ...args: SphereGeometryArgs
  ): ParticleForceField;
  static Sphere(
    ...args: SphereGeometryArgs
  ): ParticleForceField;
  static Sphere(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): ParticleForceField {
    const { options, geometryArgs } = ParticleForceField.resolveFactoryArgs<SphereGeometryArgs>(
      first,
      second,
      args,
    );
    return new ParticleForceField({
      ...options,
      geometry: libraryCreated(new THREE.SphereGeometry(...geometryArgs)),
    });
  }

  static Cone(
    modify: SpatialEffectModifier | null,
    options: Partial<ForceFieldOptions> | null,
    ...args: ConeGeometryArgs
  ): ParticleForceField;
  static Cone(
    options?: Partial<ForceFieldOptions>,
    ...args: ConeGeometryArgs
  ): ParticleForceField;
  static Cone(
    ...args: ConeGeometryArgs
  ): ParticleForceField;
  static Cone(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): ParticleForceField {
    const { options, geometryArgs } = ParticleForceField.resolveFactoryArgs<ConeGeometryArgs>(
      first,
      second,
      args,
    );
    return new ParticleForceField({ ...options, geometry: libraryCreated(new THREE.ConeGeometry(...geometryArgs)) });
  }

  static Torus(
    modify: SpatialEffectModifier | null,
    options: Partial<ForceFieldOptions> | null,
    ...args: TorusGeometryArgs
  ): ParticleForceField;
  static Torus(
    options?: Partial<ForceFieldOptions>,
    ...args: TorusGeometryArgs
  ): ParticleForceField;
  static Torus(
    ...args: TorusGeometryArgs
  ): ParticleForceField;
  static Torus(
    first?: unknown,
    second?: unknown,
    ...args: unknown[]
  ): ParticleForceField {
    const { options, geometryArgs } = ParticleForceField.resolveFactoryArgs<TorusGeometryArgs>(
      first,
      second,
      args,
    );
    return new ParticleForceField({ ...options, geometry: libraryCreated(new THREE.TorusGeometry(...geometryArgs)) });
  }

  private static resolveFactoryArgs<T extends unknown[]>(
    first: unknown,
    second: unknown,
    rest: unknown[],
  ): { options: Partial<ForceFieldOptions>; geometryArgs: T } {
    if (typeof first === 'function' || first === null) {
      return {
        options: (second && typeof second === 'object' && !Array.isArray(second)
          ? second as Partial<ForceFieldOptions>
          : {}) ?? {},
        geometryArgs: rest as T,
      };
    }

    return {
      options: first && typeof first === 'object' && !Array.isArray(first)
        ? first as Partial<ForceFieldOptions>
        : {},
      geometryArgs: (
        first && typeof first === 'object' && !Array.isArray(first)
          ? (second === undefined ? rest : [second, ...rest])
          : [first, second, ...rest].filter((value) => value !== undefined)
      ) as T,
    };
  }

  direction?: DynamicValue<THREE.Vector3>;
  gravity?: DynamicValue<number>;

  rotationSpeed?: DynamicValue<number>;
  rotationAttraction?: DynamicValue<number>;

  drag?: DynamicValue<number>;
  multiplier: DynamicValue<number> = 1;
  radialFalloff = false;
  radialFalloffEasing: (falloff: number) => number;

  // Scratch storage for CPU force evaluation; no per-particle allocation.
  private readonly _force = new THREE.Vector3();
  private readonly _position = new THREE.Vector3();
  private readonly _toCenter = new THREE.Vector3();
  private readonly _fromCenter = new THREE.Vector3();
  private readonly _scratch = new THREE.Vector3();
  private readonly _localPosition = new THREE.Vector3();
  private readonly _worldQuaternion = new THREE.Quaternion();
  /**
   * Volume geometry; a unit sphere when none was supplied. A field defined only by `signedDistance` has no
   * geometry, and this returns undefined so bounds and GPU batching do not treat it as a sphere.
   */
  override get geometry(): THREE.BufferGeometry {
    if (!super.geometry && this.signedDistance) return undefined as unknown as THREE.BufferGeometry;
    return super.geometry ?? new THREE.SphereGeometry();
  }

  override set geometry(value: THREE.BufferGeometry) {
    super.geometry = value;
  }

  constructor(options: Partial<ForceFieldOptions> = {}) {
    super(null, {
      ...options,
      // A signed distance replaces the default sphere geometry.
      geometry: options.geometry ?? (options.signedDistance ? undefined : libraryCreated(new THREE.SphereGeometry())),
      priority: options.priority ?? Priority.Permanent,
      // Force fields apply spatial strength directly to force accumulation.
      automaticFeather: false,
      modifyGPU: (particle, deltaTime, context, strength) => {
        const center = this.getGPUEffectPosition();
        const toCenter = center.sub(particle.position);
        const distance = toCenter.length();
        const safeToCenter = toCenter.div(distance.max(float(Number.EPSILON)));
        let force: Node<'vec3'> = vec3(0, 0, 0);

        if (this.direction !== undefined) {
          force = force.add(this.getGPULocalDirection(
            evaluateDynamicVectorGPU(
              this.direction,
              particle.time,
              new THREE.Vector3(),
              particle.index,
            ),
          ));
        }

        if (this.gravity !== undefined) {
          const gravityForce = safeToCenter.mul(evaluateDynamicNumberGPU(
            this.gravity,
            particle.time,
            0,
            particle.index,
          ));

          force = force.add(
            distance.greaterThan(float(Number.EPSILON)).select(gravityForce, vec3(0, 0, 0)),
          );
        }

        if (this.rotationSpeed !== undefined) {
          const fromCenter = particle.position.sub(center);
          const tangent = cross(
            this.getGPULocalDirection(vec3(0, 1, 0)),
            fromCenter,
          );
          const tangentLength = tangent.length();
          const safeTangent = tangent.div(tangentLength.max(float(Number.EPSILON)));
          const tangentForce = safeTangent.mul(evaluateDynamicNumberGPU(
            this.rotationSpeed,
            particle.time,
            0,
            particle.index,
          ));

          force = force.add(
            tangentLength.greaterThan(float(Number.EPSILON)).select(tangentForce, vec3(0, 0, 0)),
          );
        }

        if (this.rotationAttraction !== undefined) {
          const attractionForce = safeToCenter.mul(evaluateDynamicNumberGPU(
            this.rotationAttraction,
            particle.time,
            0,
            particle.index,
          ));

          force = force.add(
            distance.greaterThan(float(Number.EPSILON)).select(attractionForce, vec3(0, 0, 0)),
          );
        }

        if (this.drag !== undefined) {
          force = force.add(
            particle.velocity.mul(evaluateDynamicNumberGPU(
              this.drag,
              particle.time,
              0,
              particle.index,
            ).negate()),
          );
        }

        const multiplier = evaluateDynamicNumberGPU(
          this.multiplier,
          particle.time,
          1,
          particle.index,
        );
        const falloff = this.radialFalloff
          ? this.getFalloffGPU(particle)
          : float(1);
        const mass = particle.mass.greaterThan(float(0)).select(
          particle.mass,
          float(1),
        ) as Node<'float'>;

        particle.velocity.assign(
          particle.velocity.add(
            force
              .mul(strength)
              .mul(falloff)
              .mul(multiplier)
              .mul(deltaTime)
              .div(mass),
          ),
        );
      },
    });

    this.direction = options.direction;
    this.gravity = options.gravity;
    this.rotationSpeed = options.rotationSpeed;
    this.rotationAttraction = options.rotationAttraction;
    this.drag = options.drag;
    this.multiplier = options.multiplier ?? this.multiplier;
    this.radialFalloffEasing = options.radialFalloffEasing ?? identityFalloff;
    this.radialFalloff = options.radialFalloff ?? Boolean(options.radialFalloffEasing);
  }

  writeStaticGPUParameters(target: Float32Array, offset: number, system: ParticleSystem): void {
    this.writeGPUInfluenceParameters(target, offset, system);
    const center = this.getWorldPosition(new THREE.Vector3());
    if (system.simulationSpace !== 'world') {
      system.updateWorldMatrix(true, false);
      system.worldToSimulation(center);
    }

    const direction = this.direction instanceof THREE.Vector3 ? this.direction : new THREE.Vector3();
    const effectRotation = this.getWorldQuaternion(new THREE.Quaternion());
    direction.applyQuaternion(effectRotation);
    const rotationAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(effectRotation);
    if (system.simulationSpace !== 'world') {
      const inverseSystemRotation = system.getSimulationWorldQuaternion(new THREE.Quaternion()).invert();
      direction.applyQuaternion(inverseSystemRotation);
      rotationAxis.applyQuaternion(inverseSystemRotation);
    }
    const slot = offset + SpatialEffect.GPU_INFLUENCE_ALIGNED_SIZE
    target[slot] = center.x;
    target[slot + 1] = center.y;
    target[slot + 2] = center.z;
    target[slot + 3] = 0;
    target[slot + 4] = direction.x;
    target[slot + 5] = direction.y;
    target[slot + 6] = direction.z;
    target[slot + 7] = 0;
    target[slot + 8] = rotationAxis.x;
    target[slot + 9] = rotationAxis.y;
    target[slot + 10] = rotationAxis.z;
    target[slot + 11] = 0;
    target[slot + 12] = typeof this.gravity === 'number' ? this.gravity : 0;
    target[slot + 13] = typeof this.rotationSpeed === 'number' ? this.rotationSpeed : 0;
    target[slot + 14] = typeof this.rotationAttraction === 'number' ? this.rotationAttraction : 0;
    target[slot + 15] = typeof this.drag === 'number' ? this.drag : 0;
    target[slot + 16] = typeof this.multiplier === 'number' ? this.multiplier : 1;
  }

  protected override _modifyParticle(
    particle: Particle,
    deltaTime: number,
    particleSystem: ParticleSystem,
  ): void {
    const strength = this.getAcceptedStrength(particle, particleSystem);
    if (strength <= 0) return;
    const multiplier = evaluateDynamicNumber(this.multiplier, particle.time, particle.id);
    const force = this.computeForce(particle, particleSystem, strength);
    const mass = Number.isFinite(particle.mass) && particle.mass > 0
      ? particle.mass
      : 1;

    particle.velocity.addScaledVector(force, (multiplier * deltaTime) / mass);
  }

  /**
   * Queries the force this field would apply, without applying it. The result is in the particle's simulation
   * space, scaled by tags, the volume test, feather and radial falloff, but not by `multiplier`, mass or delta
   * time. The field applies its own force during simulation; call this only to inspect or reuse the value.
   */
  getForce(particle: Particle, particleSystem?: ParticleSystem, target = new THREE.Vector3()): THREE.Vector3 {
    this.updateWorldMatrix(true, false);
    try {
      const strength = this.getParticleStrength(particle, particleSystem);
      return strength <= 0 ? target.set(0, 0, 0) : target.copy(this.computeForce(particle, particleSystem, strength));
    } finally {
      this.clearTestedVolume();
    }
  }

  // Returns scratch storage reused by the next call; dynamic ranges are seeded per particle, as on GPU.
  private computeForce(
    particle: Particle,
    particleSystem: ParticleSystem | undefined,
    strength: number,
  ): THREE.Vector3 {
    const position = particleSystem
      ? this.batchParticleWorldPosition(particle, particleSystem, this._position)
      : this._position.copy(particle.position);
    const { time, id } = particle;
    const center = this.getCachedWorldPosition();
    const rotation = this.getCachedWorldQuaternion();
    const force = this._force.set(0, 0, 0);
    const toCenter = this._toCenter.subVectors(center, position);
    const distance = toCenter.length();
    const localSystem = particleSystem !== undefined && particleSystem.simulationSpace !== 'world';
    if (localSystem) particleSystem.getSimulationWorldQuaternion(this._worldQuaternion);

    if (this.direction !== undefined) {
      force.add(this._scratch.copy(evaluateDynamicVector(this.direction, time, id)).applyQuaternion(rotation));
    }

    if (this.gravity !== undefined && distance > 0) {
      force.addScaledVector(toCenter, evaluateDynamicNumber(this.gravity, time, id) / distance);
    }

    if (this.rotationSpeed !== undefined && distance > 0) {
      const tangent = this._scratch.set(0, 1, 0).applyQuaternion(rotation)
        .cross(this._fromCenter.subVectors(position, center)).normalize();
      force.addScaledVector(tangent, evaluateDynamicNumber(this.rotationSpeed, time, id));
    }

    if (this.rotationAttraction !== undefined && distance > 0) {
      force.addScaledVector(toCenter, evaluateDynamicNumber(this.rotationAttraction, time, id) / distance);
    }

    if (this.drag !== undefined) {
      const velocity = this._scratch.copy(particle.velocity);
      if (localSystem) velocity.applyQuaternion(this._worldQuaternion);
      force.addScaledVector(velocity, -evaluateDynamicNumber(this.drag, time, id));
    }

    force.multiplyScalar(this.radialFalloff ? strength * this.getFalloff(particle, position) : strength);

    if (localSystem) force.applyQuaternion(this._worldQuaternion.invert());

    return force;
  }

  private getFalloffGPU(particle: GPUParticleLike): Node<'float'> {
    const localPosition = this.getGPUParticleLocalPosition(particle);
    const depth = this.sampleSurfaceGPU(localPosition).distance.negate().max(0);
    const total = depth.add(localPosition.length());
    const falloff = total.greaterThan(0).select(depth.div(total.max(Number.EPSILON)), float(1)) as Node<'float'>;
    const oriented = this.inverted ? float(1).sub(falloff) as Node<'float'> : falloff;
    return this.radialFalloffEasing === identityFalloff ? oriented : this.easeGPU(this.radialFalloffEasing, oriented);
  }

  /**
   * One at the local origin and zero at the surface, along the ray from the origin: depth / (depth + radius),
   * where depth is the distance inside the surface. Inverted effects use the complement. Depth comes from the
   * signed distance or the same baked surface field used on GPU, and containment from this particle's volume test.
   */
  private getFalloff(particle: Particle, position: THREE.Vector3): number {
    const tested = this.getTestedVolume(particle);
    const localPosition = tested?.localPosition
      ?? this._localPosition.copy(position).applyMatrix4(this.getCachedWorldToLocal());
    const distance = this.getLocalFieldDistance(localPosition);
    const inside = tested ? tested.contains : distance <= 0;
    const depth = inside ? Math.max(-distance, 0) : 0;
    const total = depth + localPosition.length();
    const falloff = total > 0 ? depth / total : 1;
    return this.radialFalloffEasing(this.inverted ? 1 - falloff : falloff);
  }
}

export default ParticleForceField;
