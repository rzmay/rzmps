import { GeometryUpdatePolicy } from '../../enums/GeometryUpdatePolicy';
import Benchmarks from '../../core/Benchmarks';
import getAttributeVersion from '../../utils/getAttributeVersion';
import { transformPointGPU } from '../../simulation/gpu/transforms.utils';
import * as THREE from 'three';
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh';
import type { Node } from 'three/webgpu';
import { If, abs, array, float, int, ivec3, length, max, min, mix,
  texture3D, uint, uniform, vec2, vec3, vec4 } from 'three/tsl';
import Particle, { type ParticleOptions } from '../../core/Particle';
import { createSampleParticleGPU, modifyWithFeatherGPU, copyParticleValues,
  featherParticleValues } from './spatialEffectSampling.utils';
import type ParticleSystem from '../../core/ParticleSystem';
import acceptMultiple from '../../utils/acceptMultiple';
import getParticleWorldPosition from '../../simulation/getParticleWorldPosition';
import isPointInMesh from '../../utils/isPointInMesh';
import tagsIntersect from '../../core/tags/tagsIntersect';
import type { StrictMultiple } from '../../types/multiple.types';
import type { Tag } from '../../types/tag.types';
import Priority from '../../enums/Priority';
import type { GPUParticleLike, GPUParticleUpdateContext } from '../../simulation/gpu/Particle';
import { SimulationSpace } from '../../enums/SimulationSpace';
import type {
  GPUSpatialEffectType,
  GPUSpatialParameterAccessor,
  GPUSpatialParameterField,
} from './gpu/GPUSpatialEffectRegistry';

enum SpatialInfluenceShape {
  Box = 1,
  Sphere,
  Cone,
  Torus,
}

export type SpatialEffectUpdate = (particle: Particle, deltaTime: number, particleSystem: ParticleSystem) => void;

export type SpatialEffectFeatherUpdate = (
  particle: Particle,
  deltaTime: number,
  particleSystem: ParticleSystem,
  /** Transition distance used to attenuate the modifier near the boundary. */
  feather: number,
) => void;

export type SpatialEffectModifier = SpatialEffectUpdate | SpatialEffectFeatherUpdate;

export type SpatialEffectGPUUpdate = (
  /** Shader-node particle view; mutate fields through TSL assignment methods. */
  particle: GPUParticleLike,
  deltaTime: Node<'float'>,
  context: GPUParticleUpdateContext,
  /** Inclusion and feather strength from zero through one. */
  strength: Node<'float'>,
) => void;

export type SpatialEffectGPUCondition = (
  particle: GPUParticleLike,
  context: GPUParticleUpdateContext,
  effect: SpatialEffect,
) => Node<'bool'>;

export type SpatialEffectGPUTest = (
  particle: GPUParticleLike,
  context: GPUParticleUpdateContext,
  effect: SpatialEffect,
) => Node<'float'>;

export type SpatialEffectFeatherEasing = (feather: number) => number;

export { GeometryUpdatePolicy } from '../../enums/GeometryUpdatePolicy';

export type SpatialEffectTest = (particle: Particle, particleSystem: ParticleSystem, effect: SpatialEffect) => boolean;

export interface SpatialEffectOptions {
  /** Local position of the effect volume. */
  position: THREE.Vector3;
  /** Local scale of the effect volume. */
  scale: THREE.Vector3;
  /** Volume geometry used for inclusion tests; transforms are applied in world space. */
  geometry: THREE.BufferGeometry;
  /** Applies the modifier outside rather than inside the selected volume. */
  inverted: boolean;
  /** Restricts the effect to particles with a matching tag. */
  tags: StrictMultiple<Tag>;
  /** Additional predicate for candidate particles. */
  condition: (particle: Particle) => boolean;
  /** Custom inclusion predicate replacing the geometry test. */
  test: SpatialEffectTest;
  /** Numeric execution phase shared with modules. */
  priority: number | Priority;
  /** World-space transition distance outside the volume. */
  feather: number;
  /** Maps the normalized boundary transition to modifier strength. */
  featherEasing: SpatialEffectFeatherEasing;
  /** Enables built-in feather application for supported modifiers. */
  automaticFeather: boolean;
  /** TSL modifier required for the effect to run during GPU simulation. */
  modifyGPU: SpatialEffectGPUUpdate | null;
  /** TSL equivalent of a custom CPU condition. */
  conditionGPU: SpatialEffectGPUCondition | null;
  /** TSL inclusion callback returning influence from zero through one. */
  testGPU: SpatialEffectGPUTest | null;
  /** Samples per axis for a custom geometry's baked GPU influence field. */
  bakedFieldResolution: number;
  /** Declares whether transforms, vertices, or neither can change after construction. */
  updatePolicy: GeometryUpdatePolicy;
}

/** Supported continuous particle deltas plus a discrete kill result. CPU results are scratch-owned. */
export type SpatialEffectDeltas = Omit<ParticleOptions, 'tags'> & { killed: boolean };
export type SpatialEffectSampleState = Partial<ParticleOptions> & { time?: number; realtime?: number; alive?: boolean };
export type SpatialEffectDeltasGPU = {
  [K in keyof SpatialEffectDeltas]: K extends 'killed' ? Node<'bool'>
    : SpatialEffectDeltas[K] extends number ? Node<'float'> : Node<'vec3'>;
};

const sampleVectors = ['position', 'orbitCenter', 'rotation', 'scale', 'velocity', 'angularVelocity',
  'scalarVelocity', 'acceleration', 'angularAcceleration', 'scalarAcceleration'] as const;
const sampleScalars = ['speed', 'alpha', 'mass', 'distortionStrength', 'lifetime'] as const;

type BoxGeometryArgs = ConstructorParameters<typeof THREE.BoxGeometry>;
type SphereGeometryArgs = ConstructorParameters<typeof THREE.SphereGeometry>;
type ConeGeometryArgs = ConstructorParameters<typeof THREE.ConeGeometry>;
type TorusGeometryArgs = ConstructorParameters<typeof THREE.TorusGeometry>;

/** Scene-space modifier volume, discovered by particle systems or collected by specialized modules. */
class SpatialEffect extends THREE.Object3D {
  readonly benchmarks = new Benchmarks();
  private readonly _systemBenchmarks = new WeakMap<ParticleSystem, Benchmarks>();
  private _hasPrimaryBenchmarkSystem = false;
  /**
   * @deprecated Parameter layout for the primitive-shape batch. Built-in effects now evaluate their
   * geometry; retained for custom batched types.
   */
  static readonly GPU_INFLUENCE_FIELDS: GPUSpatialParameterField[] = [
    { name: 'inverseRow0', type: 'vec4' },
    { name: 'inverseRow1', type: 'vec4' },
    { name: 'inverseRow2', type: 'vec4' },
    { name: 'shape', type: 'float' },
    { name: 'shapeSize', type: 'vec3' },
    { name: 'feather', type: 'float' },
    { name: 'inverted', type: 'float' },
  ];

  /** @deprecated See {@link SpatialEffect.GPU_INFLUENCE_FIELDS}. */
  static readonly GPU_INFLUENCE_ALIGNED_SIZE = 24;

  /** @deprecated Primitive-shape approximation; built-in effects evaluate their geometry instead. */
  static testGPUInfluence(particle: GPUParticleLike, params: GPUSpatialParameterAccessor): Node<'float'> {
    const position = vec4(particle.position, 1);
    const local = vec3(
      params.vec4('inverseRow0').dot(position),
      params.vec4('inverseRow1').dot(position),
      params.vec4('inverseRow2').dot(position),
    );
    const shape = params.float('shape');
    const size = params.vec3('shapeSize');

    const boxDelta = abs(local).sub(size.mul(0.5));
    const boxOutside = length(max(boxDelta, vec3(0)));
    const boxInside = min(max(boxDelta.x, max(boxDelta.y, boxDelta.z)), float(0));
    const boxDistance = boxOutside.add(boxInside);
    const sphereDistance = local.length().sub(size.x);
    const coneHalfHeight = size.y.mul(0.5).max(float(Number.EPSILON));
    const coneRadius = size.x.mul(float(0.5).sub(local.y.div(size.y.max(float(Number.EPSILON)))));
    const coneDistance = max(local.y.abs().sub(coneHalfHeight), length(local.xz).sub(coneRadius));
    const torusDistance = length(vec2(length(local.xz).sub(size.x), local.y)).sub(size.y);

    const distance = shape
      .equal(float(SpatialInfluenceShape.Box))
      .select(
        boxDistance,
        shape
          .equal(float(SpatialInfluenceShape.Sphere))
          .select(sphereDistance, shape.equal(float(SpatialInfluenceShape.Cone)).select(coneDistance, torusDistance)),
      ) as Node<'float'>;
    const inside = distance.lessThanEqual(float(0));
    const feather = params.float('feather');
    const featheredStrength = inside.select(
      float(1),
      float(1)
        .sub(distance.div(feather.max(float(Number.EPSILON))))
        .clamp(0, 1),
    );
    const strength = feather.greaterThan(float(0)).select(featheredStrength, inside.select(float(1), float(0)));
    return params
      .float('inverted')
      .greaterThan(float(0.5))
      .select(inside.select(float(0), float(1)), strength) as Node<'float'>;
  }

  static Box(
    modify: SpatialEffectModifier | null,
    options: Partial<SpatialEffectOptions> | null,
    ...args: BoxGeometryArgs
  ): SpatialEffect {
    return new SpatialEffect(modify, {
      ...(options ?? {}),
      geometry: new THREE.BoxGeometry(...args),
    });
  }

  static Sphere(
    modify: SpatialEffectModifier | null,
    options: Partial<SpatialEffectOptions> | null,
    ...args: SphereGeometryArgs
  ): SpatialEffect {
    return new SpatialEffect(modify, {
      ...(options ?? {}),
      geometry: new THREE.SphereGeometry(...args),
    });
  }

  static Cone(
    modify: SpatialEffectModifier | null,
    options: Partial<SpatialEffectOptions> | null,
    ...args: ConeGeometryArgs
  ): SpatialEffect {
    return new SpatialEffect(modify, {
      ...(options ?? {}),
      geometry: new THREE.ConeGeometry(...args),
    });
  }

  static Torus(
    modify: SpatialEffectModifier | null,
    options: Partial<SpatialEffectOptions> | null,
    ...args: TorusGeometryArgs
  ): SpatialEffect {
    return new SpatialEffect(modify, {
      ...(options ?? {}),
      geometry: new THREE.TorusGeometry(...args),
    });
  }

  static Plane(
    options: {
      position?: THREE.Vector3;
      normal?: THREE.Vector3;
      inverted?: boolean;
    } = {},
  ): SpatialEffectTest {
    const position = options.position ?? new THREE.Vector3();
    const normal = options.normal ?? new THREE.Vector3(0, 1, 0);
    const inverted = options.inverted ?? false;
    const particleWorldPosition = new THREE.Vector3();

    return (particle, particleSystem) => {
      getParticleWorldPosition(particle, particleSystem, particleWorldPosition);

      const signedDistance = particleWorldPosition.sub(position).dot(normal.clone().normalize());
      const isPositiveSide = signedDistance >= 0;

      return inverted ? !isPositiveSide : isPositiveSide;
    };
  }

  tags?: Tag[];
  condition: (particle: Particle) => boolean;
  conditionGPU?: SpatialEffectGPUCondition;
  inverted: boolean;
  priority = Priority.Transient;
  feather: number;
  automaticFeather: boolean;
  modifyGPU: SpatialEffectGPUUpdate;
  gpuSpatialType?: GPUSpatialEffectType;
  writeGPUParameters?: (target: Float32Array, offset: number, system: ParticleSystem) => void;
  featherEasing: SpatialEffectFeatherEasing;

  private sampleTags?: Tag[];
  private readonly sampleData: Record<string, unknown> = {};
  private sampleParticle?: Particle;
  private sampleBefore?: Particle;
  private sampleDefaults?: Particle;
  private sampleResult?: SpatialEffectDeltas;
  private featherBefore?: Particle;
  private featherAfter?: Particle;
  private readonly _modify: SpatialEffectUpdate | null = null;
  private readonly _modifyFeather?: SpatialEffectFeatherUpdate;
  private _testGPU?: SpatialEffectGPUTest;
  private readonly _test?: SpatialEffectTest;
  private readonly _hasCustomCondition: boolean;
  private readonly _hasCustomFeatherEasing: boolean;
  private readonly _hasCustomTest: boolean;
  private _geometry?: THREE.BufferGeometry;
  private _bvh?: MeshBVH;
  private _bvhGeometry?: THREE.BufferGeometry;
  private _bvhTopologyKey = '';
  private _bvhPositionVersion = -1;
  private localParticlePosition = new THREE.Vector3();
  private worldEffectPosition = new THREE.Vector3();
  private geometryBoundsSize = new THREE.Vector3();
  private closestPointInfo?: HitPointInfo;
  // Transforms are fixed while one population is modified; public calls outside modify() recompute them.
  private _batchSystem?: ParticleSystem;
  private readonly _batchWorldToLocal = new THREE.Matrix4();
  private readonly _batchSimulationToWorld = new THREE.Matrix4();
  private _batchSimulationIsWorld = true;
  private readonly _batchFeathers = new Map<Particle, number>();
  bakedFieldResolution: number;
  updatePolicy: GeometryUpdatePolicy;
  private _bakedFieldTexture?: THREE.Data3DTexture;
  private _bakedFieldGeometry?: THREE.BufferGeometry;
  private _bakedFieldGeometryKey = '';
  private _bakedFieldResolution = 0;
  private _version = 0;
  private readonly _bakedFieldMin = new THREE.Vector3();
  private readonly _bakedFieldSize = new THREE.Vector3(1, 1, 1);
  private readonly _gpuBakedFieldMinNode = uniform(new THREE.Vector3(), 'vec3') as Node<'vec3'> & {
    value: THREE.Vector3;
  };
  private readonly _gpuBakedFieldSizeNode = uniform(new THREE.Vector3(1, 1, 1), 'vec3') as Node<'vec3'> & {
    value: THREE.Vector3;
  };
  private readonly _gpuBakedFieldCellsNode = uniform(1, 'float') as Node<'float'> & { value: number };
  private readonly _gpuFeatherNode = uniform(0, 'float') as Node<'float'> & { value: number };
  private readonly _gpuWorldToLocalNode = uniform(new THREE.Matrix4(), 'mat4') as Node<'mat4'> & {
    value: THREE.Matrix4;
  };
  private readonly _gpuLocalToWorldNode = uniform(new THREE.Matrix4(), 'mat4') as Node<'mat4'> & {
    value: THREE.Matrix4;
  };
  private readonly _gpuSimulationToWorldNode = uniform(new THREE.Matrix4(), 'mat4') as Node<'mat4'> & {
    value: THREE.Matrix4;
  };
  private readonly _gpuLocalToSimulationNode = uniform(new THREE.Matrix4(), 'mat4') as Node<'mat4'> & {
    value: THREE.Matrix4;
  };
  private readonly _gpuLocalDirectionNode = uniform(new THREE.Matrix4(), 'mat4') as Node<'mat4'> & {
    value: THREE.Matrix4;
  };

  get version(): number {
    return this._version;
  }

  set needsUpdate(value: boolean) {
    if (value) this._version += 1;
  }

  static GPU_UNSUPPORTED: SpatialEffectGPUUpdate = () => {
    throw new Error('This spatial effect does not support GPU processing.');
  };

  set geometry(value: THREE.BufferGeometry | undefined) {
    this._bakedFieldTexture?.dispose();
    this._geometry = value;
    if (value) value.computeBoundingBox();
    this._bvh = undefined;
    this._bvhGeometry = undefined;
    this._bvhTopologyKey = '';
    this._bvhPositionVersion = -1;
    this._bakedFieldTexture = undefined;
    this._bakedFieldGeometry = undefined;
  }

  get geometry(): THREE.BufferGeometry | undefined {
    return this._geometry;
  }

  constructor(modify: SpatialEffectModifier | null, options: Partial<SpatialEffectOptions> | null = {}) {
    super();
    const resolvedOptions = options ?? {};

    if (modify && resolvedOptions.automaticFeather === false) {
      this._modifyFeather = modify as SpatialEffectFeatherUpdate;
    } else {
      this._modify = modify as SpatialEffectUpdate | null;
    }

    if (resolvedOptions.position) this.position.copy(resolvedOptions.position);
    if (resolvedOptions.scale) this.scale.copy(resolvedOptions.scale);

    this.inverted = resolvedOptions.inverted ?? false;
    this.tags = acceptMultiple(resolvedOptions.tags);
    this._hasCustomCondition = resolvedOptions.condition !== undefined;
    this._hasCustomFeatherEasing = resolvedOptions.featherEasing !== undefined;
    this._hasCustomTest = resolvedOptions.test !== undefined || resolvedOptions.testGPU !== undefined;
    this.condition = resolvedOptions.condition ?? (() => true);
    this.conditionGPU = resolvedOptions.conditionGPU ?? undefined;
    this.priority = resolvedOptions.priority ?? this.priority;
    this.feather = Math.max(resolvedOptions.feather ?? 0, 0);
    this.featherEasing = resolvedOptions.featherEasing ?? (feather => feather);
    this.automaticFeather = resolvedOptions.automaticFeather !== false;
    this.modifyGPU = resolvedOptions.modifyGPU ?? SpatialEffect.GPU_UNSUPPORTED;
    this.bakedFieldResolution = Math.max(2, Math.floor(resolvedOptions.bakedFieldResolution ?? 16));
    this.updatePolicy = resolvedOptions.updatePolicy ?? GeometryUpdatePolicy.Auto;
    this._test = resolvedOptions.test;
    this.geometry = resolvedOptions.geometry;
    // Built-in shapes only supply geometry; GPU and CPU both evaluate that geometry.
    this._testGPU = resolvedOptions.testGPU ?? undefined;
  }

  /** Refreshes transform uniforms used by non-batched and baked GPU influence paths. */
  syncGPUTransform(system: ParticleSystem): void {
    this.updateWorldMatrix(true, false);
    this._gpuWorldToLocalNode.value.copy(this.matrixWorld).invert();
    this._gpuLocalToWorldNode.value.copy(this.matrixWorld);
    this._gpuLocalToSimulationNode.value.copy(this.matrixWorld);
    const effectRotation = this.getWorldQuaternion(new THREE.Quaternion());
    if (system.simulationSpace !== SimulationSpace.World) {
      system.updateWorldMatrix(true, false);
      this._gpuSimulationToWorldNode.value.copy(system.getSimulationToWorldMatrix());
      this._gpuLocalToSimulationNode.value.premultiply(
        new THREE.Matrix4().copy(system.getSimulationToWorldMatrix()).invert(),
      );
      effectRotation.premultiply(system.getSimulationWorldQuaternion(new THREE.Quaternion()).invert());
    } else {
      this._gpuSimulationToWorldNode.value.identity();
    }
    this._gpuLocalDirectionNode.value.makeRotationFromQuaternion(effectRotation);
    this._gpuFeatherNode.value = this.feather;
    if (!this._testGPU) this.ensureBakedField();
  }

  protected getGPUWorldToLocalMatrix(): Node<'mat4'> {
    return this._gpuWorldToLocalNode;
  }

  protected getGPULocalToWorldMatrix(): Node<'mat4'> {
    return this._gpuLocalToWorldNode;
  }

  protected getGPUEffectPosition(): Node<'vec3'> {
    return transformPointGPU(vec3(0), this._gpuLocalToSimulationNode);
  }

  protected getGPULocalDirection(direction: Node<'vec3'>): Node<'vec3'> {
    return this._gpuLocalDirectionNode.mul(vec4(direction, 0)).xyz as Node<'vec3'>;
  }

  // If this directly modifies particles and should be picked up by particle systems
  // This will be true for most spatial effects, but not special ones like boid affectors
  get modifiesParticles(): boolean {
    return (
      this.modifyGPU !== SpatialEffect.GPU_UNSUPPORTED ||
      this._modify !== null ||
      this._modifyFeather !== undefined ||
      this._modifyParticle !== SpatialEffect.prototype._modifyParticle
    );
  }

  /** Whether the effect has all callbacks and geometry needed by GPU simulation. */
  get supportsGPU(): boolean {
    return (
      this.modifyGPU !== SpatialEffect.GPU_UNSUPPORTED &&
      (!this._hasCustomCondition || this.conditionGPU !== undefined) &&
      (this._testGPU !== undefined || this.geometry !== undefined)
    );
  }

  get supportsParameterizedGPUInfluence(): boolean {
    return this.supportsGPU && !this._hasCustomCondition && !this._hasCustomFeatherEasing;
  }

  /** Whether the effect uses the geometry-backed built-in containment test. */
  get usesBuiltInTest(): boolean {
    return !this._hasCustomTest;
  }

  protected canBatchGPUInfluence(): boolean {
    if (this.inverted) return false;
    switch (this.geometry?.type) {
      case 'BoxGeometry':
      case 'SphereGeometry':
      case 'TorusGeometry':
        return true;
      case 'ConeGeometry':
        return this.feather <= 0;
      default:
        return false;
    }
  }

  protected writeGPUInfluenceParameters(target: Float32Array, offset: number, system: ParticleSystem): void {
    this.updateWorldMatrix(true, false);
    const simulationToWorld = new THREE.Matrix4();
    if (system.simulationSpace !== SimulationSpace.World) {
      system.updateWorldMatrix(true, false);
      simulationToWorld.copy(system.getSimulationToWorldMatrix());
    }
    const matrix = this.matrixWorld.clone().invert().multiply(simulationToWorld);
    const elements = matrix.elements;
    target.set([elements[0], elements[4], elements[8], elements[12]], offset);
    target.set([elements[1], elements[5], elements[9], elements[13]], offset + 4);
    target.set([elements[2], elements[6], elements[10], elements[14]], offset + 8);

    const geometry = this.geometry!;
    const parameters =
      (
        geometry as THREE.BufferGeometry & {
          parameters?: Record<string, number>;
        }
      ).parameters ?? {};
    let shape = 0;
    let sizeX = 0;
    let sizeY = 0;
    let sizeZ = 0;
    switch (geometry.type) {
      case 'BoxGeometry':
        shape = SpatialInfluenceShape.Box;
        sizeX = parameters.width ?? 1;
        sizeY = parameters.height ?? 1;
        sizeZ = parameters.depth ?? 1;
        break;
      case 'SphereGeometry':
        shape = SpatialInfluenceShape.Sphere;
        sizeX = parameters.radius ?? 1;
        break;
      case 'ConeGeometry':
        shape = SpatialInfluenceShape.Cone;
        sizeX = parameters.radius ?? 1;
        sizeY = parameters.height ?? 1;
        break;
      case 'TorusGeometry':
        shape = SpatialInfluenceShape.Torus;
        sizeX = parameters.radius ?? 1;
        sizeY = parameters.tube ?? 0.4;
        break;
      default:
        break;
    }
    target[offset + 12] = shape;
    target[offset + 16] = sizeX;
    target[offset + 17] = sizeY;
    target[offset + 18] = sizeZ;
    target[offset + 20] = this.feather;
    target[offset + 21] = this.inverted ? 1 : 0;
  }

  /**
   * Collector for this effect's runs in one system. The first system uses {@link benchmarks}; each further
   * system, such as a subsystem sharing a scene effect, records under its own component.
   * @internal
   */
  getSystemBenchmarks(system: ParticleSystem): Benchmarks {
    let benchmarks = this._systemBenchmarks.get(system);
    if (!benchmarks) {
      benchmarks = this._hasPrimaryBenchmarkSystem ? new Benchmarks() : this.benchmarks;
      this._hasPrimaryBenchmarkSystem = true;
      this._systemBenchmarks.set(system, benchmarks);
    }
    return benchmarks;
  }

  // Spatial test, whether or not this is within the effect's jurisdiction
  test(particle: Particle, particleSystem: ParticleSystem): boolean {
    if (this.tags && !tagsIntersect(this.tags, particle.tags ?? [])) return false;
    if (this._test) return this._test(particle, particleSystem, this);

    this.batchParticleWorldPosition(particle, particleSystem, this.localParticlePosition);

    const feather = this.getFeather(this.localParticlePosition);
    if (feather > 0 && this._batchSystem === particleSystem) this._batchFeathers.set(particle, feather);
    return feather > 0;
  }

  /**
   * Spatial strength from zero through one for any particle: zero when tags or a custom test reject it,
   * one when a custom test accepts it, and the eased geometry feather otherwise.
   */
  protected getParticleStrength(particle: Particle, particleSystem?: ParticleSystem): number {
    if (this.tags && !tagsIntersect(this.tags, particle.tags ?? [])) return 0;
    if (this._test) return this._test(particle, particleSystem as ParticleSystem, this) ? 1 : 0;
    const cached = particleSystem && this._batchSystem === particleSystem
      ? this._batchFeathers.get(particle)
      : undefined;
    if (cached !== undefined) return cached;
    if (particleSystem) this.batchParticleWorldPosition(particle, particleSystem, this.localParticlePosition);
    else this.localParticlePosition.copy(particle.position);
    return this.getFeather(this.localParticlePosition);
  }

  /** Strength of a particle that test() has already accepted; a custom test accepts at full strength. */
  protected getAcceptedStrength(particle: Particle, particleSystem: ParticleSystem): number {
    if (this._test) return 1;
    const cached = this._batchFeathers.get(particle);
    if (cached !== undefined) return cached;
    this.batchParticleWorldPosition(particle, particleSystem, this.localParticlePosition);
    return this.getFeather(this.localParticlePosition);
  }

  private batchParticleWorldPosition(particle: Particle, system: ParticleSystem, target: THREE.Vector3): THREE.Vector3 {
    if (this._batchSystem !== system) return getParticleWorldPosition(particle, system, target);
    target.copy(particle.position);
    return this._batchSimulationIsWorld ? target : target.applyMatrix4(this._batchSimulationToWorld);
  }

  containsWorldPosition(position: THREE.Vector3, updateMatrix = true): boolean {
    if (!this.geometry) {
      this.getWorldPosition(this.worldEffectPosition);
      const contains = position.distanceToSquared(this.worldEffectPosition) <= Number.EPSILON;
      return this.inverted ? !contains : contains;
    }

    this.localParticlePosition.copy(position);
    if (updateMatrix) this.updateWorldMatrix(true, false);
    this.worldToLocal(this.localParticlePosition);

    const contains = this.containsLocalPosition(this.localParticlePosition);
    return this.inverted ? !contains : contains;
  }

  getFeather(position: THREE.Vector3): number {
    if (!this.geometry) {
      this.getWorldPosition(this.worldEffectPosition);
      const distance = position.distanceTo(this.worldEffectPosition);

      if (this.inverted) return distance <= Number.EPSILON ? 0 : 1;
      if (this.feather <= 0) return distance <= Number.EPSILON ? 1 : 0;

      return this.easeFeather(1 - distance / this.feather);
    }

    this.localParticlePosition.copy(position);
    if (this._batchSystem) this.localParticlePosition.applyMatrix4(this._batchWorldToLocal);
    else {
      this.updateWorldMatrix(true, false);
      this.worldToLocal(this.localParticlePosition);
    }

    return this.getLocalFeather(this.localParticlePosition);
  }

  private getLocalFeather(position: THREE.Vector3): number {
    if (!this.geometry) {
      const distance = position.length();
      if (this.inverted) return distance <= Number.EPSILON ? 0 : 1;
      if (this.feather <= 0) return distance <= Number.EPSILON ? 1 : 0;
      return this.easeFeather(1 - distance / this.feather);
    }

    const contains = this.containsLocalPosition(position);

    if (contains) return this.inverted ? 0 : 1;
    if (this.inverted) return 1;
    if (this.feather <= 0) return 0;
    // The mesh is never closer than its bounds, so no closest point can be within the feather.
    if (this.getLocalBounds().distanceToPoint(position) > this.feather) return 0;

    const hit = this.getCurrentBVH().closestPointToPoint(position, this.closestPointInfo, 0, this.feather);

    if (!hit) return 0;

    this.closestPointInfo = hit;
    return this.easeFeather(1 - hit.distance / this.feather);
  }

  /** Local-space distance to the geometry surface, negative inside; distance to the origin without geometry. */
  protected getLocalSignedDistance(position: THREE.Vector3): number {
    if (!this.geometry) return position.length();
    const hit = this.getCurrentBVH().closestPointToPoint(position, this.closestPointInfo);
    if (!hit) return Infinity;
    this.closestPointInfo = hit;
    return this.containsLocalPosition(position) ? -hit.distance : hit.distance;
  }

  private containsLocalPosition(position: THREE.Vector3): boolean {
    if (!this.geometry) return false;
    if (!this.geometry.boundingBox) this.geometry.computeBoundingBox();
    // A point outside the bounds cannot be inside the closed mesh; skip the ray votes.
    if (this.geometry.boundingBox && !this.geometry.boundingBox.containsPoint(position)) return false;
    const diagonal = this.geometry.boundingBox?.getSize(this.geometryBoundsSize).length() ?? 0;
    return isPointInMesh(position, this.getCurrentBVH(), diagonal);
  }

  private getCurrentBVH(): MeshBVH {
    const geometry = this.geometry;
    if (!geometry) throw new Error('A spatial effect without geometry has no BVH.');
    const positionAttribute = geometry.getAttribute('position');
    const topologyKey =
      `${positionAttribute?.count ?? 0}` +
      ':' +
      `${geometry.index?.count ?? 0}` +
      ':' +
      `${getAttributeVersion(geometry.index)}`;
    const positionVersion = getAttributeVersion(positionAttribute);
    if (!this._bvh || this._bvhGeometry !== geometry || this._bvhTopologyKey !== topologyKey) {
      // Collider geometry can also be packed by a GPU collision backend. Keep
      // its triangle order intact when constructing this independent CPU index.
      this._bvh = new MeshBVH(geometry, { indirect: true });
      this._bvhGeometry = geometry;
      this._bvhTopologyKey = topologyKey;
      this._bvhPositionVersion = positionVersion;
    } else if (
      this.updatePolicy !== GeometryUpdatePolicy.Static &&
      this.updatePolicy !== GeometryUpdatePolicy.TransformDynamic &&
      this._bvhPositionVersion !== positionVersion
    ) {
      this._bvh.refit();
      this._bvhPositionVersion = positionVersion;
    }
    return this._bvh;
  }

  testGPU(particle: GPUParticleLike, context: GPUParticleUpdateContext): Node<'float'> {
    const rawStrength = this._testGPU ? this._testGPU(particle, context, this) : this.bakedFieldGPU(particle);
    const strength = this._hasCustomFeatherEasing ? this.easeFeatherGPU(rawStrength) : rawStrength;

    if (!this.conditionGPU) return strength;

    return this.conditionGPU(particle, context, this).select(strength, float(0)) as Node<'float'>;
  }

  /** Geometry inclusion and linear feather from the baked surface field, before feather easing. */
  bakedFieldGPU(particle: GPUParticleLike): Node<'float'> {
    this._gpuFeatherNode.value = this.feather;
    const { distance } = this.sampleSurfaceGPU(this.getGPUParticleLocalPosition(particle));
    if (this.inverted) return distance.greaterThan(0).select(float(1), float(0)) as Node<'float'>;
    // Inside (negative distance) clamps to one; a zero feather leaves only the inside.
    return float(1).sub(distance.div(this._gpuFeatherNode.max(Number.EPSILON))).clamp(0, 1) as Node<'float'>;
  }

  /**
   * Reconstructs the local-space signed surface distance (negative inside) and outward normal from the
   * baked field. Each cell stores the plane through its nearest surface point. The eight surrounding planes
   * are blended, which is exact on flat faces, and the result is capped by the distance to the nearest of
   * those surface points, which bounds the true distance near edges and corners. Beyond the field, that
   * nearest surface point alone gives the distance.
   */
  protected sampleSurfaceGPU(local: Node<'vec3'>): {
    distance: Node<'float'>;
    normal: Node<'vec3'>;
    /** Estimated nearest local surface point. */
    point: Node<'vec3'>;
  } {
    this.ensureBakedField();
    if (!this._bakedFieldTexture) {
      return {
        distance: local.length() as Node<'float'>,
        normal: local.div(local.length().max(Number.EPSILON)) as Node<'vec3'>,
        point: vec3(0),
      };
    }

    const field = texture3D(this._bakedFieldTexture);
    const cells = this._gpuBakedFieldCellsNode;
    const cellSize = this._gpuBakedFieldSizeNode.div(cells);
    const grid = local.sub(this._gpuBakedFieldMinNode).div(cellSize).clamp(0, cells);
    const base = grid.floor().min(cells.sub(1)).toVar();
    const fraction = grid.sub(base).toVar();
    const cell = ivec3(base).toVar();
    const blended = float(0).toVar();
    const normal = vec3(0).toVar();
    const nearest = float(3.4e38).toVar();
    const nearestPoint = vec3(0).toVar();

    for (let corner = 0; corner < 8; corner += 1) {
      const offset = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1] as const;
      const plane = field.load(cell.add(ivec3(...offset))).toVar();
      const weights = vec3(...offset).mul(fraction).add(vec3(1).sub(vec3(...offset)).mul(vec3(1).sub(fraction)));
      const weight = weights.x.mul(weights.y).mul(weights.z);
      const center = this._gpuBakedFieldMinNode.add(base.add(vec3(...offset)).mul(cellSize));
      const surfacePoint = center.sub(plane.xyz.mul(plane.xyz.dot(center).add(plane.w)));
      blended.addAssign(plane.xyz.dot(local).add(plane.w).mul(weight));
      normal.addAssign(plane.xyz.mul(weight));
      const surfaceDistance = local.sub(surfacePoint).length().toVar();
      nearestPoint.assign(surfaceDistance.lessThan(nearest).select(surfacePoint, nearestPoint));
      nearest.assign(min(nearest, surfaceDistance));
    }

    // The field encloses the geometry, so points beyond it are outside. There the stored surface points
    // bound the distance far better than planes extrapolated from the outermost cells.
    const insideField = grid.equal(local.sub(this._gpuBakedFieldMinNode).div(cellSize)).all().toVar();
    const distance = insideField.select(blended.sign().mul(min(blended.abs(), nearest)), nearest).toVar();
    const unitNormal = normal.div(normal.length().max(Number.EPSILON)).toVar();
    // Plane projection is accurate inside the field; beyond it, the nearest stored surface point is closer.
    return {
      distance: distance as Node<'float'>,
      normal: unitNormal as Node<'vec3'>,
      point: insideField.select(local.sub(unitNormal.mul(distance)), nearestPoint) as Node<'vec3'>,
    };
  }

  protected getLocalBounds(): THREE.Box3 {
    if (!this.geometry) {
      return new THREE.Box3(
        new THREE.Vector3(-Number.EPSILON, -Number.EPSILON, -Number.EPSILON),
        new THREE.Vector3(Number.EPSILON, Number.EPSILON, Number.EPSILON),
      );
    }

    if (!this.geometry.boundingBox) this.geometry.computeBoundingBox();
    return (
      this.geometry.boundingBox ?? new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5))
    );
  }

  /** World-space influence bounds, including the feather region. */
  getWorldBounds(target = new THREE.Box3()): THREE.Box3 {
    this.updateWorldMatrix(true, false);
    target.copy(this.getLocalBounds()).applyMatrix4(this.matrixWorld);
    target.expandByScalar(Math.max(this.feather, Number.EPSILON));
    return target;
  }

  protected getGPUParticleWorldPosition(particle: GPUParticleLike): Node<'vec3'> {
    return transformPointGPU(particle.position, this._gpuSimulationToWorldNode);
  }

  protected getGPUParticleLocalPosition(particle: GPUParticleLike): Node<'vec3'> {
    return transformPointGPU(this.getGPUParticleWorldPosition(particle), this._gpuWorldToLocalNode);
  }

  /**
   * Bakes, per cell, the plane through the nearest surface point: an outward normal in xyz and the plane
   * offset in w, so dot(normal, p) + w is the signed distance estimate. The field covers the geometry plus
   * one cell, independent of feather; points beyond it use the outermost cells' surface points.
   */
  protected ensureBakedField(): void {
    if (!this.geometry) {
      this._bakedFieldTexture = undefined;
      return;
    }

    const geometryKey = this.getGeometryRevisionKey();
    const resolution = this.bakedFieldResolution;

    if (
      this._bakedFieldTexture &&
      this._bakedFieldGeometry === this.geometry &&
      this._bakedFieldResolution === resolution &&
      this._bakedFieldGeometryKey === geometryKey
    )
      return;

    const geometry = this.geometry;
    const bounds = this.getLocalBounds().clone();
    const size = bounds.getSize(new THREE.Vector3());
    bounds.expandByScalar(Math.max(size.x, size.y, size.z, Number.EPSILON) / Math.max(resolution - 3, 1));
    bounds.getSize(this._bakedFieldSize).max(new THREE.Vector3(Number.EPSILON, Number.EPSILON, Number.EPSILON));
    this._bakedFieldMin.copy(bounds.min);
    this._gpuBakedFieldMinNode.value.copy(this._bakedFieldMin);
    this._gpuBakedFieldSizeNode.value.copy(this._bakedFieldSize);
    this._gpuBakedFieldCellsNode.value = resolution - 1;

    const bvh = this.getCurrentBVH();
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const data = new Float32Array(resolution ** 3 * 4);
    const point = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const triangle = new THREE.Triangle();
    let hit: HitPointInfo | null = null;
    let offset = 0;

    for (let z = 0; z < resolution; z += 1) {
      for (let y = 0; y < resolution; y += 1) {
        for (let x = 0; x < resolution; x += 1) {
          point.set(x, y, z).multiply(this._bakedFieldSize).divideScalar(resolution - 1).add(this._bakedFieldMin);
          hit = bvh.closestPointToPoint(point, hit ?? undefined);
          if (!hit) {
            normal.set(0, 0, 0);
            data.set([0, 0, 0, 0], offset);
            offset += 4;
            continue;
          }

          normal.subVectors(point, hit.point);
          if (normal.lengthSq() > 1e-12) {
            normal.normalize();
            if (this.containsLocalPosition(point)) normal.negate();
          } else {
            // On the surface the offset has no direction; use the face normal, assuming outward winding.
            const face = hit.faceIndex * 3;
            triangle.setFromAttributeAndIndices(
              position,
              index?.getX(face) ?? face,
              index?.getX(face + 1) ?? face + 1,
              index?.getX(face + 2) ?? face + 2,
            );
            triangle.getNormal(normal);
          }
          data[offset] = normal.x;
          data[offset + 1] = normal.y;
          data[offset + 2] = normal.z;
          data[offset + 3] = -normal.dot(hit.point);
          offset += 4;
        }
      }
    }

    if (this._bakedFieldTexture && this._bakedFieldResolution === resolution) {
      this._bakedFieldTexture.image.data = data;
      this._bakedFieldTexture.needsUpdate = true;
    } else {
      this._bakedFieldTexture?.dispose();
      const texture = new THREE.Data3DTexture(data, resolution, resolution, resolution);
      texture.format = THREE.RGBAFormat;
      texture.type = THREE.FloatType;
      texture.minFilter = THREE.NearestFilter;
      texture.magFilter = THREE.NearestFilter;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.wrapR = THREE.ClampToEdgeWrapping;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      this._bakedFieldTexture = texture;
    }
    this._bakedFieldGeometry = geometry;
    this._bakedFieldResolution = resolution;
    this._bakedFieldGeometryKey = geometryKey;
  }

  private getGeometryRevisionKey(): string {
    const position = this.geometry?.getAttribute('position');
    const index = this.geometry?.index;
    return [
      this.geometry?.uuid ?? 'point',
      position?.count ?? 0,
      getAttributeVersion(position),
      index?.count ?? 0,
      getAttributeVersion(index),
    ].join(':');
  }

  modify(particles: Particle[], deltaTime: number, particleSystem: ParticleSystem): void {
    const end = this.getSystemBenchmarks(particleSystem).begin('update');
    try { this.modifyPopulation(particles, deltaTime, particleSystem); } finally { end?.(); }
  }

  private modifyPopulation(particles: Particle[], deltaTime: number, particleSystem: ParticleSystem): void {
    this.updateWorldMatrix(true, false);
    this._batchWorldToLocal.copy(this.matrixWorld).invert();
    this._batchSimulationIsWorld = particleSystem.simulationSpace === 'world';
    if (!this._batchSimulationIsWorld) {
      particleSystem.updateWorldMatrix(true, false);
      particleSystem.getSimulationToWorldMatrix(this._batchSimulationToWorld);
    }
    this._batchSystem = particleSystem;
    try {
      particles
        .filter(particle => particle.alive)
        .filter(particle => this.test(particle, particleSystem))
        .filter(particle => this.condition(particle))
        .forEach(particle =>
          this._modifyParticle(
            particle,
            particleSystem.getParticleDeltaTime?.(particle, deltaTime) ?? deltaTime,
            particleSystem,
          ),
        );
    } finally {
      this._batchSystem = undefined;
      this._batchFeathers.clear();
    }
  }

  protected _modifyParticle(particle: Particle, deltaTime: number, particleSystem: ParticleSystem): void {
    // test() already sampled this particle's feather during the current modify() call.
    const feather = this.getAcceptedStrength(particle, particleSystem);
    if (feather <= 0) return;

    if (this._modifyFeather) {
      this._modifyFeather(particle, deltaTime, particleSystem, feather);
      return;
    }

    if (!this._modify) return;

    if (feather >= 1) {
      this._modify(particle, deltaTime, particleSystem);
      return;
    }

    // Reuse the same before/after snapshots for ordinary updates and delta sampling.
    const before = copyParticleValues(this.featherBefore ??= new Particle(), particle);
    this._modify(particle, deltaTime, particleSystem);
    const after = copyParticleValues(this.featherAfter ??= new Particle(), particle);
    featherParticleValues(particle, before, after, feather);
  }

  /** Sample normal test/condition/feather behavior without changing the caller's state.
   * The returned CPU deltas are reused by the next sample on this effect. Position is in simulation space. */
  sampleDeltas(
    position: THREE.Vector3, state: SpatialEffectSampleState, deltaTime: number, system: ParticleSystem,
  ): SpatialEffectDeltas {
    const defaults = this.sampleDefaults ??= new Particle();
    const particle = this.sampleParticle ??= new Particle();
    for (const key of sampleVectors) particle[key].copy(state[key] ?? defaults[key]);
    for (const key of sampleScalars) particle[key] = state[key] ?? defaults[key];
    particle.color.copy(state.color ?? defaults.color);
    particle.position.copy(position);
    particle.time = state.time ?? 0;
    particle.realtime = state.realtime ?? 0;
    if (state.tags) {
      const tags = this.sampleTags ??= [];
      tags.length = 0;
      for (const tag of state.tags) tags.push(tag);
      particle.tags = tags;
    } else particle.tags = undefined;
    particle.parent = null;
    particle.data = this.sampleData;
    for (const key in this.sampleData) delete this.sampleData[key];
    for (const key in particle.noise) delete particle.noise[key];
    particle.alive = state.alive ?? true;
    const before = copyParticleValues(this.sampleBefore ??= new Particle(), particle);

    if (particle.alive && this.visible && this.test(particle, system) && this.condition(particle)) {
      this._modifyParticle(particle, deltaTime, system);
    }
    const result = this.sampleResult ??= Object.assign(new Particle(), { killed: false });
    for (const key of sampleVectors) result[key].copy(particle[key]).sub(before[key]);
    for (const key of sampleScalars) result[key] = particle[key] - before[key];
    result.color.setRGB(particle.color.r - before.color.r, particle.color.g - before.color.g,
      particle.color.b - before.color.b);
    result.killed = !particle.alive || particle.realtime > particle.lifetime * 1000 || particle.time > 1;
    return result;
  }

  /** Shader-local sampling; callbacks use the same automatic feathering as ordinary particles. */
  sampleDeltasGPU(
    position: Node<'vec3'>, state: Partial<GPUParticleLike>, deltaTime: Node<'float'>,
    context: GPUParticleUpdateContext,
  ): SpatialEffectDeltasGPU {
    if (!this.supportsGPU) throw new Error('This spatial effect cannot be sampled on the GPU.');
    const particle = createSampleParticleGPU(position, state);
    const before = {
      position: particle.position.toVar(),
      orbitCenter: particle.orbitCenter.toVar(),
      rotation: particle.rotation.toVar(),
      scale: particle.scale.toVar(),
      velocity: particle.velocity.toVar(),
      angularVelocity: particle.angularVelocity.toVar(),
      scalarVelocity: particle.scalarVelocity.toVar(),
      acceleration: particle.acceleration.toVar(),
      angularAcceleration: particle.angularAcceleration.toVar(),
      scalarAcceleration: particle.scalarAcceleration.toVar(),
      color: particle.color.toVar(),
      speed: particle.speed.toVar(),
      alpha: particle.alpha.toVar(),
      mass: particle.mass.toVar(),
      distortionStrength: particle.distortionStrength.toVar(),
      lifetime: particle.lifetime.toVar(),
    };
    if (this.visible) {
      let strength = this.testGPU(particle, context);
      const tagMask = context.system.getGPUFilterTagMask(this.tags);
      if (tagMask !== undefined) strength = particle.tagMask.bitAnd(uint(tagMask)).notEqual(0).select(strength, 0);
      If(particle.alive.notEqual(0).and(strength.greaterThan(0)), () => modifyWithFeatherGPU(this, particle, strength,
        () => this.modifyGPU(particle, deltaTime, context, strength)));
    }
    return {
      position: particle.position.sub(before.position),
      orbitCenter: particle.orbitCenter.sub(before.orbitCenter),
      rotation: particle.rotation.sub(before.rotation),
      scale: particle.scale.sub(before.scale),
      velocity: particle.velocity.sub(before.velocity),
      angularVelocity: particle.angularVelocity.sub(before.angularVelocity),
      scalarVelocity: particle.scalarVelocity.sub(before.scalarVelocity),
      acceleration: particle.acceleration.sub(before.acceleration),
      angularAcceleration: particle.angularAcceleration.sub(before.angularAcceleration),
      scalarAcceleration: particle.scalarAcceleration.sub(before.scalarAcceleration),
      color: particle.color.sub(before.color),
      speed: particle.speed.sub(before.speed),
      alpha: particle.alpha.sub(before.alpha),
      mass: particle.mass.sub(before.mass),
      distortionStrength: particle.distortionStrength.sub(before.distortionStrength),
      lifetime: particle.lifetime.sub(before.lifetime),
      killed: particle.alive.equal(0).or(particle.realtime.greaterThan(particle.lifetime.mul(1000)))
        .or(particle.time.greaterThan(1)),
    };
  }

  private easeFeather(feather: number): number {
    const clamped = Math.min(Math.max(feather, 0), 1);
    const eased = this.featherEasing(clamped);
    return Number.isFinite(eased) ? Math.min(Math.max(eased, 0), 1) : clamped;
  }

  private easeFeatherGPU(feather: Node<'float'>): Node<'float'> {
    return this.easeGPU(value => this.easeFeather(value), feather);
  }

  /** Applies a CPU easing function on GPU through a 17-sample lookup table over zero through one. */
  protected easeGPU(easing: (value: number) => number, value: Node<'float'>): Node<'float'> {
    const resolution = 17;
    const values = Array.from({ length: resolution }, (_, index) => float(easing(index / (resolution - 1))));
    const samples = array(values);
    const position = value.clamp(0, 1).mul(resolution - 1);
    const lowerPosition = position.floor();
    const lower = samples.element(int(lowerPosition)) as Node<'float'>;
    const upper = samples.element(int(lowerPosition.add(1).min(resolution - 1))) as Node<'float'>;

    return mix(lower, upper, position.sub(lowerPosition)) as Node<'float'>;
  }
}

export default SpatialEffect;
