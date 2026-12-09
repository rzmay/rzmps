import type * as THREE from 'three';
import type { Node } from 'three/webgpu';
import type ParticleSystem from './ParticleSystem';
import type Particle from './Particle';
import type Renderer from './Renderer';
import type Module from './Module';
import type { LODSettings } from './LODHelper';
import type Emitter from '../emission/Emitter';
import type { SubSystemSource } from '../emission/EmissionSource';
import type { GPUEmissionSupportReport } from '../emission/gpu/GPUEmissionRunBufferState';
import type { EndBehavior } from '../enums/EndBehavior';
import type { MaxCulling } from '../enums/MaxCulling';
import type { SimulationSpace } from '../enums/SimulationSpace';
import type { SourceLossBehavior } from '../enums/SourceLossBehavior';
import type { EventScope } from '../events/EventReceiver';
import type { EventSubscriptions } from '../events/events.utils';
import type { LiveCubemapOptions } from '../rendering/renderers/LiveCubemap';
import type { GPUParticleLike } from '../simulation/gpu/Particle';
import type ParticleSpatialGrid from '../spatial/structures/ParticleSpatialGrid';
import type { ParticleSpatialGridOptions } from '../spatial/structures/ParticleSpatialGrid';
import type SpatialEffect from '../spatial/effects/SpatialEffect';
import type { Multiple } from '../types/multiple.types';
import type { Tag } from '../types/tag.types';
import type { DynamicValue } from '../values/dynamicValue.types';

/** Construction options; fields can be omitted to use the documented defaults. */
export interface ParticleSystemOptions {
  /** Sources that create particles. Omission creates one default emitter; pass [] for manual particles. */
  emitters: Multiple<Emitter>;
  /** Views of the simulated population. Omission creates a sprite renderer; pass [] for simulation only. */
  renderers: Multiple<Renderer>;
  /** Ordered composition of particle modifiers; numeric priority determines the execution phase. */
  modules: Multiple<Module>;
  /** Explicit generic spatial effects, combined with matching scene effects. */
  spatialEffects: Multiple<SpatialEffect>;
  /** Selects which discovered or explicit spatial effects may affect this system. */
  spatialEffectFilter: (spatialEffect: SpatialEffect) => boolean;
  /** Enables generic spatial-effect processing.
   * @defaultValue true */
  useSpatialEffects: boolean;
  /** Filters built-in bounded effects against conservative system travel bounds. */
  spatialEffectBoundsFiltering: boolean;
  /** Nonnegative multiplier applied to simulation delta seconds.
   * @defaultValue 1 */
  simulationSpeed: number;
  /** Emission cycle length in seconds, independent of particle lifetime.
   * @defaultValue 10 */
  duration: number;
  /** Simulates a cycle before normal playback begins.
   * @defaultValue false */
  prewarm: boolean;
  /**
   * Seeds this system's CPU random stream and offsets its GPU hashes, so a fresh run replays the same
   * stochastic choices for the same inputs. Omit for unseeded behavior. See the Integrating With Applications
   * guide for CPU and GPU guarantees.
   */
  seed: number | string;
  /** Fixed prewarm steps per second; invalid values fall back to 24.
   * @defaultValue 24 */
  prewarmFPS: number;
  /**
   * Whether to divide large simulation intervals into smaller steps.
   *
   * When enabled (default), elapsed time is simulated in increments of at most
   * substepDeltaTime. Each increment performs normal emission, particle updates,
   * and spatial interactions, improving collisions, forces, emission timing, and
   * other time-dependent behavior after irregular or delayed frames.
   *
   * Substepping is more computationally expensive because multiple simulation
   * updates may occur during one rendered frame. Only the most recent maxCatchup
   * seconds are simulated; null estimates this limit from emitter lifetimes and
   * system duration. An internal step-count safeguard also bounds work.
   *
   * When disabled, the entire elapsed interval is processed in one simulation
   * step. Continuous births still receive distributed spawn times and per-particle
   * deltas, but spatial interactions, collisions, and nonlinear motion may be
   * inaccurate over large intervals. This is faster and may suit simple effects
   * or performance-sensitive applications.
   *
   * Neither mode guarantees exact reconstruction of missed frames.
   * @default true
   */
  substep: boolean;
  /** Maximum simulation step in seconds. Defaults to 1 / prewarmFPS. */
  substepDeltaTime: number;
  /** Maximum simulation seconds recovered per interval; null uses duration and finite emitter lifetimes.
   * @default null */
  maxCatchup: number | null;
  /** Restarts the emission cycle after duration.
   * @defaultValue true */
  looping: boolean;
  /** Controls cleanup after a nonlooping system ends; existing particles may remain.
   * @defaultValue EndBehavior.None */
  endBehavior: EndBehavior;
  /** Maximum retained particles; excess particles are culled during simulation. */
  maxParticles: number;
  /** Begin preparing GPU particle storage when estimated population exceeds this fraction of capacity.
   * Uses the built-in population estimator; 1 means 100%, and lower values prepare earlier.
   * Must be greater than zero and at most one. @default 1 */
  capacityGrowthThreshold: number;
  /** Initial GPU particle-slot reserve, rounded to a capacity tier and capped by maxParticles.
   * Defaults to ParticleSystem.Settings.GPU_INITIAL_BUFFER_SIZE. Does not create particles. */
  initialCapacity: number;
  /** Chooses whether old or newly spawned particles are culled at capacity.
   * @defaultValue MaxCulling.New */
  maxCullingMode: MaxCulling;
  /** Camera-distance limit for normal updates; zero disables distance culling.
   * @defaultValue 0 */
  simulationDistance: number;
  /** Distance-based simulated population quality; omission disables LOD. */
  lod: Partial<LODSettings>;
  /** Gravity acceleration vector; supplying it enables gravity unless gravityModifier overrides that choice. */
  gravity: THREE.Vector3;
  /** Particle-age-dependent gravity multiplier; defaults to 1 with explicit gravity, otherwise 0. */
  gravityModifier: DynamicValue<number>;
  /** Multiplier for velocity inherited from movement of the emitter context. */
  inheritVelocity: number;
  /** World, Local, Transform or per-particle Source coordinates; changing modes preserves existing world poses. */
  simulationSpace: SimulationSpace;
  /** Live world-space frame for Transform mode; a Matrix4 is caller-managed. Omission uses identity. */
  simulationSpaceTransform: THREE.Object3D | THREE.Matrix4 | null;
  /** Source mode behavior when an emitting source disappears. Defaults to detach at its last valid frame. */
  sourceLossBehavior: SourceLossBehavior;
  /** Requests GPU simulation when a WebGPURenderer and compatible components are available. */
  gpuProcessing: boolean;

  /** Enables dynamic environment captures; requires renderer/camera context from rendering. */

  useLiveCubemap: boolean;
  /** Dynamic reflection capture options; capture work is separate from simulation. */
  cubemapSettings: Partial<LiveCubemapOptions>;
  /** Legacy shorthand for cubemapSettings.fps. */
  liveCubemapFPS: number;
  /** Legacy shorthand for cubemapSettings.resolutionScale. */
  liveCubemapResolutionScale: number;
  /** Legacy shorthand for cubemapSettings.intensity. */
  liveCubemapIntensity: number;
}

/** Source-system context for a subsystem's GPU eligibility predicate. */
export interface SubSystemGPUContext {
  /** The parent system whose live particle or captured event is being tested. */
  system: ParticleSystem;
  childSystem: ParticleSystem;
  /** Current parent-particle neighborhood, when requested by the predicate. */
  spatialGrid?: ParticleSpatialGrid;
  /** Undefined for continuous emission; captured GPUEventType for event emission. */
  eventType?: Node<'uint'>;
}

/** TSL predicate; optional grid options request a fresh, system-managed parent query grid. */
export type SubSystemGPUCondition = ((
  particle: GPUParticleLike,
  deltaTime: Node<'float'>,
  context: SubSystemGPUContext,
) => Node<'bool'>) & { spatialGridOptions?: Partial<ParticleSpatialGridOptions> };

/** Parent-event emission and inheritance; child systems share their parent simulation clock. */
export interface SubSystemOptions {
  /** Predicate or switch selecting whether a parent particle may trigger child emission. */
  shouldEmit: boolean | ((source: SubSystemSource) => boolean);
  /** GPU counterpart of shouldEmit; false still disables emission on both backends. */
  shouldEmitGPU: SubSystemGPUCondition | null;
  /** Select parent source tags, using the same intersection rule as modules/renderers. */
  tags?: Tag[];
  /** Named events, optionally with CPU and TSL context handlers. */
  onEvent?: EventSubscriptions;
  events?: readonly string[];
  /** Exclusive event origins; an explicit attachment value overrides the emitter scope. */
  eventScope?: EventScope;
  /** Fraction of eligible parent particles selected for subsystem emission. */
  ratio: number;
  /** Emits while a parent particle remains alive, using an independent emission context. */
  emitContinuous: boolean;
  /** Starts child emission from collision events reported by a Collision module. */
  emitOnCollision: boolean;
  /** Starts child emission when a parent particle is born. */
  emitOnSpawn: boolean;
  /** Starts child emission when a parent particle expires. */
  emitOnDeath: boolean;
  /** Blends child scale with the triggering particle scale; zero retains child configuration. */
  inheritScale: number;
  /** Blends child lifetime with the parent lifetime; zero retains independent child timing. */
  inheritLifetime: number;
  /** Blends child color with the triggering particle color. */
  inheritColor: number;
  /** Blends child alpha with the triggering particle alpha. */
  inheritAlpha: number;
  /** Blends child mass with the triggering particle mass. */
  inheritMass: number;
  inheritVelocity: number;

  /** Exponent scaling burst counts and emission rates by contact impulse; zero disables scaling. */
  impulseAffectsCount?: number;
  /** Exponent controlling contact-impulse scaling of child size. */

  impulseAffectsScale: number;
  /** Exponent controlling contact-impulse scaling of child velocity. */
  impulseAffectsSpeed: number;
  /** Exponent controlling contact-impulse scaling of child lifetime. */
  impulseAffectsLifetime: number;
  /** Exponent controlling contact-impulse scaling of child mass. */
  impulseAffectsMass: number;
  /** Aligns child emission with collision impulse direction. */
  impulseAffectsAlignment: boolean;
  /** Minimum contact impulse needed to trigger collision emission. */
  impulseThreshold: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ParticleListener<Data = any> = (particle: Particle<Data>) => void;

/** Describes whether every emitter and subsystem can use GPU-native emission. */
export interface ParticleSystemGPUEmissionSupportReport {
  supported: boolean;
  reasons: string[];
  emitters: GPUEmissionSupportReport[];
  subsystems: Array<{
    system: ParticleSystem;
    supported: boolean;
    reasons: string[];
  }>;
}
