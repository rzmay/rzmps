import type { ParticleCondition, ParticleGPUCondition } from './particleCondition.types';
import EventReceiver, { type EventExecutionContext, type EventReceiverOptions } from '../events/EventReceiver';
import Particle, {
  type ParticleInitializer, type GPUParticleInitializer,
  type ParticleInitializationContext, type GPUParticleInitializationContext,
} from './Particle';
import ParticleSystem from './ParticleSystem';
import type { Tag } from '../types/tag.types';
import type { StrictMultiple } from '../types/multiple.types';
import acceptMultiple from '../utils/acceptMultiple';
import tagsIntersect from './tags/tagsIntersect';
import SpatialEffect from '../spatial/effects/SpatialEffect';
import { getSceneSpatialEffects } from '../spatial/effects/sceneSpatialEffects';
import SpatialEffectCollection, { type SpatialEffectRequirement } from '../spatial/effects/SpatialEffectCollection';
export type { SpatialEffectConstructor, SpatialEffectRequirement } from '../spatial/effects/SpatialEffectCollection';
import Priority from '../enums/Priority';
import type { GPUEventBatch } from '../events/gpu/SharedGPUEventBatch';
import type {
  GPUParticleLike, GPUParticleRenderBufferState, GPUParticleUpdateContext,
} from '../simulation/gpu/Particle';
import type { Node } from 'three/webgpu';
import { GPUDynamicParameterStore } from '../values/GPUDynamicParameterStore';
import ParticleSpatialGrid, {
  type ParticleSpatialGridOptions, type ParticleSpatialGridRenderer,
} from '../spatial/structures/ParticleSpatialGrid';
import ParticleOctree, {
  type OctreeAggregator,
  type OctreeConfig,
} from '../spatial/structures/ParticleOctree';

export interface ModuleExecutionContext extends EventExecutionContext {
  /** Owning module; available to functional callbacks without a `this` binding. */
  readonly module: Module;
  readonly octree?: ParticleOctree<unknown>;
  readonly spatialEffects: SpatialEffectCollection;
}
export interface ModuleGPUExecutionContext extends GPUParticleUpdateContext {
  /** Owning module, including its cached dynamic GPU value evaluator. */
  readonly module: Module;
  readonly events: GPUEventBatch;
  readonly spatialGrid?: ParticleSpatialGrid;
  readonly spatialEffects: SpatialEffectCollection;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ModuleUpdate<Data = any> = (
  particle: Particle<Data>,
  deltaTime: number,
  context: ModuleExecutionContext,
) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ModuleCondition<Data = any> = ParticleCondition<ModuleExecutionContext, Data>;

export type ModuleGPUUpdate = (
  /** Shader-node particle view; mutate fields through TSL assignment methods. */
  particle: GPUParticleLike,
  deltaTime: Node<'float'>,
  context: ModuleGPUExecutionContext,
) => void;

export type ModuleGPUCondition = ParticleGPUCondition<ModuleGPUExecutionContext>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ModuleOptions<Data = any> extends EventReceiverOptions {
  initializeParticle?: ParticleInitializer<Data>;
  initializeParticleGPU?: GPUParticleInitializer;
  /** Shared preparation work, called once before processing particles. */
  prepare: (context: ModuleExecutionContext) => void;
  // <0 runs as permanent pre-movement, 0..1 as transient pre-movement, >=1 as transient render-time.
  /** Execution phase:
   * negative is permanent before movement,
   * 0–1 is transient before movement,
   * 1 or greater is transient after movement.
  */
  priority: number | Priority;

  /** Restricts processing to particles sharing a selected tag; omission accepts every tag. */

  tags: StrictMultiple<Tag>;
  /** Additional per-particle predicate, evaluated after tag matching. */
  condition: ModuleCondition<Data>;
  /** Optional TSL condition callback for GPU processing. */
  conditionGPU: ModuleGPUCondition | null;
  /** TSL modifier used when GPU processing is active. */
  modifyGPU: ModuleGPUUpdate | null;
  /** Explicit module effect collection; supplying an empty array suppresses automatic discovery. */
  spatialEffects: SpatialEffect[];
  /** Filters effects collected by this module. */
  spatialEffectFilter: (spatialEffect: SpatialEffect) => boolean;
  /** Constructors selecting scene effects for this module during prepare. */
  /** Constructors discover scene matches; instances include that exact effect directly. */
  requireSpatialEffects: SpatialEffectRequirement | SpatialEffectRequirement[];
  /** Enables a managed CPU ParticleOctree with default options. */
  useOctree: boolean;
  /** Configures and implicitly enables the managed CPU ParticleOctree. */
  octreeOptions: Partial<OctreeConfig>;
  /** Aggregate factory used while rebuilding the managed CPU ParticleOctree. */
  octreeAggregator: OctreeAggregator<unknown>;
  /** Enables a managed GPU ParticleSpatialGrid with default options. */
  useSpatialGrid: boolean;
  /** Configures and implicitly enables the managed GPU ParticleSpatialGrid. */
  spatialGridOptions: Partial<ParticleSpatialGridOptions>;
}

const ModulePriority = Priority;
let moduleCPUUnsupported: ModuleUpdate = () => {
  throw new Error('This particle module does not support CPU processing.');
};
let moduleGPUUnsupported: ModuleGPUUpdate = () => {
  throw new Error('This particle module does not support GPU processing.');
};

/**
 * Per-particle modifier with priority phases, tag filtering, and a once-per-update preparation hook.
 * `Data` types `particle.data` in the callbacks; it is TypeScript-only and defaults to `any`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default class Module<Data = any> extends EventReceiver {
  static get Priority() {
    return ModulePriority;
  }

  /** Whether this module participates in ordinary per-particle modification. */
  get modifiesParticles(): boolean { return true; }

  static get CPU_UNSUPPORTED(): ModuleUpdate {
    return moduleCPUUnsupported;
  }
  static set CPU_UNSUPPORTED(value: ModuleUpdate) {
    moduleCPUUnsupported = value;
  }

  static get GPU_UNSUPPORTED(): ModuleGPUUpdate {
    return moduleGPUUnsupported;
  }
  static set GPU_UNSUPPORTED(value: ModuleGPUUpdate) {
    moduleGPUUnsupported = value;
  }

  declare executionContext?: ModuleExecutionContext;

  // Sub-modules on which this module depends.
  // Useful for pre-processing or combining priority stages.
  public dependents: Module[] = [];
  /** Optional birth hooks; ordinary modifier modules do not run initialization work. */
  initializeParticle?(particle: Particle<Data>, context: ParticleInitializationContext): void;
  initializeParticleGPU?(particle: GPUParticleLike, context: GPUParticleInitializationContext): void;

  tags?: Tag[];
  condition: ModuleCondition<Data>;
  conditionGPU?: ModuleGPUCondition;
  private readonly _hasCustomCondition: boolean;
  private readonly collectedSpatialEffects = new SpatialEffectCollection();

  get spatialEffects(): SpatialEffectCollection { return this.collectedSpatialEffects; }
  set spatialEffects(effects: SpatialEffect[]) {
    this.collectedSpatialEffects.replace(effects, this.requireSpatialEffects);
  }

  explicitSpatialEffects?: SpatialEffect[];
  spatialEffectFilter?: (spatialEffect: SpatialEffect) => boolean;
  requireSpatialEffects?: SpatialEffectRequirement[];
  octree?: ParticleOctree<unknown>;
  readonly useOctree: boolean;
  readonly octreeOptions: Partial<OctreeConfig>;
  readonly octreeAggregator?: OctreeAggregator<unknown>;
  readonly useSpatialGrid: boolean;
  spatialGridOptions?: Partial<ParticleSpatialGridOptions>;
  protected spatialGrid?: ParticleSpatialGrid;

  priority = Priority.Permanent;
  modifyGPU: ModuleGPUUpdate;
  /** Cached GPU dynamic values, shared by class methods and functional GPU callbacks. */
  public readonly evaluateDynamicGPU = new GPUDynamicParameterStore();
  /** @deprecated Use evaluateDynamicGPU; retained for existing component subclasses. */
  protected get gpuParameters(): GPUDynamicParameterStore { return this.evaluateDynamicGPU; }
  private _gpuParameterVersion = 0;
  private _version = 0;
  private _gpuStructureSignature = '';

  get version(): number {
    return this._version;
  }

  get gpuParameterUploadCount(): number {
    return this.evaluateDynamicGPU.uploadCount;
  }

  set needsUpdate(value: boolean) {
    if (value) this._version += 1;
  }

  /** Wraps a per-particle callback; options select filtering, spatial collection, and priority. */
  public _modify: ModuleUpdate<Data>;
  /** @internal Function-defined preparation hook, preserved by demo serialization. */
  public readonly _prepare?: (context: ModuleExecutionContext) => void;

  constructor(modify: ModuleUpdate<Data>, options: Partial<ModuleOptions<Data>> = {}) {
    super(options);
    this._modify = modify;
    this.initializeParticle = options.initializeParticle ?? this.initializeParticle;
    this.initializeParticleGPU = options.initializeParticleGPU ?? this.initializeParticleGPU;
    this._prepare = options.prepare;
    this.tags = acceptMultiple(options.tags);
    this._hasCustomCondition = options.condition !== undefined;
    this.condition = options.condition ?? (() => true);
    this.conditionGPU = options.conditionGPU ?? undefined;
    this.priority = options.priority ?? this.priority;
    this.modifyGPU = options.modifyGPU ?? Module.GPU_UNSUPPORTED;
    this.explicitSpatialEffects = options.spatialEffects;
    this.spatialEffectFilter = options.spatialEffectFilter;
    this.requireSpatialEffects = acceptMultiple(options.requireSpatialEffects);
    this.useOctree = options.useOctree ?? options.octreeOptions !== undefined;
    this.octreeOptions = options.octreeOptions ?? {};
    this.octreeAggregator = options.octreeAggregator;
    this.useSpatialGrid = options.useSpatialGrid ?? options.spatialGridOptions !== undefined;
    this.spatialGridOptions = options.spatialGridOptions;
  }

  /** Whether modification, birth hooks and custom conditions support GPU processing. */
  get supportsGPU(): boolean {
    return (!this.initializeParticle || !!this.initializeParticleGPU)
      && this.modifyGPU !== Module.GPU_UNSUPPORTED
      && (!this._hasCustomCondition || this.conditionGPU !== undefined);
  }

  public syncGPUConfiguration(): void {
    this.evaluateDynamicGPU.sync();
    if (this.evaluateDynamicGPU.version !== this._gpuParameterVersion) {
      this._gpuParameterVersion = this.evaluateDynamicGPU.version;
      this._version += 1;
    }

    const options = (this as Module & { options?: unknown }).options;
    const structureSignature = this.getGPUValueStructure(options);
    if (this._gpuStructureSignature && structureSignature !== this._gpuStructureSignature) {
      this._version += 1;
    }
    this._gpuStructureSignature = structureSignature;
  }

  /** Applies tag and condition selection before invoking the particle callback. */
  public modify(particles: Particle[], deltaTime: number, context: ModuleExecutionContext): void {
    const end = this.benchmarks.begin('update');
    try { this.modifyPopulation(particles, deltaTime, context); } finally { end?.(); }
  }

  private modifyPopulation(particles: Particle[], deltaTime: number, context: ModuleExecutionContext): void {
    particles.filter((p) => (
      p.alive
      && (!this.tags || tagsIntersect(this.tags, p.tags ?? []))
      && this.condition(p, (context.system.getParticleDeltaTime?.(p, deltaTime) ?? deltaTime), context)
    ))
      .forEach((p) => this._modify(p, (context.system.getParticleDeltaTime?.(p, deltaTime) ?? deltaTime), context));
  }

  /** @internal Freezes one event batch for preparation, conditions, and all particle callbacks. */
  protected override createExecutionContext(context: EventExecutionContext): ModuleExecutionContext {
    // Preparation can create the managed tree; keep the shared context's octree access live.
    const extended = { ...context, module: this, spatialEffects: this.spatialEffects };
    return Object.freeze(Object.defineProperty(extended, 'octree', {
      enumerable: true,
      get: () => this.octree,
    }));
  }

  /** Flattens dependents before this module; priority sorting still determines execution phases. */
  public withDependents(): Module[] {
    // Run dependents before this
    return [
      ...(this.dependents.flatMap(d => d.withDependents())),
      this,
    ]
  }

  /** Optional non-advancing resource preparation. Does not run ordinary prepare/update callbacks. */
  public async prepareResources(_system: ParticleSystem, _renderer: ParticleSpatialGridRenderer): Promise<void> {
    void _system;
    void _renderer;
  }

  /** Requests a maximum simulation step; Infinity leaves system timing unchanged. */
  public getSimulationTimestep(_requestedDt: number): number {
    void _requestedDt;
    return Infinity;
  }

  /** Maximum solver steps recovered in one incoming interval. Infinity preserves normal catch-up behavior. */
  public getSimulationSubstepLimit(): number { return Infinity; }

  /** Prepares shared work once per system update; the base implementation collects matching spatial effects. */
  public prepare(context: ModuleExecutionContext): void {
    this.prepareCollections(context.system);
    this._prepare?.(context);
  }

  private prepareCollections(particleSystem: ParticleSystem): void {
    this.prepareSpatialEffects(particleSystem);
    if (!this.useOctree || particleSystem.isGPUProcessingActive) return;

    let bounds = this.octreeOptions.bounds;
    if (!bounds) {
      if (particleSystem.boundingBox.isEmpty()) particleSystem.updateBoundingBox();
      if (!particleSystem.boundingBox.isEmpty()) bounds = particleSystem.boundingBox;
    }

    if (!this.octree) {
      this.octree = new ParticleOctree(
        { tags: this.tags, ...this.octreeOptions, bounds: bounds?.clone() },
        this.octreeAggregator,
      );
    } else if (!this.octreeOptions.bounds && bounds) {
      this.octree.setBounds(bounds);
    }
    this.octree.tags = this.octreeOptions.tags ?? this.tags;
    this.octree.rebuild(particleSystem.particles);
  }

  /** Returns the managed CPU structure after prepare(), when enabled. */
  public getParticleOctree(): ParticleOctree<unknown> | undefined {
    return this.octree;
  }

  /** Dependency hook used by function-defined and class-based GPU neighbor modules. */
  public getParticleSpatialGrid(particleSystem: ParticleSystem): ParticleSpatialGrid | undefined {
    if (!this.useSpatialGrid) return undefined;
    this.spatialGrid ??= particleSystem.acquireParticleSpatialGrid(
      this.spatialGridOptions ?? {},
    );
    return this.spatialGrid;
  }

  /** Updates managed-grid configuration. Subdivision changes acquire a newly sized grid. */
  public setSpatialGridOptions(options: Partial<ParticleSpatialGridOptions>): this {
    this.spatialGridOptions ??= {};
    const structural = options.brickSubdivisions !== undefined
      || options.cellSubdivisions !== undefined;
    Object.assign(this.spatialGridOptions, options);
    if (structural) this.spatialGrid = undefined;
    else this.spatialGrid?.setOptions(options);
    this.needsUpdate = true;
    return this;
  }

  /** Optional GPU compute pass, scheduled after the spatial grid is built and before this module modifies particles. */
  public computeGPU(
    _context: ModuleGPUExecutionContext,
    _renderer: ParticleSpatialGridRenderer,
    _grid?: ParticleSpatialGrid,
  ): void {
    void _context;
    void _renderer;
    void _grid;
  }

  /** Optional render-time GPU pass, after transient particle attributes have been evaluated. */
  public renderGPU(
    _context: ModuleGPUExecutionContext,
    _renderBuffers: GPUParticleRenderBufferState,
    _renderer: ParticleSpatialGridRenderer,
    _grid?: ParticleSpatialGrid,
  ): void {
    void _context;
    void _renderBuffers;
    void _renderer;
    void _grid;
  }

  /** Persistent CPU motion constraint after integration, with the same tag/condition selection as modify(). */
  public finalize(_particle: Particle, _deltaTime: number, _context: ModuleExecutionContext): void {
    void _particle; void _deltaTime; void _context;
  }

  /** Persistent GPU constraint after integration and transient commit, before death events and allocation accounting.
   * The system applies this module's tags and GPU condition to the final particle state. */
  public finalizeGPU(
    _particle: GPUParticleLike,
    _deltaTime: Node<'float'>,
    _context: GPUParticleUpdateContext,
    _grid?: ParticleSpatialGrid,
  ): void {
    void _particle;
    void _deltaTime;
    void _context;
    void _grid;
  }

  // Optional clean up hook for modules that require it
  /** Releases managed CPU and GPU spatial acceleration references. */
  public cleanup() {
    this.octree = undefined;
    this.spatialGrid = undefined;
  }

  protected prepareSpatialEffects(particleSystem: ParticleSystem): void {
    const requirements = this.requireSpatialEffects ?? [];
    const matches = (effect: SpatialEffect) => !requirements.length || requirements.some(entry =>
      typeof entry === 'function' ? effect instanceof entry : effect === entry);
    const effects = new Set<SpatialEffect>();
    const include = (effect: SpatialEffect) => {
      if (!this.spatialEffectFilter || this.spatialEffectFilter(effect)) effects.add(effect);
    };

    // Direct requirements need no scene membership. Explicit lists still suppress scene traversal.
    for (const entry of requirements) if (entry instanceof SpatialEffect) include(entry);
    if (Array.isArray(this.explicitSpatialEffects)) {
      for (const effect of this.explicitSpatialEffects) if (matches(effect)) include(effect);
    } else if (requirements.length) {
      if (particleSystem.scene) {
        for (const effect of getSceneSpatialEffects(particleSystem.scene)) if (matches(effect)) include(effect);
      }
    }
    this.collectedSpatialEffects.replace(effects, requirements);
  }

  // Recursively describe GPU option structure; numeric values stay in dynamic parameter storage.
  private getGPUValueStructure(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'boolean' || typeof value === 'string') return `${typeof value}:${value}`;
    if (typeof value === 'number' || typeof value === 'function') return typeof value;
    if (Array.isArray(value) || value instanceof Set) {
      const entries = Array.from(value).map(entry => this.getGPUValueStructure(entry));
      return `${Array.isArray(value) ? 'array' : 'set'}:${entries.join(',')}`;
    }
    if (typeof value !== 'object') return typeof value;

    const record = value as Record<string, unknown>;
    if ('isNode' in record) return 'node';
    const constructorName = value.constructor?.name ?? 'Object';
    if (constructorName !== 'Object') return constructorName;
    const entries = Object.keys(record).sort().map(key => `${key}=${this.getGPUValueStructure(record[key])}`);
    return `object:${entries.join(',')}`;
  }
}
