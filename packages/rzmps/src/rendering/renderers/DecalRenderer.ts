import DecalSpatialIndex from '../decals/DecalSpatialIndex';
import raycastDecalTargets from '../decals/raycastDecalTargets';
import { retainDecalCoverage, applyDecalCoverage } from '../decals/decalCoverage.utils';
import { applySurfaceMaterial } from '../compositing/applySurfaceMaterial';
import trimDecalGeometry from '../decals/trimDecalGeometry';
import DecalBatch, { type DecalBatchSlot } from '../decals/DecalBatch';
import {
  decalWarps,
  sampleDecalWarp,
  decalWarpBounds,
  decalHitNormal,
  type DecalWarpInput,
} from '../decals/decalWarp.utils';
export type { DecalWarp, DecalWarpSampler, DecalWarpInput } from '../decals/decalWarp.utils';
import { BenchmarkMetricType } from '../../enums/BenchmarkMetricType';
import { SurfaceLossPolicy } from '../../enums/SurfaceLossPolicy';
import type { ColorRepresentation } from 'three';
import type EmissionSource from '../../emission/EmissionSource';
import type { SubSystemSource } from '../../emission/EmissionSource';
import {
  eventNames,
  parameterEventHandler,
  subscribeParameterEvent,
  transformEventParameters,
  type ParameterEventSubscription,
  type ParameterEventSubscriptions,
} from '../../events/events.utils';
import rendererEventParticle from '../rendererEventParticle';
import type { Tag } from '../../types/tag.types';
import * as THREE from 'three';
import createDecalGeometry from '../decals/createDecalGeometry';
import DecalPathSampler from '../decals/DecalPathSampler';
import Renderer, { type RendererOptions } from '../../core/Renderer';
import Particle from '../../core/Particle';
import type ParticleSystem from '../../core/ParticleSystem';
import type { SimulationEvent } from '../../events/EventReceiver';
import type { DynamicValue } from '../../values/dynamicValue.types';
import type { Vector3Input } from '../../values/valueInput.types';
import type { CollisionHit } from '../../collision/collision.types';
import type { GPUParticleBufferState, GPUParticleRenderBufferState } from '../../simulation/gpu/Particle';
import type { GPUParticleReadbackField } from '../../simulation/gpu/GPUSelectiveReadbackState';
import isCollisionModule from '../../modules/isCollisionModule';
import ThreeCollisionBackend from '../../collision/ThreeCollisionBackend';
import { isIgnoredCollisionObject } from '../../collision/isIgnoredCollisionObject';
import evaluateDynamicNumber from '../../values/evaluateDynamicNumber';
import evaluateDynamicColor from '../../values/evaluateDynamicColor';
import evaluateDynamicVector3 from '../../values/evaluateDynamicVector';
import tagsIntersect from '../../core/tags/tagsIntersect';
import acceptMultiple from '../../utils/acceptMultiple';
import type { StrictMultiple } from '../../types/multiple.types';
import seedrandom from 'seedrandom';
import particleRatio from '../../core/particleRatio';
import { intersectionSurface, type SurfaceSample } from '../compositing/MaterialCopyRegistry';
import { clampFinite } from '../../utils/numericOptions.utils';
import { random } from '../../values/random.utils';

export const DECAL_RENDERER_USER_DATA_KEY = '__rzmps_decalRenderer';

export interface DecalProjectionContext {
  /** Seconds covered by this sample; segment coordinates are in particle simulation space. */
  deltaTime: number;
  position: THREE.Vector3;
  previousPosition?: THREE.Vector3;
}
export type DecalDirection = THREE.Vector3 | THREE.Line3;
export type DecalDirectionSampler = (
  particle: Particle,
  context?: DecalProjectionContext,
) => DecalDirection | readonly DecalDirection[];
export type DecalHitSelection = (
  hits: THREE.Intersection[],
  particle: Particle,
  maxHits?: number,
) => THREE.Intersection[];

export interface DecalRendererOptions extends Partial<RendererOptions> {
  /** Fixed or sampled projective footprint; Three.js still clips the receiving surface. */
  warp?: DecalWarpInput;
  /** Shade covered fragments once per pass. Requires a stencil-enabled framebuffer; reserves stencil bit 0x80. */
  unionCoverage?: boolean;
  /** Inherit source/scene material-copy bindings. False keeps a simple overlay. Defaults to true. */
  inheritMaterial?: boolean;
  /** Minimum world-space distance between compatible live decals on one receiver.
   * Defaults to -1 (disabled); zero is also unrestricted. Exact threshold distance is accepted. */
  minDistance?: number;
  /** Decals per world unit along successive candidates on one receiver. Default 0 (disabled).
   * Emits the first candidate, accumulates travel and interpolates long segments onto the receiver.
   * The path is shared across particles; changing receiver, rate or clearing resets its distance credit.
   * minDistance and duplicate rejection still apply to each scheduled placement. */
  rateOverDistance?: number;
  /** Action when the receiver leaves the owning scene. Default Destroy.
   * Reproject casts behind the old surface up to maxDistance and destroys the decal on a miss.
   * Hiding an attached receiver is not surface loss. */
  surfaceLossPolicy?: SurfaceLossPolicy;
  /** Optional surface-local near-duplicate rejection distance; zero disables it. */
  duplicateDistance?: number;
  /** Recent-contact window for duplicateDistance, in seconds. Defaults to 0.1. */
  duplicateInterval?: number;
  /** Optional zero-based material selector; otherwise choose randomly once per mark. */
  materialIndex?: DynamicValue<number>;
  /** Registers each persistent decal as an emission source with these tags. */
  emissionTags?: Tag[];
  /** World-space search direction(s); defaults down. Collision searches use the opposite contact normal. */
  direction: THREE.Vector3 | DecalDirectionSampler;
  /** Defaults to Nearest. Receives all candidates and the optional maxHits unchanged. */
  hitSelection: DecalHitSelection;
  /** Optional selector count; negative is unlimited, zero disables creation. */
  maxHits?: number;
  /** Ordinary ray length, independent of clipping depth. Intersect uses actual traveled distance. Default 2. */
  maxDistance: number;
  /** Projector Z clipping thickness in world units. Default 0.1. */
  depth: number;
  /** World-space displacement of generated vertices along the outward normal. Default 0.001. */
  offset: number;
  /** Width/height from X/Y before particle-scale inheritance; a number sets both. Default 1. Z is ignored. */
  size: DynamicValue<Vector3Input>;
  /** Additional projector roll in radians, sampled independently for each mark. Default 0. */
  rotation: DynamicValue<number>;
  /** Tint multiplied with material color at creation. Default white. */
  color: DynamicValue<ColorRepresentation>;
  /** Seconds, sampled at creation; nonpositive/nonfinite values produce no decal. Default 8. */
  lifetime: DynamicValue<number>;
  /** Evaluated at normalized decal age, independently of source lifetime. Default 1. */
  opacity: DynamicValue<number>;
  /** Multiplicative subsystem inheritance amounts. Defaults to 1. */
  inheritColor: number;
  inheritScale: number;
  inheritAlpha: number;
  /** Multiplies by lerp(1, 1 - distance / maxDistance, amount). Default 0. */
  distanceAffectsOpacity: number;
  distanceAffectsSize: number;
  /** Active capacity; oldest decals are evicted first. Default 256. */
  maxDecals: number;
  /** Defaults to true; collision and death default to false. */
  onSpawn: ParameterEventSubscription<DecalParameters>;
  onCollision: ParameterEventSubscription<DecalParameters, CollisionHit>;
  /** Minimum collision impulse magnitude required for collision placement. Default 0. */
  impulseThreshold: number;
  onDeath: ParameterEventSubscription<DecalParameters>;
  onEvent?: ParameterEventSubscriptions<DecalParameters>;
  impulseAffectsSize: number;
  impulseAffectsOpacity: number;
  impulseAffectsLifetime: number;
  /** Projections per second per live particle, starting after one interval. Zero disables continuous placement. */
  continuousRate: number;
  /** Fraction of particles that project decals, selected consistently by particle ID. Default 1. */
  ratio: number;
}

type DecalMaterial = THREE.Material & { color?: THREE.Color };
export interface DecalInstance {
  /** Caller-owned template selected when this mark was created. */
  materialTemplate: THREE.Material;
  source?: EmissionSource;
  /** @internal Appearance snapshots remain stable while the decal fades. */
  appearanceParticle?: Particle;
  appearanceFrame?: THREE.Matrix4;
  /** Surface-local emission frame; +Y points out of the decal. */
  emissionTransform?: THREE.Matrix4;
  /** Shared draw object, not an individual scene Mesh. */
  mesh: THREE.BatchedMesh;
  /** @internal Shared batch allocator; use mesh/slot/geometry for public inspection. */
  batch: DecalBatch;
  slot: DecalBatchSlot;
  geometry: THREE.BufferGeometry;
  receiver: THREE.Object3D;
  /** Original placement point in receiver-local space, before offset or footprint deformation. */
  position: THREE.Vector3;
  color: THREE.Color;
  renderedOpacity: number;
  age: number;
  lifetime: number;
  alpha: number;
  opacity: DynamicValue<number>;
  seed: string;
}

/** Evaluated, independent parameters for one persistent decal; positions and normals are world-space. */
export interface DecalParameters {
  position: THREE.Vector3;
  normal: THREE.Vector3;
  size: THREE.Vector3;
  rotation: number;
  color: THREE.Color;
  opacity: number;
  lifetime: number;
  depth: number;
  offset: number;
}

interface DecalProjection {
  transform: THREE.Matrix4;
  warp: THREE.Matrix3;
  offset: number;
}

interface DecalTrigger {
  name: string;
  data?: unknown;
  source: SubSystemSource;
}

// Created on first access, since the entries are this class's own static methods.
let decalDirection: Pick<typeof DecalRenderer, 'Forward' | 'Radial' | 'Intersect'> | undefined;
let decalSelection: Pick<typeof DecalRenderer, 'Nearest' | 'Farthest' | 'All' | 'Random'> | undefined;

/** Persistent CPU-clipped surface decals driven by lifecycle events or a per-particle projection rate. */
export default class DecalRenderer extends Renderer {
  protected get groupingRatio(): number {
    return 1;
  }
  static get Direction() {
    return (decalDirection ??= {
      Forward: DecalRenderer.Forward,
      Radial: DecalRenderer.Radial,
      Intersect: DecalRenderer.Intersect,
    });
  }
  static get Selection() {
    return (decalSelection ??= {
      Nearest: DecalRenderer.Nearest,
      Farthest: DecalRenderer.Farthest,
      All: DecalRenderer.All,
      Random: DecalRenderer.Random,
    });
  }
  static get Warp() {
    return decalWarps;
  }
  warp?: DecalWarpInput;
  surfaceLossPolicy = SurfaceLossPolicy.Destroy;
  private readonly projections = new WeakMap<DecalInstance, DecalProjection>();
  inheritMaterial = true;
  unionCoverage = false;
  private releaseCoverage?: () => void;
  private localMaterialVersion = -1;
  private readonly spatialIndex = new DecalSpatialIndex<DecalInstance>();
  private _minDistance = -1;
  get minDistance(): number { return this._minDistance; }
  set minDistance(value: number) {
    this._minDistance = clampFinite(value, -1, Infinity, -1);
  }

  private readonly pathSampler = new DecalPathSampler();
  private _rateOverDistance = 0;
  /** Decals per world unit along the shared receiver path; zero disables distance-based placement. */
  get rateOverDistance(): number { return this._rateOverDistance; }
  set rateOverDistance(value: number) {
    const rate = clampFinite(value, 0, Infinity, 0);
    if (rate !== this._rateOverDistance) this.pathSampler.reset();
    this._rateOverDistance = rate;
  }

  /** Break a distance-emission stroke. The next valid candidate starts a new path without bridging the gap. */
  resetDistanceEmission(): void {
    this.pathSampler.reset();
  }

  /** Nearby persistent decals, nearest first. Inputs use world space; normals filter incompatible surfaces.
   * The inclusive query radius is independent of minDistance and does not alter any decal. */
  queryDecals(receiver: THREE.Object3D, position: THREE.Vector3, radius: number, normal?: THREE.Vector3)
    : readonly DecalInstance[] {
    return this.spatialIndex.query(receiver, position, radius, normal);
  }

  duplicateDistance = 0;
  duplicateInterval = 0.1;
  private time = 0;
  private recentContacts = new WeakMap<THREE.Object3D, Map<string, number>>();
  private readonly batches = new Map<string, DecalBatch>();
  private readonly hitRays = new WeakMap<THREE.Intersection, THREE.Ray>();
  static Nearest(hits: THREE.Intersection[], _particle: Particle, n = 1): THREE.Intersection[] {
    return hits
      .slice()
      .sort((a, b) => a.distance - b.distance)
      .slice(0, n < 0 ? undefined : n);
  }

  static Farthest(hits: THREE.Intersection[], _particle: Particle, n = 1): THREE.Intersection[] {
    return hits
      .slice()
      .sort((a, b) => b.distance - a.distance)
      .slice(0, n < 0 ? undefined : n);
  }

  static All(hits: THREE.Intersection[], _particle: Particle, n = -1): THREE.Intersection[] {
    return hits.slice(0, n < 0 ? undefined : n);
  }

  /** Shuffles candidates without replacement; defaults to one random hit. Negative n returns every hit shuffled. */
  static Random(hits: THREE.Intersection[], particle: Particle, n = 1): THREE.Intersection[] {
    const shuffled = hits.slice();

    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    return DecalRenderer.All(shuffled, particle, n);
  }

  /** Deterministic Fibonacci sphere, with exactly subdivisions unit directions. */
  static Radial(subdivisions: number): DecalDirectionSampler {
    const sd = Math.max(1, Math.floor(Number.isFinite(subdivisions) ? subdivisions : 1));
    const directions = Array.from({ length: sd }, (_, i) => {
      const y = 1 - (2 * (i + 0.5)) / sd;
      const radius = Math.sqrt(1 - y * y);
      const angle = i * Math.PI * (3 - Math.sqrt(5));
      return new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
    });
    return () => directions.map(direction => direction.clone());
  }

  /** Local +Y forward transformed by particle rotation, with an optional local XYZ offset in radians. */
  static Forward(rotation = new THREE.Vector3()): DecalDirectionSampler {
    const direction = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(rotation.x, rotation.y, rotation.z));
    return particle =>
      direction.clone().applyEuler(new THREE.Euler(particle.rotation.x, particle.rotation.y, particle.rotation.z));
  }

  /** Samples the movement segment covered by the ordinary continuous projection interval. */
  static Intersect(): DecalDirectionSampler {
    return (particle, context) => {
      const current = context?.position.clone() ?? particle.position.clone();
      const previous =
        context?.previousPosition?.clone() ??
        particle.position.clone().addScaledVector(particle.velocity, -particle.speed * (context?.deltaTime ?? 0));

      return new THREE.Line3(previous, current);
    };
  }

  /** Samples world-space projection directions from the source particle. */
  direction: THREE.Vector3 | DecalDirectionSampler = new THREE.Vector3(0, -1, 0);
  hitSelection: DecalHitSelection = DecalRenderer.Nearest;
  maxHits?: number;
  maxDistance = 2;
  depth = 0.1;
  offset = 0.001;
  size: DynamicValue<Vector3Input> = 1;
  rotation: DynamicValue<number> = 0;
  color: DynamicValue<ColorRepresentation> = new THREE.Color(0xffffff);
  lifetime: DynamicValue<number> = 8;
  opacity: DynamicValue<number> = 1;
  inheritColor = 1;
  inheritScale = 1;
  inheritAlpha = 1;
  distanceAffectsOpacity = 0;
  distanceAffectsSize = 0;
  maxDecals = 256;
  onSpawn: ParameterEventSubscription<DecalParameters> = true;
  onCollision: ParameterEventSubscription<DecalParameters, CollisionHit> = false;
  impulseThreshold = 0;
  onDeath: ParameterEventSubscription<DecalParameters> = false;
  impulseAffectsSize = 0;
  impulseAffectsOpacity = 0;
  impulseAffectsLifetime = 0;
  private _parameterEventHandlers: ParameterEventSubscriptions<DecalParameters> = [];
  continuousRate = 0;
  emissionTags?: Tag[];

  materialIndex?: DynamicValue<number>;

  private system?: ParticleSystem;
  private readonly instances: DecalInstance[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly continuousTicks = new Map<
    string,
    {
      tick: number;
      age: number;
      position: THREE.Vector3;
    }
  >();
  private projectionSequence = 0;
  private readbackDeltaTime = 0;
  constructor(
    public material: StrictMultiple<THREE.Material>,
    options: Partial<DecalRendererOptions> = {},
  ) {
    super(options);
    for (const key of [
      'batchCount',
      'reservedSlots',
      'liveGeometryVertices',
      'reservedGeometryVertices',
      'batchGrowths',
      'batchRepacks',
      'geometryBytes',
      'instanceTextureBytes',
    ] as const) {
      this.benchmarks.register(key, {
        type: BenchmarkMetricType.Gauge,
        unit: key.endsWith('Bytes') ? 'bytes' : 'count',
        get: () => this.batchDiagnostics[key],
      });
    }
    this.benchmarks.register('activeDecals', {
      type: BenchmarkMetricType.Gauge,
      unit: 'count',
      get: () => this.instances.length,
    });
    this.materialIndex = options.materialIndex;
    this.warp = options.warp;
    this.surfaceLossPolicy = options.surfaceLossPolicy ?? SurfaceLossPolicy.Destroy;
    this.inheritMaterial = options.inheritMaterial ?? true;
    this.unionCoverage = options.unionCoverage ?? false;
    this.minDistance = options.minDistance ?? -1;
    this.rateOverDistance = options.rateOverDistance ?? 0;
    this.duplicateDistance = Math.max(0, options.duplicateDistance ?? 0);
    this.duplicateInterval = Math.max(0, options.duplicateInterval ?? 0.1);
    this._parameterEventHandlers = options.onEvent ?? [];
    this.events = [...new Set([...this.events, ...eventNames(this._parameterEventHandlers)])];
    this.impulseAffectsSize = Math.max(0, options.impulseAffectsSize ?? 0);
    this.impulseAffectsOpacity = Math.max(0, options.impulseAffectsOpacity ?? 0);
    this.impulseAffectsLifetime = Math.max(0, options.impulseAffectsLifetime ?? 0);
    this.emissionTags = options.emissionTags?.slice();
    this.direction = options.direction ?? this.direction;
    this.hitSelection = options.hitSelection ?? this.hitSelection;
    this.maxHits =
      options.maxHits === undefined
        ? undefined
        : Number.isFinite(options.maxHits)
          ? Math.max(-1, Math.floor(options.maxHits))
          : 0;
    this.maxDistance = Math.max(
      Number.EPSILON,
      Number.isFinite(options.maxDistance) ? options.maxDistance! : this.maxDistance,
    );
    this.depth = Math.max(Number.EPSILON, Number.isFinite(options.depth) ? options.depth! : this.depth);
    this.offset = Number.isFinite(options.offset) ? options.offset! : this.offset;
    this.size = options.size ?? this.size;
    this.rotation = options.rotation ?? this.rotation;
    this.color = options.color ?? this.color;
    this.lifetime = options.lifetime ?? this.lifetime;
    this.opacity = options.opacity ?? this.opacity;
    this.inheritColor = options.inheritColor ?? this.inheritColor;
    this.inheritScale = options.inheritScale ?? this.inheritScale;
    this.inheritAlpha = options.inheritAlpha ?? this.inheritAlpha;
    this.distanceAffectsOpacity = options.distanceAffectsOpacity ?? this.distanceAffectsOpacity;
    this.distanceAffectsSize = options.distanceAffectsSize ?? this.distanceAffectsSize;
    this.maxDecals = Math.max(0, Math.floor(Number.isFinite(options.maxDecals) ? options.maxDecals! : this.maxDecals));
    this.onSpawn = options.onSpawn ?? this.onSpawn;
    this.onCollision = options.onCollision ?? this.onCollision;
    this.impulseThreshold = Math.max(0, Number.isFinite(options.impulseThreshold) ? options.impulseThreshold! : 0);
    this.onDeath = options.onDeath ?? this.onDeath;
    this.continuousRate = Math.max(
      0,
      Number.isFinite(options.continuousRate) ? options.continuousRate! : this.continuousRate,
    );
    this.ratio = Math.min(Math.max(options.ratio ?? this.ratio, 0), 1);
  }

  /** Subscribes through the existing event receiver and transforms each selected decal's evaluated parameters. */
  onEvent(name: 'collision', handler: ParameterEventSubscription<DecalParameters, CollisionHit>): this;
  onEvent(name: string, handler?: ParameterEventSubscription<DecalParameters>): this;
  onEvent(
    name: string,
    handler:
      | ParameterEventSubscription<DecalParameters>
      | ParameterEventSubscription<DecalParameters, CollisionHit> = true,
  ): this {
    this._parameterEventHandlers = subscribeParameterEvent(
      this._parameterEventHandlers,
      name,
      handler as ParameterEventSubscription<DecalParameters>,
    );
    this.events = [...new Set([...this.events, name])];
    return this;
  }

  get parameterEvents(): ParameterEventSubscriptions<DecalParameters> {
    return this._parameterEventHandlers;
  }

  override get selectedEventNames(): readonly string[] {
    return [
      ...new Set([
        ...this.events,
        ...eventNames(this._parameterEventHandlers),
        ...[
          ['spawn', this.onSpawn],
          ['death', this.onDeath],
          ['collision', this.onCollision],
        ]
          .filter(([, handler]) => handler)
          .map(([name]) => name as string),
      ]),
    ].filter(name => this.eventHandler(name));
  }

  private eventHandler(name: string): ParameterEventSubscription<DecalParameters> {
    const defaults =
      name === 'spawn'
        ? this.onSpawn
        : name === 'death'
          ? this.onDeath
          : name === 'collision'
            ? this.onCollision
            : true;
    const handler = parameterEventHandler(this._parameterEventHandlers, name) ?? defaults;
    return handler as ParameterEventSubscription<DecalParameters>;
  }

  protected override receive(event: SimulationEvent): void {
    const system = this.system;

    if (!system || !this.eventHandler(event.name)) return;

    const particle = rendererEventParticle(event, system);
    const hit = event.name === 'collision' ? (event.data as CollisionHit) : undefined;
    let contact = hit;

    if (hit && event.origin !== system) {
      const frame = system.getSimulationToWorldMatrix().invert().multiply(event.origin.getSimulationToWorldMatrix());
      contact = {
        ...hit,
        point: hit.point.clone().applyMatrix4(frame),
        normal: hit.normal.clone().transformDirection(frame),
        impulse: hit.impulse.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame)),
      };
    }

    this.project(particle, contact, { name: event.name, data: event.data, source: event.source ?? particle });
  }

  /** Number of persistent decals, including those whose particles have died. */
  get count(): number {
    return this.instances.length;
  }

  /** Persistent instances remain accessible after their originating particles die. */
  get decals(): readonly DecalInstance[] {
    return this.instances;
  }

  protected override prepareAppearance(system: ParticleSystem): void {
    if (this.inheritMaterial || this.materialTarget) {
      super.prepareAppearance(system);
      return;
    }

    // Source-less composition must not discover/copy receiver materials or allocate appearance atlases.
    if (this.localMaterialVersion !== this.version) {
      this.appearance?.dispose();
      this.appearance = undefined;
      this.localMaterialVersion = this.version;
      this.onMaterialCopyChange();
    }
  }

  protected override onMaterialCopyChange(): void {
    // Rebuild only when composition configuration changes, never during ordinary expiration.
    const previous = [...this.batches.values()];
    this.batches.clear();
    for (const decal of this.instances) {
      const material = this.createMaterial(decal.appearanceParticle ?? new Particle(), decal.materialTemplate);
      if (decal.appearanceParticle && decal.appearanceFrame && this.appearance) {
        this.appearance.attach(
          material,
          decal.geometry,
          decal.appearanceParticle,
          decal.appearanceFrame,
          decal.receiver.matrixWorld,
        );
      }
      const batch = this.getBatch(decal.materialTemplate, material, decal.receiver.receiveShadow);
      decal.batch = batch;
      decal.mesh = batch.mesh;
      decal.slot = batch.add(decal.geometry, decal.receiver, decal.color, decal.renderedOpacity);
    }
    previous.forEach(batch => batch.dispose());
  }

  /** Public diagnostics shared by benchmarks and the demo profiler. */
  get batchDiagnostics() {
    const values = [...this.batches.values()].map(batch => batch.diagnostics);
    const sum = (key: keyof DecalBatch['diagnostics']) => values.reduce((total, value) => total + value[key], 0);
    return {
      liveDecals: this.count,
      batchCount: this.batches.size,
      reservedSlots: sum('reservedSlots'),
      liveGeometryVertices: sum('liveVertices'),
      reservedGeometryVertices: sum('reservedVertices'),
      batchGrowths: sum('growths'),
      batchRepacks: sum('repacks'),
      geometryBytes: sum('geometryBytes'),
      instanceTextureBytes: sum('instanceTextureBytes'),
    };
  }

  private getBatch(template: THREE.Material, material: DecalMaterial, receiveShadow = false): DecalBatch {
    const maps = material as THREE.MeshStandardMaterial;
    const key = [
      this.system!.scene?.uuid ?? this.system!.uuid,
      DecalBatch.materialKey(template),
      this.appearance?.cacheKey ?? `local:${this.version}`,
      this.unionCoverage,
      maps.envMap?.uuid,
      maps.envMapIntensity,
      maps.envMapRotation?.toArray().join(','),
      receiveShadow,
    ].join('|');
    let batch = this.batches.get(key);
    if (!batch) {
      // Per-decal tint and alpha live in BatchedMesh's color texture, not cloned materials.
      material.color?.setRGB(1, 1, 1);
      material.opacity = 1;
      if (!this.appearance && (this.materialComposite || this.materialCompositeGPU)) {
        applySurfaceMaterial(material, false, this.materialCompositeGPU, this.materialComposite, true);
      }
      if (this.unionCoverage) {
        applyDecalCoverage(material);
        this.releaseCoverage ??= retainDecalCoverage(this.system!.scene ?? this.system!);
      }
      batch = new DecalBatch(template, material, this.system!.scene ?? this.system!);
      batch.mesh.userData[DECAL_RENDERER_USER_DATA_KEY] = true;
      this.batches.set(key, batch);
    } else material.dispose();
    return batch;
  }

  setup(system: ParticleSystem): void {
    if (this.system === system) return;

    this.detach();
    this.clear();
    this.system = system;
    this.synchronize(system);
  }

  private simulationAgeToken?: object;
  private simulationAgeStep = 0;

  override advanceSimulation(system: ParticleSystem, deltaTime: number): void {
    this.simulationAgeToken = system.renderFrameToken;
    this.simulationAgeStep = deltaTime;
    this.ageDecals(deltaTime);
  }

  private ageFromRenderer(system: ParticleSystem, deltaTime: number): void {
    if (this.simulationAgeToken !== system.renderFrameToken || deltaTime !== this.simulationAgeStep) {
      this.ageDecals(deltaTime);
    }
  }

  // Persistent instances must age even when source particles are absent or renderer LOD skips them.
  override update(particles: Particle[], system: ParticleSystem, deltaTime = 0): void {
    if (system.paused) return;

    super.update(particles, system, deltaTime);
  }

  protected get updateGPUUsesCPUReadback(): boolean {
    return true;
  }

  protected override _updateGPU(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
    deltaTime = 0,
  ): void {
    if (system.paused) return;

    this.prepareMaterialTextures(system, acceptMultiple(this.material)!);

    // TODO: GPU collision events lack target identity; use sampler fallback until identity is available.
    this.ageFromRenderer(system, deltaTime);
    const rate = this.continuousRate;

    if (!Number.isFinite(rate) || rate <= 0) {
      this.continuousTicks.clear();
      return;
    }

    const fields: GPUParticleReadbackField[] = ['position', 'rotation', 'time', 'realtime'];

    if (this.appearance) fields.push('materialCopy', 'materialCopyU', 'materialCopyV');
    if (this.inheritScale > 0) fields.push('scale');
    if (this.inheritColor > 0) fields.push('color');
    if (this.inheritAlpha > 0) fields.push('alpha');

    // Age is advanced above. Snapshot callbacks use authoritative particle ages for projection cadence.
    // Custom samplers may inspect any field, as with AudioRenderer's custom particle predicates.
    this.readbackDeltaTime = deltaTime;
    this.updateCPUFromGPU(
      buffers,
      system,
      0,
      buffers.count,
      typeof this.direction === 'function' || typeof this.warp === 'function' || this.condition ? undefined : fields,
    );
  }

  protected _update(particles: Particle[], _system: ParticleSystem, deltaTime: number): void {
    this.prepareMaterialTextures(_system, acceptMultiple(this.material)!);
    this.ageFromRenderer(_system, deltaTime);
    // New attachments look back over every step since the last draw, including steps whose render was skipped.
    this.projectContinuous(particles, this.takeSteppedTime(deltaTime || this.readbackDeltaTime));
  }

  protected override async prepareReadbackParticles(
    particles: Particle[],
    system: ParticleSystem,
    selected: boolean,
  ): Promise<void> {
    await super.prepareReadbackParticles(particles, system, selected);
    if (typeof this.warp === 'function') await this.warp.prepareReadback?.(particles, system);
  }

  private worldPosition(particle: Particle): THREE.Vector3 {
    const point = particle.position.clone();

    if (this.system && this.system.simulationSpace !== 'world') {
      point.applyMatrix4(this.system.getSimulationToWorldMatrix());
    }

    return point;
  }

  private ageDecals(deltaTime: number): void {
    const step = Number.isFinite(deltaTime) ? Math.max(0, deltaTime) : 0;
    this.time += step;
    const scene = this.system?.scene;
    const attached = new Map<THREE.Object3D, boolean>();

    const batches = [...this.batches.values()];
    batches.forEach(batch => batch.beginUpdate());

    try {
      this.ageInstances(step, scene, attached);
    } finally {
      batches.forEach(batch => batch.endUpdate());
    }
  }

  private ageInstances(
    step: number,
    scene: THREE.Scene | undefined,
    attached: Map<THREE.Object3D, boolean>,
  ): void {
    for (let i = this.instances.length - 1; i >= 0; i -= 1) {
      const decal = this.instances[i];
      decal.age += step;

      if (decal.age >= decal.lifetime) { this.remove(i); continue; }

      if (scene && this.surfaceLossPolicy !== SurfaceLossPolicy.None) {
        let present = attached.get(decal.receiver);
        if (present === undefined) {
          let parent: THREE.Object3D | null = decal.receiver;
          while (parent && parent !== scene) parent = parent.parent;
          present = parent === scene;
          attached.set(decal.receiver, present);
        }
        if (!present) {
          this.pathSampler.reset(decal.receiver);
          if (this.surfaceLossPolicy === SurfaceLossPolicy.Destroy || !this.reproject(decal, scene)) {
            this.remove(i);
            continue;
          }
        }
      }

      this.fade(decal);
      this.updateEmissionSource(decal);
    }
  }

  private projectContinuous(particles: Particle[], deltaTime: number): void {
    const rate = this.continuousRate;

    if (!Number.isFinite(rate) || rate <= 0) {
      this.continuousTicks.clear();
      return;
    }

    const live = new Set<string>();

    for (const particle of particles) {
      if (!particle.alive || (this.tags && !tagsIntersect(this.tags, particle.tags ?? []))) continue;

      const age = particle.realtime / 1000;

      if (!Number.isFinite(age) || age < 0) continue;

      live.add(particle.id);

      // Particle age makes repeated GPU snapshots harmless. New attachments start from now.
      const tick = Math.floor(age * rate + 1e-9);
      const previous = this.continuousTicks.get(particle.id) ?? {
        tick: Math.floor(Math.max(0, age - Math.max(0, deltaTime)) * rate + 1e-9),
        age: Math.max(0, age - Math.max(0, deltaTime)),
        position: particle.position
          .clone()
          .addScaledVector(particle.velocity, -particle.speed * Math.min(age, Math.max(0, deltaTime))),
      };

      // Older missed marks would immediately be evicted, so only catch up to capacity.
      const attempts = Math.min(Math.max(0, tick - previous.tick), this.maxDecals);

      for (let i = 0; i < attempts; i += 1)
        this.project(particle, undefined, undefined, {
          deltaTime: (age - previous.age) / attempts,
          previousPosition: previous.position.clone().lerp(particle.position, i / attempts),
          position: previous.position.clone().lerp(particle.position, (i + 1) / attempts),
        });

      // Retain the last projection position so samplers cover skipped frames without their own state.
      if (attempts || !this.continuousTicks.has(particle.id)) {
        this.continuousTicks.set(particle.id, { tick, age, position: particle.position.clone() });
      }
    }

    // Keep only identities, never source particles, and discard clocks for departed particles.
    for (const id of this.continuousTicks.keys()) {
      if (!live.has(id)) this.continuousTicks.delete(id);
    }
  }

  private supported(object: THREE.Object3D): object is THREE.Mesh {
    if (
      !(object instanceof THREE.Mesh) ||
      object instanceof THREE.SkinnedMesh ||
      object instanceof THREE.InstancedMesh ||
      !object.geometry.getAttribute('position')
    )
      return false;

    for (let ancestor: THREE.Object3D | null = object; ancestor; ancestor = ancestor.parent) {
      if (isIgnoredCollisionObject(ancestor)) return false;
    }

    return true;
  }

  private validHit(hit: THREE.Intersection): boolean {
    return Boolean(
      hit &&
        this.supported(hit.object) &&
        hit.point instanceof THREE.Vector3 &&
        Number.isFinite(hit.distance) &&
        hit.distance >= 0 &&
        (hit.normal instanceof THREE.Vector3 || hit.face?.normal instanceof THREE.Vector3),
    );
  }

  private project(
    particle: Particle,
    contact?: CollisionHit,
    trigger: DecalTrigger = { name: 'continuous', source: particle },
    sample?: DecalProjectionContext,
  ): void {
    const system = this.system;

    if (!system || !this.canProject(particle) || !this.eventHandler(trigger.name)) return;

    // Reject weak collisions before doing any scene or geometry work.
    if (contact) {
      const impulse = (trigger.data as CollisionHit | undefined)?.impulse.length() ?? contact.impulse.length();

      if (!Number.isFinite(impulse) || impulse < this.impulseThreshold) return;
    }

    // Prefer the exact collision target; sample the scene only when target identity is unavailable.
    system.updateWorldMatrix(true, false);
    const origin = this.worldPosition(particle);
    const hit = contact && this.contactHit(contact, origin, system);
    const hits = this.benchmarks.span('hitProjection', () =>
      hit ? [hit] : this.findHits(particle, origin, system, contact, sample),
    );

    // Preserve the collision's UV chart in world space for material copying.
    let surface: SurfaceSample | undefined;

    if (hit && contact?.surface) {
      const point = contact.point.clone();

      if (system.simulationSpace !== 'world') point.applyMatrix4(system.getSimulationToWorldMatrix());

      surface = { material: contact.material, surface: contact.surface, point };
    }

    this.projectHits(particle, hits, trigger, surface);
  }

  private canProject(particle: Particle): boolean {
    return (
      !!this.system &&
      this.maxDecals > 0 &&
      this.maxHits !== 0 &&
      particleRatio(particle, this.ratio) &&
      (!this.tags || tagsIntersect(this.tags, particle.tags ?? [])) &&
      this.conditionAllows(particle, this.system!, 0)
    );
  }

  private projectHits(
    particle: Particle,
    hits: THREE.Intersection[],
    trigger: DecalTrigger,
    surface?: SurfaceSample,
  ): void {
    if (
      !this.system ||
      this.maxDecals <= 0 ||
      this.maxHits === 0 ||
      !particleRatio(particle, this.ratio) ||
      (this.tags && !tagsIntersect(this.tags, particle.tags ?? []))
    )
      return;

    // Apply the configured selection policy before allocating persistent marks.
    const selected = this.hitSelection(hits, particle, this.maxHits);

    if (!Array.isArray(selected)) return;

    const limit = this.maxHits === undefined || this.maxHits < 0 ? undefined : this.maxHits;
    const valid = selected.filter(candidate => this.validHit(candidate)).slice(0, limit);

    for (const hit of valid) {
      if (this.rateOverDistance <= 0) {
        this.create(particle, hit, surface, trigger);
        continue;
      }

      for (const sample of this.pathSampler.sample(hit, this.rateOverDistance)) {
        if (sample.endpoint) {
          this.create(particle, hit, surface, trigger);
          continue;
        }

        // Reproject interpolated candidates to retain real surface normals, UVs and material groups.
        const reach = sample.span + this.depth;
        this.raycaster.near = 0;
        this.raycaster.far = reach * 2;
        this.raycaster.set(sample.point.clone().addScaledVector(sample.normal, reach), sample.normal.clone().negate());
        const projected = raycastDecalTargets(this.raycaster, [hit.object as THREE.Mesh])[0];
        if (!projected) continue;
        const origin = this.worldPosition(particle);
        projected.distance = origin.distanceTo(projected.point);
        const ray = this.hitRays.get(hit)
          ?? new THREE.Ray(origin, projected.point.clone().sub(origin).normalize());
        this.hitRays.set(projected, ray.clone());
        this.create(particle, projected, undefined, trigger);
      }
    }
  }

  private isDuplicate(hit: THREE.Intersection, parameters: DecalParameters, commit = false): boolean {
    if (!(this.duplicateDistance > 0)) return false;
    hit.object.updateWorldMatrix(true, false);
    const p = hit.point.clone().applyMatrix4(hit.object.matrixWorld.clone().invert());
    let contacts = this.recentContacts.get(hit.object);
    if (!contacts) {
      contacts = new Map();
      this.recentContacts.set(hit.object, contacts);
    }
    // The small local hash only suppresses recent contacts in the same tiny receiver-local patch.
    const distance =
      Math.min(this.duplicateDistance, Math.min(parameters.size.x, parameters.size.y) * 0.25) /
      Math.max(hit.object.matrixWorld.getMaxScaleOnAxis(), 1e-6);
    const n = hit.face?.normal ?? parameters.normal;
    const key = [
      ...p.toArray().map(value => Math.floor(value / distance)),
      ...n.toArray().map(value => Math.round(value * 4)),
    ].join(':');
    const previous = contacts.get(key);
    if (previous !== undefined && this.time - previous < this.duplicateInterval) return true;
    if (commit) contacts.set(key, this.time);
    if (contacts.size > this.maxDecals * 2) {
      for (const [key, time] of contacts) if (this.time - time > this.duplicateInterval) contacts.delete(key);
    }
    return false;
  }

  private contactHit(
    contact: CollisionHit,
    origin: THREE.Vector3,
    system: ParticleSystem,
  ): THREE.Intersection | undefined {
    const target = contact.object;

    if (
      !target ||
      !this.supported(target) ||
      !(contact.point instanceof THREE.Vector3) ||
      !(contact.normal instanceof THREE.Vector3) ||
      contact.normal.lengthSq() <= 0
    )
      return;

    const point = contact.point.clone();
    const normal = contact.normal.clone();

    if (system.simulationSpace !== 'world') {
      point.applyMatrix4(system.getSimulationToWorldMatrix());
      normal.transformDirection(system.getSimulationToWorldMatrix());
    }

    // Adapt collision world normals to the mesh-local convention used by raycast faces.
    target.updateWorldMatrix(true, false);
    normal.applyMatrix3(new THREE.Matrix3().getNormalMatrix(target.matrixWorld).invert()).normalize();
    const distance = origin.distanceTo(point);

    if (!Number.isFinite(distance) || !Number.isFinite(normal.lengthSq())) return;

    return { object: target, point, distance, face: { a: 0, b: 0, c: 0, materialIndex: 0, normal } };
  }

  private findHits(
    particle: Particle,
    origin: THREE.Vector3,
    system: ParticleSystem,
    contact?: CollisionHit,
    sample?: DecalProjectionContext,
  ): THREE.Intersection[] {
    // A collision without target identity still supplies a useful projection direction.
    let contactDirection: THREE.Vector3 | undefined;

    if (
      contact?.normal instanceof THREE.Vector3 &&
      Number.isFinite(contact.normal.lengthSq()) &&
      contact.normal.lengthSq() > 0
    ) {
      contactDirection = contact.normal.clone().negate();

      if (system.simulationSpace !== 'world') contactDirection.transformDirection(system.getSimulationToWorldMatrix());
    }

    // Ordinary samplers return world directions; segment samplers return bounded simulation-space paths.
    const sampled =
      contactDirection ?? (typeof this.direction === 'function' ? this.direction(particle, sample) : this.direction);
    const directions = Array.isArray(sampled) ? sampled : [sampled];
    // Ordinary radial directions share membership collection and world-matrix updates.
    if (directions.every(direction => direction instanceof THREE.Vector3)) {
      return this.queryHits(origin, directions as readonly THREE.Vector3[], system, this.maxDistance);
    }
    const hits: THREE.Intersection[] = [];

    for (const direction of directions) {
      if (direction instanceof THREE.Line3) {
        // Work on a copy so sampler-owned segments remain unchanged.
        const segment = direction.clone();

        if (system.simulationSpace !== 'world') {
          const frame = system.getSimulationToWorldMatrix();
          segment.start.applyMatrix4(frame);
          segment.end.applyMatrix4(frame);
        }

        const delta = segment.delta(new THREE.Vector3());
        const distance = delta.length();

        if (Number.isFinite(distance) && distance > 1e-8) {
          hits.push(...this.queryHits(segment.start, [delta], system, distance, true));
        }
      } else {
        // Direction rays use the renderer's configured range.
        hits.push(...this.queryHits(origin, [direction], system, this.maxDistance));
      }
    }

    return hits;
  }

  private queryHits(
    origin: THREE.Vector3,
    directions: readonly THREE.Vector3[],
    system: ParticleSystem,
    distance: number,
    sweep = false,
  ): THREE.Intersection[] {
    const backend = system.modules
      .flatMap(module => module.withDependents())
      .find(module => isCollisionModule(module))?.backend;

    // Reuse collision membership and filters; otherwise collect supported scene meshes once.
    const targets: THREE.Mesh[] = [];

    if (!(backend instanceof ThreeCollisionBackend)) {
      system.scene?.updateWorldMatrix(true, true);
      system.scene?.traverse(object => {
        if (this.supported(object)) targets.push(object);
      });
    }

    const hits: THREE.Intersection[] = [];
    this.raycaster.near = sweep ? 1e-8 : 0;
    this.raycaster.far = distance;

    for (const direction of directions) {
      if (!(direction instanceof THREE.Vector3)) continue;

      const length = Math.hypot(direction.x, direction.y, direction.z);

      if (!Number.isFinite(length) || length === 0) continue;

      this.raycaster.set(origin, new THREE.Vector3(direction.x / length, direction.y / length, direction.z / length));
      const candidates =
        backend instanceof ThreeCollisionBackend
          ? backend.raycast(this.raycaster)
          : raycastDecalTargets(this.raycaster, targets);

      if (sweep) {
        // Cast back from the endpoint as well to find outward-facing exit surfaces
        // without changing a target's material side or touching its shaders.
        this.raycaster.near = 0;
        this.raycaster.set(origin.clone().add(direction), this.raycaster.ray.direction.clone().negate());
        const exits =
          backend instanceof ThreeCollisionBackend
            ? backend.raycast(this.raycaster)
            : raycastDecalTargets(this.raycaster, targets);

        for (const exit of exits) candidates.push({ ...exit, distance: distance - exit.distance });
        candidates.sort((a, b) => a.distance - b.distance);

        // Raycasters can report a triangle seam twice. Keep distinct entry/exit surfaces,
        // including multiple intersections with the same mesh, without duplicate marks.
        for (const candidate of candidates) {
          if (
            !this.validHit(candidate) ||
            candidate.distance <= 1e-8 ||
            hits.some(hit => hit.object === candidate.object && hit.point.distanceToSquared(candidate.point) < 1e-12)
          )
            continue;
          this.hitRays.set(candidate, this.raycaster.ray.clone());
          hits.push(candidate);
        }
      } else {
        const hit = candidates.find(candidate => this.validHit(candidate));

        if (hit) {
          this.hitRays.set(hit, this.raycaster.ray.clone());
          hits.push(hit);
        }
      }
    }

    return hits;
  }

  private create(
    particle: Particle,
    hit: THREE.Intersection,
    surface: SurfaceSample | undefined,
    trigger: DecalTrigger,
  ): void {
    // Select a complete template once so all its maps remain correlated across the mark's lifetime.
    const seed = `${particle.id}:decal:${this.projectionSequence++}`;
    const materials = acceptMultiple(this.material)!;
    if (!materials.length) return;

    const index =
      this.materialIndex === undefined
        ? Math.floor(seedrandom.tychei(seed).quick() * materials.length)
        : evaluateDynamicNumber(this.materialIndex, particle.time, seed);
    if (!Number.isFinite(index)) return;

    const template = materials[THREE.MathUtils.clamp(Math.floor(index), 0, materials.length - 1)];
    const color = (template as DecalMaterial).color?.clone() ?? new THREE.Color(1, 1, 1);
    color.multiply(evaluateDynamicColor(this.color, particle.time, particle.id));
    if (this.inheritColor > 0) color.multiply(new THREE.Color(1, 1, 1).lerp(particle.color, this.inheritColor));

    // Evaluate inheritance and impulse effects before handing parameters to the callback.
    const impulse = trigger.name === 'collision' ? (trigger.data as CollisionHit).impulse.length() : 1;
    const effect = (exponent: number) => Math.pow(Math.max(0, impulse), exponent);
    const proximity = 1 - THREE.MathUtils.clamp(hit.distance / this.maxDistance, 0, 1);
    const size = evaluateDynamicVector3(this.size, particle.time, particle.id)
      .clone()
      .multiplyScalar(THREE.MathUtils.lerp(1, proximity, this.distanceAffectsSize) * effect(this.impulseAffectsSize));

    if (this.inheritScale > 0) size.multiply(new THREE.Vector3(1, 1, 1).lerp(particle.scale, this.inheritScale));

    size.set(Math.abs(size.x), Math.abs(size.y), size.z);

    // Convert the sampled mesh normal to the world-space projector orientation.
    const normal = decalHitNormal(hit);

    // Each hit receives an independent parameter snapshot and rotation seed.
    const parameters = transformEventParameters(this.eventHandler(trigger.name), trigger.data ?? hit, trigger.source, {
      position: hit.point.clone(),
      normal,
      size,
      rotation:
        (Number.isFinite(particle.rotation.z) ? particle.rotation.z : 0) +
        evaluateDynamicNumber(this.rotation, particle.time, seed),
      color,
      opacity:
        template.opacity *
        (this.inheritAlpha > 0 ? THREE.MathUtils.lerp(1, particle.alpha, this.inheritAlpha) : 1) *
        THREE.MathUtils.lerp(1, proximity, this.distanceAffectsOpacity) *
        effect(this.impulseAffectsOpacity),
      lifetime: evaluateDynamicNumber(this.lifetime, particle.time, particle.id) * effect(this.impulseAffectsLifetime),
      depth: this.depth,
      offset: this.offset,
    });

    // Cancellation and invalid dimensions must not leave owned material resources behind.
    if (
      !parameters ||
      !Number.isFinite(parameters.lifetime) ||
      parameters.lifetime <= 0 ||
      !Number.isFinite(parameters.rotation) ||
      !Number.isFinite(parameters.depth) ||
      parameters.depth <= 0 ||
      !Number.isFinite(parameters.offset) ||
      !Number.isFinite(parameters.opacity) ||
      !parameters.position.toArray().every(Number.isFinite) ||
      !parameters.normal.toArray().every(Number.isFinite) ||
      parameters.normal.lengthSq() === 0 ||
      ![parameters.size.x, parameters.size.y].every(value => Number.isFinite(value) && value > 0)
    ) {
      return;
    }

    // Reject spacing candidates before clipping/geometry allocation or persistent source registration.
    if (this.minDistance > 0 && this.spatialIndex.query(hit.object, parameters.position,
      this.minDistance, parameters.normal, true).length) return;
    if (this.isDuplicate(hit, parameters)) return;

    // Clip the projector volume against the selected surface.
    const ray =
      this.hitRays.get(hit) ??
      new THREE.Ray(
        this.worldPosition(particle),
        parameters.position.clone().sub(this.worldPosition(particle)).normalize(),
      );
    if (ray.direction.lengthSq() < 1e-10) ray.direction.copy(parameters.normal).negate();
    const warp = sampleDecalWarp(this.warp, particle, ray, hit, this.system,
      parameters.rotation, parameters.size, parameters.position);
    const geometry = this.benchmarks.span('geometryGeneration', () => this.createGeometry(hit, parameters, warp));

    if (!geometry) return;
    const material = template.clone() as DecalMaterial;

    if (this.system) this.prepareAppearance(this.system);

    material.color?.copy(parameters.color);
    const { lifetime, rotation } = parameters;
    const alpha = parameters.opacity;
    // Prepare per-geometry composition attributes before adding the geometry to a shared batch.
    const frame = this.system!.getSimulationToWorldMatrix()
      .clone()
      .multiply(
        new THREE.Matrix4().compose(
          particle.position,
          new THREE.Quaternion().setFromEuler(new THREE.Euler().setFromVector3(particle.rotation)),
          particle.scale,
        ),
      );
    const appearanceSource =
      this.appearance && !this.materialTarget && (this.materialComposite || this.materialCompositeGPU)
        ? (surface ?? intersectionSurface(hit))
        : undefined;
    const appearanceParticle =
      this.appearance?.attach(material, geometry, particle, frame, hit.object.matrixWorld, appearanceSource) ??
      particle.clone();
    this.appearance?.sync(this.materialTarget, this.materialCopySampleMode, this.system!.sceneRenderer);
    const tint = parameters.color.clone();

    // Wait for valid clipped geometry before evicting the oldest decal.
    while (this.instances.length >= this.maxDecals) this.remove(0);

    const batch = this.getBatch(template, material, hit.object.receiveShadow);
    const slot = this.benchmarks.span('batchUpdate', () => batch.add(geometry, hit.object, tint, alpha));
    const decal: DecalInstance = {
      mesh: batch.mesh,
      batch,
      slot,
      geometry,
      receiver: hit.object,
      position: hit.object.worldToLocal(parameters.position.clone()),
      color: tint,
      renderedOpacity: alpha,
      materialTemplate: template,
      age: 0,
      lifetime,
      alpha,
      opacity: this.opacity,
      seed: particle.id,
      appearanceFrame: frame,
      appearanceParticle,
    };
    this.instances.push(decal);
    this.projections.set(decal, this.captureProjection(hit.object, parameters, warp));
    this.spatialIndex.add(decal, hit.object, parameters.position, parameters.normal);
    this.isDuplicate(hit, parameters, true);
    this.fade(decal);

    // Registered sources carry the original surface inputs, independently of decal shading.
    let sample = surface?.material
      ? surface
      : this.appearance || this.emissionTags
        ? intersectionSurface(hit)
        : undefined;

    if (sample && !sample.point.equals(parameters.position)) {
      const delta = parameters.position.clone().sub(sample.point);
      const chart = sample.surface;
      sample = {
        ...sample,
        point: parameters.position.clone(),
        surface: chart && {
          ...chart,
          uv: chart.uv.clone().add(new THREE.Vector2(chart.u.dot(delta), chart.v.dot(delta))),
        },
      };
    }

    // Optional registered sources follow the mark's surface frame and carry the original material.
    if (this.emissionTags && this.system) {
      const normal = parameters.normal.clone().normalize();
      const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      orientation.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotation));
      const transform = new THREE.Matrix4().compose(
        parameters.position.clone().addScaledVector(normal, parameters.offset),
        orientation,
        new THREE.Vector3(parameters.size.x, 1, parameters.size.y),
      );
      decal.emissionTransform = hit.object.matrixWorld.clone().invert().multiply(transform);
      decal.source = this.system.registerEmissionSource({
        tags: this.emissionTags, age: decal.age, lifetime: decal.lifetime,
        transform: this.emissionMatrix(decal),
        color: decal.color,
        alpha: decal.renderedOpacity,
        metadata: sample && {
          material: sample.material,
          surface: sample.surface && {
            uv: sample.surface.uv.clone(),
            u: sample.surface.u.clone(),
            v: sample.surface.v.clone(),
          },
          point: sample.point.clone().applyMatrix4(this.system.getSimulationToWorldMatrix().invert()),
        },
      });
      decal.source.prepareEmission = () => this.updateEmissionSource(decal);
    }
  }

  private captureProjection(
    receiver: THREE.Object3D,
    parameters: DecalParameters,
    warp: THREE.Matrix3,
  ): DecalProjection {
    const axis = new THREE.Vector3(0, 0, 1);
    const orientation = new THREE.Quaternion().setFromUnitVectors(axis, parameters.normal.clone().normalize());
    orientation.multiply(new THREE.Quaternion().setFromAxisAngle(axis, parameters.rotation));
    return {
      transform: receiver.matrixWorld.clone().invert().multiply(new THREE.Matrix4().compose(
        parameters.position, orientation, new THREE.Vector3(parameters.size.x, parameters.size.y, parameters.depth),
      )),
      warp: warp.clone(),
      offset: parameters.offset / parameters.depth,
    };
  }

  private reproject(decal: DecalInstance, scene: THREE.Scene): boolean {
    const projection = this.projections.get(decal);
    if (!projection) return false;

    // Recover the current world projector, including rigid receiver motion and scale.
    const receiverFrame = new THREE.Matrix4();
    decal.mesh.getMatrixAt(decal.slot.instance, receiverFrame);
    receiverFrame.premultiply(decal.mesh.matrixWorld);
    const position = new THREE.Vector3(), orientation = new THREE.Quaternion(), size = new THREE.Vector3();
    receiverFrame.multiply(projection.transform).decompose(position, orientation, size);
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(orientation).normalize();
    const base = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    const roll = new THREE.Euler().setFromQuaternion(base.invert().multiply(orientation)).z;
    this.raycaster.near = 0;
    this.raycaster.far = this.maxDistance;
    this.raycaster.set(position, normal.clone().negate());
    scene.updateWorldMatrix(true, true);
    const targets: THREE.Mesh[] = [];
    scene.traverseVisible(object => { if (this.supported(object)) targets.push(object); });
    const hit = this.benchmarks.span('hitProjection', () =>
      raycastDecalTargets(this.raycaster, targets).find(candidate => this.validHit(candidate)));
    if (!hit) return false;

    const parameters: DecalParameters = {
      position: hit.point.clone(), normal: decalHitNormal(hit), size,
      rotation: roll, color: decal.color.clone(), opacity: decal.alpha, lifetime: decal.lifetime,
      depth: size.z, offset: projection.offset * size.z,
    };
    const geometry = this.benchmarks.span('geometryGeneration', () =>
      this.createGeometry(hit, parameters, projection.warp));
    if (!geometry) return false;

    // Transfer the existing instance; do not rerun placement callbacks or create a new source clock.
    const material = this.createMaterial(decal.appearanceParticle ?? new Particle(), decal.materialTemplate);
    if (decal.appearanceParticle && decal.appearanceFrame && this.appearance) {
      this.appearance.attach(
        material, geometry, decal.appearanceParticle, decal.appearanceFrame, hit.object.matrixWorld);
    }
    const batch = this.getBatch(decal.materialTemplate, material, hit.object.receiveShadow);
    const slot = batch.add(geometry, hit.object, decal.color, decal.renderedOpacity);
    const previous = decal.batch;
    previous.remove(decal.slot);
    decal.geometry.dispose();
    this.spatialIndex.remove(decal);
    decal.receiver = hit.object;
    decal.position.copy(hit.object.worldToLocal(hit.point.clone()));
    decal.geometry = geometry; decal.batch = batch; decal.mesh = batch.mesh; decal.slot = slot;
    this.releaseDetachedBatch(previous);
    this.spatialIndex.add(decal, hit.object, parameters.position, parameters.normal);
    this.projections.set(decal, this.captureProjection(hit.object, parameters, projection.warp));

    if (decal.source) {
      const emissionRotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), parameters.normal);
      emissionRotation.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), roll));
      decal.emissionTransform = hit.object.matrixWorld.clone().invert().multiply(new THREE.Matrix4().compose(
        hit.point.clone().addScaledVector(parameters.normal, parameters.offset), emissionRotation,
        new THREE.Vector3(size.x, 1, size.y),
      ));
      const surface = intersectionSurface(hit);
      const metadata = decal.source.metadata;
      decal.source.update({ metadata: { ...(metadata && typeof metadata === 'object' ? metadata : {}),
        material: surface.material, surface: surface.surface,
        point: hit.point.clone().applyMatrix4(this.system!.getSimulationToWorldMatrix().invert()),
      } });
    }
    return true;
  }

  private releaseDetachedBatch(batch: DecalBatch): void {
    if (batch.mesh.parent === (this.system?.scene ?? this.system)
      || this.instances.some(instance => instance.batch === batch)) return;
    for (const [key, value] of this.batches) if (value === batch) this.batches.delete(key);
    batch.dispose();
  }

  private createGeometry(
    hit: THREE.Intersection,
    parameters: DecalParameters,
    warp: THREE.Matrix3,
  ): THREE.BufferGeometry | undefined {
    const target = hit.object as THREE.Mesh;
    target.updateWorldMatrix(true, false);

    if (Math.abs(target.matrixWorld.determinant()) < Number.EPSILON) return;

    const { size, rotation, depth, offset } = parameters;
    const normal = parameters.normal.clone().normalize();
    const footprint = decalWarpBounds(warp);
    if (!footprint) return;
    // Clip only the actual asymmetric footprint, rather than its origin-centered enclosing rectangle.
    const extents = footprint.getSize(new THREE.Vector2());
    const center = footprint.getCenter(new THREE.Vector2());
    const dimensions = new THREE.Vector3(size.x * extents.x, size.y * extents.y, depth);

    // DecalGeometry projects along local +Z; particle Z rotation supplies surface roll.
    const axis = new THREE.Vector3(0, 0, 1);
    const orientation = new THREE.Quaternion().setFromUnitVectors(axis, normal);
    orientation.multiply(new THREE.Quaternion().setFromAxisAngle(axis, rotation));
    const projectorPosition = parameters.position
      .clone()
      .add(new THREE.Vector3(center.x * size.x, center.y * size.y, 0).applyQuaternion(orientation));
    const geometry = this.benchmarks.span('receiverProjection', () => createDecalGeometry(
      target,
      projectorPosition,
      new THREE.Euler().setFromQuaternion(orientation),
      dimensions,
    ));
    // Preserve impact-anchored inverse-warp coordinates without another per-vertex shader attribute.
    let coordinates = geometry.getAttribute('uv');
    for (let i = 0; i < coordinates.count; i++) {
      coordinates.setXY(i, coordinates.getX(i) + center.x / extents.x, coordinates.getY(i) + center.y / extents.y);
    }
    this.trimGeometry(geometry, warp, extents);
    coordinates = geometry.getAttribute('uv');
    const positions = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');

    if (
      !positions.count ||
      !positions.array.every(Number.isFinite) ||
      (normals && !normals.array.every(Number.isFinite))
    ) {
      geometry.dispose();
      return;
    }

    // Fold inverse translation into the UV origin to retain the same six shader coefficients.
    // This supports centered point-to-point bridges without another attribute/binding.
    const inverse = warp.clone().invert(),
      m = inverse.elements;
    const determinant = m[0] * m[4] - m[3] * m[1];
    const shift = new THREE.Vector2(
      (m[4] * m[6] - m[3] * m[7]) / determinant,
      (m[0] * m[7] - m[1] * m[6]) / determinant,
    );
    const denominator = m[8] - m[2] * shift.x - m[5] * shift.y;
    if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-8
      || !shift.toArray().every(Number.isFinite)) {
      geometry.dispose();
      return;
    }
    if (shift.lengthSq() > 0) {
      for (let i = 0; i < coordinates.count; i++) {
        coordinates.setXY(i, coordinates.getX(i) + shift.x / extents.x,
          coordinates.getY(i) + shift.y / extents.y);
      }
    }
    const columns = [
      [m[0] / denominator, m[3] / denominator, m[1] / denominator, m[4] / denominator],
      [m[2] / denominator, m[5] / denominator, extents.x, extents.y],
    ];
    if (!columns.flat().every(value => Number.isFinite(Math.fround(value)))) {
      geometry.dispose();
      return;
    }
    for (let column = 0; column < 2; column++) {
      const values = new Float32Array(positions.count * 4);
      for (let vertex = 0; vertex < positions.count; vertex++) values.set(columns[column], vertex * 4);
      geometry.setAttribute(`decalWarp${column}`, new THREE.BufferAttribute(values, 4));
    }

    // Offset the clipped surface, then store it locally so rigid target motion carries the mark.
    geometry.translate(normal.x * offset, normal.y * offset, normal.z * offset);
    geometry.applyMatrix4(target.matrixWorld.clone().invert());
    return geometry;
  }

  /** Remove only coverage already rejected by the inverse-warp shader mask. */
  private trimGeometry(geometry: THREE.BufferGeometry, warp: THREE.Matrix3, extents: THREE.Vector2): void {
    const polygon = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => {
      const point = new THREE.Vector3(x - 0.5, y - 0.5, 1).applyMatrix3(warp);
      return new THREE.Vector2(0.5 + point.x / point.z / extents.x, 0.5 + point.y / point.z / extents.y);
    });
    trimDecalGeometry(geometry, polygon);
  }

  private createMaterial(particle: Particle, template: THREE.Material): DecalMaterial {
    const material = template.clone() as DecalMaterial;
    material.transparent = true;
    material.depthWrite = false;

    const color = evaluateDynamicColor(this.color, particle.time, particle.id);

    if (this.inheritColor > 0) {
      color.multiply(new THREE.Color(1, 1, 1).lerp(particle.color, this.inheritColor));
    }
    material.color?.multiply(color);
    return material;
  }

  private fade(decal: DecalInstance): void {
    const alpha = decal.alpha * evaluateDynamicNumber(decal.opacity, decal.age / decal.lifetime, decal.seed);
    decal.renderedOpacity = Number.isFinite(alpha) ? THREE.MathUtils.clamp(alpha, 0, 1) : 0;
    this.benchmarks.span('batchUpdate', () =>
      decal.batch.update(decal.slot, decal.receiver, decal.color, decal.renderedOpacity),
    );
  }

  private emissionMatrix(decal: DecalInstance): THREE.Matrix4 {
    decal.receiver.updateWorldMatrix(true, false);
    const transform = decal.receiver.matrixWorld.clone().multiply(decal.emissionTransform!);

    if (this.system && this.system.simulationSpace !== 'world') {
      this.system.updateWorldMatrix(true, false);
      transform.premultiply(this.system.getSimulationToWorldMatrix().clone().invert());
    }

    return transform;
  }

  private updateEmissionSource(decal: DecalInstance): void {
    decal.source?.update({ transform: this.emissionMatrix(decal), color: decal.color, alpha: decal.renderedOpacity,
      age: decal.age, lifetime: decal.lifetime });
  }

  private remove(index: number): void {
    const [decal] = this.instances.splice(index, 1);
    this.spatialIndex.remove(decal);
    this.projections.delete(decal);
    decal.source?.dispose();
    decal.batch.remove(decal.slot);
    decal.geometry.dispose();
    this.releaseDetachedBatch(decal.batch);
  }

  clear(): void {
    this.cancelGPUSelectiveReadback();
    this.continuousTicks.clear();
    this.pathSampler.reset();
    this.projectionSequence = 0;
    this.time = 0;
    this.simulationAgeToken = undefined;
    this.simulationAgeStep = 0;
    this.recentContacts = new WeakMap();
    this.spatialIndex.clear();
    this.readbackDeltaTime = 0;
    while (this.instances.length) this.remove(this.instances.length - 1);
    this.batches.forEach(batch => batch.dispose());
    this.batches.clear();
    this.releaseCoverage?.();
    this.releaseCoverage = undefined;
  }

  override reset(): void {
    super.reset();
    this.clear();
  }

  private detach(): void {
    this.dispose();
    this.system = undefined;
  }

  destroy(): void {
    this.detach();
    this.clear();
    super.reset();
  }
}
