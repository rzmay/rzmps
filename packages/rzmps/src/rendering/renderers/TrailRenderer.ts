import type { ColorRepresentation } from 'three';
import * as THREE from 'three';
import seedrandom from 'seedrandom';
import Renderer, { type RendererOptions } from '../../core/Renderer';
import Particle from '../../core/Particle';
import ParticleSystem from '../../core/ParticleSystem';
import type { ParticleCondition, ParticleGPUCondition } from '../../core/particleCondition.types';
import { getParticleIdentity } from '../../core/particleIdentity.utils';
import { uint } from 'three/tsl';
import type { DynamicValue } from '../../values/dynamicValue.types';
import evaluateDynamicNumber from '../../values/evaluateDynamicNumber';
import evaluateDynamicColor from '../../values/evaluateDynamicColor';
import { TrailMode } from '../../enums/TrailMode';
import { TrailTextureMode } from '../../enums/TrailTextureMode';
import defaultTex from '../../assets/textures/default.png';
import { WebGPURenderer } from 'three/webgpu';
import type { GPUParticleBufferState, GPUParticleRenderBufferState } from '../../simulation/gpu/Particle';
import type {
  GPUParticleReadbackField,
  GPUSelectiveReadbackState,
} from '../../simulation/gpu/GPUSelectiveReadbackState';

export const TRAIL_RENDERER_USER_DATA_KEY = '__rzmps_trailRenderer';

/** Remaps longitudinal texture U after textureMode, without changing the trail geometry or width.
 * @param x Texture-mode U: normalized for Stretch/DistributePerSegment, unbounded for tiled modes.
 * @param worldX Arc distance from the beginning of this trail, in world units.
 * @param trailLength Total arc length in world units.
 * @remarks Sampled at existing trail vertices and interpolated between them, like widthOverTrail.
 */
export type TrailTextureStretch = (x: number, worldX: number, trailLength: number) => number;

export interface TrailRendererOptions extends RendererOptions {
  /** Particle mode keeps one history per particle; Ribbon mode connects particles. Defaults to Particle. */
  mode: TrailMode;
  /** Trail texture or URL; defaults to the material map or the built-in sprite texture. */
  texture: string | THREE.Texture;
  /** Controls stretching versus tiling along the generated trail. Defaults to Stretch. */
  textureMode: TrailTextureMode;
  /** Remaps longitudinal texture coordinates. Defaults to TextureStretch.Linear; accepts ordinary easing functions. */
  textureStretch: TrailTextureStretch;

  /** Fraction selected by stable particle ID; zero hides all trails. Defaults to one. */
  ratio: number;
  /** Trail-point lifetime multiplier of the source particle's lifetime. Defaults to one. Particle mode only. */
  lifetime: DynamicValue<number>;
  /** Minimum spacing between retained interior vertices. Defaults to 0.1.
   * Particle mode samples motion history; Ribbon mode filters connected particles. Both retain a live endpoint,
   * so the final segment may be shorter. Smaller values retain more geometry, but do not subdivide long segments.
   */
  minimumVertexDistance: number;
  /** Removes a trail when its particle dies; false lets remaining points expire naturally. Defaults to true. */
  dieWithParticles: boolean;
  /** Number of shared strands in Ribbon mode. Defaults to 1. */
  ribbonCount: number;

  /** Base width, evaluated using particle lifetime. Defaults to one. */
  width: DynamicValue<number>;
  /** Width multiplier along normalized trail length. Defaults to one. */
  widthOverTrail: DynamicValue<number>;

  /** Multiplies trail width by particle size. Defaults to false. */
  sizeAffectsWidth: boolean;
  /** Scales trail point survival by particle size. Defaults to false. */
  sizeAffectsLifetime: boolean;

  /** Multiplies trail color by particle color. Defaults to true. */
  inheritParticleColor: boolean;
  /** Color multiplier based on source particle age. Defaults to white. */
  colorOverLifetime: DynamicValue<ColorRepresentation>;
  /** Color multiplier along normalized trail length. Defaults to white. */
  colorOverTrail: DynamicValue<ColorRepresentation>;

  /** Custom material; omission creates a transparent double-sided MeshStandardMaterial with depth writing disabled. */
  material: THREE.Material;
  /** Construction options for the default material; ignored when material is supplied. Defaults to no overrides. */
  materialOptions: THREE.MeshStandardMaterialParameters;

  /** Enables trail shadow casting when supported by scene lighting. Defaults to false. */
  castShadow: boolean;
  /** Enables shadows on trail geometry when supported by the material. Defaults to false. */
  receiveShadow: boolean;
}

type TrailPoint = {
  position: THREE.Vector3;
  createdAt: number;
  expiresAt: number;
}

type ParticleTrail = {
  particleId: string;
  points: TrailPoint[];
  alive: boolean;
  headPosition: THREE.Vector3;

  particleTime: number;
  particleColor: THREE.Color;
  particleAlpha: number;
  particleSize: number;
  /** Last recording pass that saw this particle. */
  stamp: number;
}

type RenderPoint = {
  position: THREE.Vector3;
  particleTime: number;
  particleColor: THREE.Color;
  particleAlpha: number;
  particleSize: number;
  particleId: string;
}

const TrailTextureStretch = {
  /** Preserve the coordinates produced by textureMode. */
  Linear: (x: number): number => x,

  /** Hold the texture's center slice over the body, mapping its two halves onto world-space end caps.
   * Caps are limited to half the trail length, so short trails map the full texture continuously.
   * Zero samples the center slice everywhere. Uses worldX rather than the texture mode's U.
   */
  CapLength(capLength: number): TrailTextureStretch {
    const length = Number.isNaN(capLength) ? 0 : Math.max(0, capLength);
    const stretch: TrailTextureStretch = (_x, worldX, trailLength) => {
      const cap = Math.min(length, trailLength * 0.5);
      if (cap <= 0) return 0.5;
      if (worldX < cap) return 0.5 * worldX / cap;
      if (worldX > trailLength - cap) return 1 - 0.5 * (trailLength - worldX) / cap;
      return 0.5;
    };

    // Preserve the factory argument when exporting demo code instead of serializing a closed-over variable.
    stretch.toString = () => `TrailRenderer.TextureStretch.CapLength(${length})`;
    return stretch;
  },
};

/** The most skipped GPU steps one trail renderer keeps for its next drawn step. */
const MAX_RECORDED_GPU_STEPS = 240;

/** A skipped GPU step gathered on the GPU and read back at the next drawn step. */
interface RecordedGPUStep {
  state: GPUSelectiveReadbackState;
  /** Simulation time covered by this step, including any older steps dropped before it. */
  elapsed: number;
  lifecycleGeneration: number;
}

/** Builds particle trails or ribbons; trail lifetime and vertex spacing control persistence and geometry costs. */
class TrailRenderer extends Renderer {
  /** Reusable longitudinal UV mappings, independent of the material and rendering backend. */
  static get TextureStretch() {
    return TrailTextureStretch;
  }

  /**
   * Selects a zero-based ribbon using stable particle identity, independent of population ordering/deaths.
   * @remarks GPU snapshots use slot/generation identity; CPU-only IDs use a stable hash. Renderer children
   * and grouping change the rendered population, so this helper does not support either.
   */
  static RibbonCondition(ribbonCount: number, index: number): ParticleCondition {
    const count = Math.max(1, Math.floor(ribbonCount));
    return particle => {
      const [slot, generation] = getParticleIdentity(particle);
      return particle.alive && ((slot ^ generation) >>> 0) % count === index;
    };
  }

  /**
   * GPU counterpart of RibbonCondition, using the same slot/generation identity rule.
   * @remarks Does not support renderer children or grouping. CPU trail geometry can still use GPU readback.
   */
  static RibbonConditionGPU(ribbonCount: number, index: number): ParticleGPUCondition {
    const count = Math.max(1, Math.floor(ribbonCount));
    return particle => particle.alive.notEqual(0)
      .and(particle.id.x.bitXor(particle.id.y).mod(uint(count)).equal(index));
  }

  /** Shortcut using this renderer's ribbon count. Does not support renderer children or grouping. */
  RibbonCondition(index: number): ParticleCondition {
    return TrailRenderer.RibbonCondition(this.ribbonCount, index);
  }

  /** GPU shortcut using this renderer's ribbon count. Does not support renderer children or grouping. */
  RibbonConditionGPU(index: number): ParticleGPUCondition {
    return TrailRenderer.RibbonConditionGPU(this.ribbonCount, index);
  }

  protected get groupingRatio(): number { return 1; }
  /** Particle histories or shared ribbons. Defaults to Particle. */
  mode: TrailMode = TrailMode.Particle;

  /** Explicit texture, supplied material map, or the built-in sprite texture (in that order). */
  texture: THREE.Texture;

  /** Particle-mode history lifetime multiplier. Defaults to one times the particle lifetime. */
  lifetime: DynamicValue<number> = 1;

  /** Retained interior vertex spacing in either mode. Defaults to 0.1; live endpoints can be closer. */
  minimumVertexDistance = 0.1;

  /** Remove particle histories when their source dies. Defaults to true; Particle mode only. */
  dieWithParticles = true;

  /** Number of strands in Ribbon mode. Defaults to one. */
  ribbonCount = 1;

  /** Longitudinal UV distribution. Defaults to Stretch. */
  textureMode: TrailTextureMode = TrailTextureMode.Stretch;

  /** Remaps texture-mode U at trail vertices. Defaults to TextureStretch.Linear. */
  textureStretch: TrailTextureStretch = TrailRenderer.TextureStretch.Linear;

  /** Base trail width. Defaults to one. */
  width: DynamicValue<number> = 1;

  /** Multiply width by particle size. Defaults to false. */
  sizeAffectsWidth = false;

  /** Multiply particle-mode history lifetime by particle size. Defaults to false. */
  sizeAffectsLifetime = false;

  /** Multiply trail vertex color/alpha by particle color/alpha. Defaults to true. */
  inheritParticleColor = true;

  /** Color multiplier over particle age. Defaults to white. */
  colorOverLifetime: DynamicValue<ColorRepresentation> =
    new THREE.Color(0xffffff);

  /** Width multiplier over normalized trail length. Defaults to one. */
  widthOverTrail: DynamicValue<number> = 1;

  /** Color multiplier over normalized trail length. Defaults to white. */
  colorOverTrail: DynamicValue<ColorRepresentation> =
    new THREE.Color(0xffffff);

  geometry: THREE.BufferGeometry;

  /** Supplied material(s), otherwise a transparent double-sided MeshStandardMaterial with depthWrite false. */
  material: THREE.Material | THREE.Material[];

  mesh: THREE.Mesh;

  /** Cast scene shadows where supported. Defaults to false. */
  castShadow = false;

  /** Receive scene shadows where supported. Defaults to false. */
  receiveShadow = false;

  // Necessary to store a copy for ribbons
  private particles: Particle[] = [];

  private trails: Map<string, ParticleTrail> =
    new Map();

  private elapsedTime = 0;

  // Recording runs every simulation step; geometry is built once per drawn change and viewpoint.
  private recordingOnly = false;
  private recordStamp = 0;
  private geometryVersion = 0;
  private builtGeometryVersion = -1;
  private readonly builtCameraPosition = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);

  // Reusable strip storage, grown on demand and uploaded over the written range.
  private positionData = new Float32Array(0);
  private normalData = new Float32Array(0);
  private uvData = new Float32Array(0);
  private colorData = new Float32Array(0);
  private indexData = new Uint32Array(0);
  private vertexCapacity = 0;
  private vertexCount = 0;
  private indexCount = 0;
  private attributesStale = true;

  private readonly pathPositions: THREE.Vector3[] = [];
  private readonly pathDistances: number[] = [];
  private readonly trailPoint: RenderPoint = {
    position: new THREE.Vector3(), particleTime: 0, particleColor: new THREE.Color(),
    particleAlpha: 1, particleSize: 1, particleId: '',
  };
  private readonly scratchCamera = new THREE.Vector3();
  private readonly scratchTangent = new THREE.Vector3();
  private readonly scratchView = new THREE.Vector3();
  private readonly scratchSide = new THREE.Vector3();
  private readonly scratchPreviousSide = new THREE.Vector3();
  private readonly scratchNormal = new THREE.Vector3();
  private readonly scratchReference = new THREE.Vector3();
  private readonly scratchVertex = new THREE.Vector3();
  private readonly scratchBox = new THREE.Box3();
  private readonly scratchColor = new THREE.Color();
  private readonly scratchLifetimeColor = new THREE.Color();

  private materialEnvironmentState = new Map<THREE.Material, {
    envMap?: THREE.Texture | null;
    envMapIntensity?: number;
  }>();

  constructor(
    options: Partial<TrailRendererOptions> = {},
  ) {
    super(options);

    // Textures loaded from URLs and the default material belong to this renderer; supplied ones do not.
    const loader = new THREE.TextureLoader();
    const textureLoader = { load: (url: string) => this.own(loader.load(url)) };
    if (options.texture) {
      this.texture = typeof options.texture === 'string' ? textureLoader.load(options.texture) : options.texture;
    } else {
      const material = Array.isArray(options.material) ? options.material[0] : options.material;
      this.texture = (material as THREE.MeshStandardMaterial | undefined)?.map
        ?? options.materialOptions?.map ?? textureLoader.load(defaultTex);
    }

    this.mode = (options.mode as TrailMode) ?? this.mode;
    this.ratio = options.ratio ?? this.ratio;
    this.lifetime = options.lifetime ?? this.lifetime;
    this.minimumVertexDistance = options.minimumVertexDistance ?? this.minimumVertexDistance;
    this.dieWithParticles = options.dieWithParticles ?? this.dieWithParticles;
    this.ribbonCount = options.ribbonCount ?? this.ribbonCount;
    this.textureMode = (options.textureMode as TrailTextureMode) ?? this.textureMode;
    this.textureStretch = options.textureStretch ?? this.textureStretch;

    this.width = options.width ?? this.width;
    this.sizeAffectsWidth = options.sizeAffectsWidth ?? this.sizeAffectsWidth;
    this.sizeAffectsLifetime = options.sizeAffectsLifetime ?? this.sizeAffectsLifetime;
    this.widthOverTrail = options.widthOverTrail ?? this.widthOverTrail;

    this.inheritParticleColor = options.inheritParticleColor ?? this.inheritParticleColor;
    this.colorOverLifetime = options.colorOverLifetime ?? this.colorOverLifetime;
    this.colorOverTrail = options.colorOverTrail ?? this.colorOverTrail;

    this.castShadow = options.castShadow ?? this.castShadow;
    this.receiveShadow = options.receiveShadow ?? this.receiveShadow;

    this.geometry = new THREE.BufferGeometry();
    this.setEmptyGeometry();

    this.material = options.material ?? this.own(new THREE.MeshStandardMaterial({
      map: this.texture,
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,

      ...options.materialOptions,
    }));
    // Explicit renderer textures also apply to supplied map-capable materials.
    if (options.texture && options.material) {
      const materials = Array.isArray(this.material) ? this.material : [this.material];
      for (const material of materials) {
        if ('map' in material) (material as THREE.MeshStandardMaterial).map = this.texture;
      }
    }
    this.preprocessMaterial(this.material);

    this.mesh = new THREE.Mesh(
      this.geometry,
      this.material,
    );

    // Add user data to the mesh so we can recognize it elsewhere
    this.mesh.userData[TRAIL_RENDERER_USER_DATA_KEY] = true;

    this.mesh.frustumCulled = false;
  }

  /**
   * Vertices in the current strip. Geometry storage is reused across rebuilds, so attribute counts report its
   * capacity and `geometry.drawRange` limits what is drawn.
   * @internal
   */
  get renderedVertexCount(): number {
    return this.geometry.drawRange.count > 0 ? this.vertexCount : 0;
  }

  setup(system: ParticleSystem): void {
    system.addRendererObject(this.mesh);

    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      if (!(renderer instanceof WebGPURenderer)) return;
      // Other cameras (shadows, cubemaps) draw the scene camera's strip, built once if still pending.
      if (system.sceneCamera && camera !== system.sceneCamera) {
        if (this.geometryVersion !== this.builtGeometryVersion) this.rebuildGeometry(system.sceneCamera);
        return;
      }
      // Repeated renders of an unchanged trail from the same viewpoint reuse the current strip.
      const cameraPosition = this.mesh.worldToLocal(camera.getWorldPosition(this.scratchCamera));
      if (
        this.builtGeometryVersion === this.geometryVersion
        && this.builtCameraPosition.equals(cameraPosition)
      ) return;
      this.rebuildGeometry(camera);
    };
  }

  protected get updateGPUUsesCPUReadback(): boolean { return true; }

  protected _updateGPU(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
    deltaTime = 0,
  ): void {
    // Skipped steps were gathered earlier, so their readbacks are queued ahead of this step's.
    this.readRecordedGPUSteps(system);
    this.updateCPUFromGPU(
      buffers,
      system,
      deltaTime,
      buffers.count,
      this.getReadbackFields(),
    );
  }

  private getReadbackFields(): GPUParticleReadbackField[] {
    const fields: GPUParticleReadbackField[] = ['position', 'time', 'realtime'];
    if (this.mode === TrailMode.Particle) fields.push('lifetime');
    if (this.sizeAffectsWidth || this.sizeAffectsLifetime) fields.push('scale');
    if (this.inheritParticleColor) fields.push('color', 'alpha');
    return fields;
  }

  // Skipped GPU steps gathered since the last drawn step, oldest first, and their reusable states.
  private recordedGPUSteps: RecordedGPUStep[] = [];
  private readonly freeGPUStepStates: GPUSelectiveReadbackState[] = [];
  private recordedGPUHistory: Promise<void> = Promise.resolve();
  private recordedGPUGeneration = 0;
  // The longest trail-point lifetime seen; older skipped steps would expire before they are drawn.
  private maxVertexLifetime = 0;
  private carriedGPUTime = 0;

  /**
   * Records particle-mode history for a skipped GPU step. Particles are gathered on the GPU now, while
   * they hold this step's positions, and read back in order at the next drawn step.
   * @internal
   */
  override recordSkippedStepGPU(system: ParticleSystem, deltaTime: number): void {
    // Unrecorded steps leave their time to the next recorded or drawn step.
    if (this.mode !== TrailMode.Particle || this.condition || this.conditionGPU) return;
    const limit = Math.min(MAX_RECORDED_GPU_STEPS,
      Math.ceil(this.maxVertexLifetime / Math.max(deltaTime, 1e-3)) + 1);
    let state = this.freeGPUStepStates.pop();
    let carried = 0;
    while (this.recordedGPUSteps.length >= limit) {
      const dropped = this.recordedGPUSteps.shift()!;
      carried += dropped.elapsed;
      if (state) this.freeGPUStepStates.push(dropped.state);
      else state = dropped.state;
    }
    if (this.recordedGPUSteps[0]) {
      this.recordedGPUSteps[0].elapsed += carried;
      carried = 0;
    }
    const gathered = system.gpuSimulation._gatherGPUParticles(state, this.getReadbackFields());
    if (!gathered) {
      if (state) this.freeGPUStepStates.push(state);
      // No particle to record: the dropped steps' time moves to the next record.
      if (carried > 0) this.carriedGPUTime += carried;
      return;
    }
    this.recordedGPUSteps.push({
      state: gathered,
      elapsed: this.takeSteppedTime(deltaTime) + carried + this.carriedGPUTime,
      lifecycleGeneration: system.gpuSimulation._gpuLifecycleGeneration,
    });
    this.carriedGPUTime = 0;
  }

  /** Reads gathered skipped steps and records them in order, before any later drawn step. */
  private readRecordedGPUSteps(system: ParticleSystem): void {
    if (this.recordedGPUSteps.length === 0) return;
    const steps = this.recordedGPUSteps;
    this.recordedGPUSteps = [];
    const generation = this.recordedGPUGeneration;
    const reads = steps.map(step => system.gpuSimulation._readGatheredGPUParticles(
      step.state, step.lifecycleGeneration));
    this.recordedGPUHistory = this.recordedGPUHistory.then(async () => {
      try {
        for (let index = 0; index < steps.length; index += 1) {
          const results = await reads[index];
          if (generation !== this.recordedGPUGeneration) return;
          this.elapsedTime += steps[index].elapsed;
          this.updateParticleTrails(results.filter(result => result.valid).map(result => result.particle));
          this.geometryVersion += 1;
        }
      } finally {
        this.freeGPUStepStates.push(...steps.map(step => step.state));
      }
    }).catch(() => undefined);
  }

  /** Keeps a drawn step's readback behind the skipped steps recorded before it. */
  protected override async prepareReadbackParticles(
    particles: Particle[], system: ParticleSystem, selected: boolean,
  ): Promise<void> {
    await super.prepareReadbackParticles(particles, system, selected);
    await this.recordedGPUHistory;
  }

  protected override cancelGPUSelectiveReadback(): void {
    super.cancelGPUSelectiveReadback();
    this.recordedGPUGeneration += 1;
    this.recordedGPUSteps.forEach(step => this.freeGPUStepStates.push(step.state));
    this.recordedGPUSteps = [];
    this.carriedGPUTime = 0;
  }

  _update(particles: Particle[], system: ParticleSystem, deltaTime: number): void {
    this.particles = particles;
    this.elapsedTime += this.takeSteppedTime(deltaTime);

    if (this.mode === TrailMode.Particle) {
      this.updateParticleTrails(
        particles,
      );
    }
    this.geometryVersion += 1;
    if (this.recordingOnly) return;

    this.mesh.castShadow = this.castShadow;
    this.mesh.receiveShadow = this.receiveShadow;
    this.updateMaterialEnvironment(system);

    // WebGPU builds the camera-facing strip in onBeforeRender; building here too would be discarded.
    if (system.sceneCamera && !(system.sceneRenderer instanceof WebGPURenderer)) {
      this.rebuildGeometry(system.sceneCamera);
    }
  }

  /** Records particle-mode history for a step whose render is skipped, without building geometry. @internal */
  override recordSkippedStep(particles: Particle[], system: ParticleSystem, deltaTime: number): void {
    if (this.mode !== TrailMode.Particle) return;
    this.recordingOnly = true;
    try {
      this.update(particles, system, deltaTime);
    } finally {
      this.recordingOnly = false;
    }
  }

  private readonly ownedResources: { dispose(): void }[] = [];
  private own<T extends { dispose(): void }>(resource: T): T {
    this.ownedResources.push(resource);
    return resource;
  }

  destroy(): void {
    super.reset();
    this.cancelGPUSelectiveReadback();
    this.restoreMaterialEnvironment();
    this.geometry.dispose();
    this.ownedResources.forEach(resource => resource.dispose());
    this.ownedResources.length = 0;

    this.trails.clear();
    this.freeGPUStepStates.forEach(state => state.dispose());
    this.freeGPUStepStates.length = 0;

    this.mesh.removeFromParent();
  }

  clear(): void {
    this.cancelGPUSelectiveReadback();
    this.trails.clear();
    this.particles.length = 0;
  }

  private updateParticleTrails(particles: Particle[]): void {
    const now = this.elapsedTime;
    const stamp = ++this.recordStamp;

    // Adding new trail points
    particles.forEach((particle) => {
      if (!this.particleHasTrail(particle.id)) {
        return;
      }

      let trail = this.trails.get(particle.id);

      if (!trail) {
        trail = {
          particleId: particle.id,
          points: [],
          alive: true,
          headPosition: particle.position.clone(),
          particleTime: particle.time,
          particleColor: particle.color.clone(),
          particleAlpha: particle.alpha,
          particleSize: this.getParticleSize(particle),
          stamp,
        };

        this.trails.set(particle.id, trail);

        this.addTrailPoint(
          trail,
          particle,
          now,
        );
      }

      trail.alive = true;
      trail.stamp = stamp;
      trail.headPosition.copy(particle.position);
      trail.particleTime = particle.time;
      trail.particleColor.copy(particle.color);
      trail.particleAlpha = particle.alpha;

      trail.particleSize = this.getParticleSize(particle);

      const lastPoint = trail.points[trail.points.length - 1];

      if (
        !lastPoint
        || lastPoint.position.distanceTo(particle.position) >= this.minimumVertexDistance
      ) {
        this.addTrailPoint(
          trail,
          particle,
          now,
        );
      }
    });

    // Disposing of dead trails
    for (const [id, trail] of this.trails) {
      if (trail.stamp !== stamp) {
        trail.alive = false;

        if (this.dieWithParticles) {
          this.trails.delete(id);

          continue;
        }
      }

      let expired = 0;
      while (expired < trail.points.length && trail.points[expired].expiresAt <= now) expired += 1;
      if (expired > 0) trail.points.splice(0, expired);

      if (!trail.alive && trail.points.length === 0) {
        this.trails.delete(id);
      }
    }
  }

  private addTrailPoint(trail: ParticleTrail, particle: Particle, now: number): void {
    let vertexLifetime = particle.lifetime * evaluateDynamicNumber(
      this.lifetime,
      particle.time,
      particle.id,
    );

    if (this.sizeAffectsLifetime) {
      vertexLifetime *= this.getParticleSize(
        particle,
      );
    }

    this.maxVertexLifetime = Math.max(this.maxVertexLifetime, vertexLifetime);
    trail.points.push({
      position: particle.position.clone(),
      createdAt: now,
      expiresAt: now + Math.max(
        0,
        vertexLifetime,
      ),
    });
  }

  private getRibbonPaths(): RenderPoint[][] {
    const ribbonCount = Math.max(
      1,
      Math.floor(
        this.ribbonCount,
      ),
    );

    // Ordering based on age
    const particles = this.particles
      .filter((particle) => this.particleHasTrail(particle.id))
      .sort((a, b) => a.startTime - b.startTime);

    const ribbons: RenderPoint[][] = Array.from({ length: ribbonCount }, () => []);

    particles.forEach(particle => {
      const [slot, generation] = getParticleIdentity(particle);
      const ribbonIndex = ((slot ^ generation) >>> 0) % ribbonCount;

      ribbons[ribbonIndex].push({
        position: particle.position,
        particleTime: particle.time,
        particleColor: particle.color,
        particleAlpha: particle.alpha,
        particleSize: this.getParticleSize(particle),
        particleId: particle.id,
      });
    });

    // Ribbon points are current particles rather than history samples. Apply the same spacing
    // policy here, keeping both ends so spacing edits never shorten the beam or drop its live tip.
    const minimumSquared = Math.max(0, this.minimumVertexDistance) ** 2;
    return ribbons.filter(ribbon => ribbon.length >= 2).map(ribbon => {
      const retained = [ribbon[0]];
      for (let i = 1; i < ribbon.length - 1; i++) {
        if (retained[retained.length - 1].position.distanceToSquared(ribbon[i].position) >= minimumSquared) {
          retained.push(ribbon[i]);
        }
      }
      retained.push(ribbon[ribbon.length - 1]);
      return retained;
    });
  }

  private rebuildGeometry(camera: THREE.Camera): void {
    const cameraPosition = camera.getWorldPosition(this.scratchCamera);
    this.mesh.worldToLocal(cameraPosition);
    this.builtGeometryVersion = this.geometryVersion;
    this.builtCameraPosition.copy(cameraPosition);

    this.vertexCount = 0;
    this.indexCount = 0;

    if (this.mode === TrailMode.Ribbon) {
      for (const ribbon of this.getRibbonPaths()) {
        const positions = this.pathPositions;
        positions.length = ribbon.length;
        for (let i = 0; i < ribbon.length; i++) positions[i] = ribbon[i].position;
        this.appendPathGeometry(positions, i => ribbon[i], cameraPosition);
      }
    } else {
      const point = this.trailPoint;
      const positions = this.pathPositions;
      for (const trail of this.trails.values()) {
        positions.length = 0;
        for (const trailPoint of trail.points) positions.push(trailPoint.position);
        if (
          trail.alive
          && positions.length > 0
          && positions[positions.length - 1].distanceToSquared(trail.headPosition) > 0
        ) positions.push(trail.headPosition);
        if (positions.length < 2) continue;
        point.particleTime = trail.particleTime;
        point.particleColor = trail.particleColor;
        point.particleAlpha = trail.particleAlpha;
        point.particleSize = trail.particleSize;
        point.particleId = trail.particleId;
        this.appendPathGeometry(positions, () => point, cameraPosition);
      }
    }
    this.pathPositions.length = 0;

    if (this.vertexCount === 0) {
      this.setEmptyGeometry();
      return;
    }

    this.commitGeometry();
  }

  /** Grows the reusable vertex and index storage, preserving strips already written this rebuild. */
  private reserveGeometry(vertexCount: number, indexCount: number): void {
    if (vertexCount > this.vertexCapacity) {
      const capacity = Math.max(vertexCount, Math.ceil(this.vertexCapacity * 1.5), 64);
      const grow = (source: Float32Array, itemSize: number) => {
        const next = new Float32Array(capacity * itemSize);
        next.set(source.subarray(0, this.vertexCount * itemSize));
        return next;
      };
      this.positionData = grow(this.positionData, 3);
      this.normalData = grow(this.normalData, 3);
      this.uvData = grow(this.uvData, 2);
      this.colorData = grow(this.colorData, 4);
      this.vertexCapacity = capacity;
      this.attributesStale = true;
    }
    if (indexCount > this.indexData.length) {
      const next = new Uint32Array(Math.max(indexCount, Math.ceil(this.indexData.length * 1.5), 96));
      next.set(this.indexData.subarray(0, this.indexCount));
      this.indexData = next;
      this.attributesStale = true;
    }
  }

  /** Uploads the written range, replacing attributes only after storage grew or was emptied. */
  private commitGeometry(): void {
    if (this.attributesStale) {
      this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positionData, 3));
      this.geometry.setAttribute('normal', new THREE.BufferAttribute(this.normalData, 3));
      this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvData, 2));
      this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colorData, 4));
      this.geometry.setIndex(new THREE.BufferAttribute(this.indexData, 1));
      this.attributesStale = false;
    } else {
      const ranges: [string, number][] = [['position', 3], ['normal', 3], ['uv', 2], ['color', 4]];
      for (const [name, itemSize] of ranges) {
        const attribute = this.geometry.getAttribute(name) as THREE.BufferAttribute;
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, this.vertexCount * itemSize);
        attribute.needsUpdate = true;
      }
      const index = this.geometry.index!;
      index.clearUpdateRanges();
      index.addUpdateRange(0, this.indexCount);
      index.needsUpdate = true;
    }
    this.geometry.setDrawRange(0, this.indexCount);

    // Bounds over written vertices only; storage beyond them holds stale strips.
    const box = this.scratchBox.makeEmpty();
    const data = this.positionData;
    for (let i = 0; i < this.vertexCount * 3; i += 3) {
      box.expandByPoint(this.scratchVertex.set(data[i], data[i + 1], data[i + 2]));
    }
    const sphere = this.geometry.boundingSphere ??= new THREE.Sphere();
    box.getBoundingSphere(sphere);
  }

  private setEmptyGeometry(): void {
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    this.geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]), 3));
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(8), 2));
    this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array([
      1, 1, 1, 0,
      1, 1, 1, 0,
      1, 1, 1, 0,
      1, 1, 1, 0,
    ]), 4));
    this.geometry.setIndex([0, 1, 2, 1, 3, 2]);
    this.geometry.setDrawRange(0, 0);
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
    // The next non-empty strip must restore the reusable storage.
    this.attributesStale = true;
  }

  private appendPathGeometry(
    positions: readonly THREE.Vector3[],
    pointAt: (index: number) => RenderPoint,
    cameraPosition: THREE.Vector3,
  ): void {
    const count = positions.length;
    if (count < 2) {
      return;
    }

    const baseVertex = this.vertexCount;
    this.reserveGeometry(baseVertex + count * 2, this.indexCount + (count - 1) * 6);
    const distances = this.pathDistances;
    distances.length = count;
    distances[0] = 0;

    for (let i = 1; i < count; i++) {
      distances[i] = distances[i - 1] + positions[i].distanceTo(positions[i - 1]);
    }

    const totalDistance = distances[count - 1];
    const tangent = this.scratchTangent;
    const viewDirection = this.scratchView;
    const side = this.scratchSide;
    const previousSide = this.scratchPreviousSide;
    const normal = this.scratchNormal;
    const finalColor = this.scratchColor;
    const lifetimeColor = this.scratchLifetimeColor;
    const constantTrailColor = this.colorOverTrail instanceof THREE.Color ? this.colorOverTrail : undefined;
    const constantWidthOverTrail = typeof this.widthOverTrail === 'number' ? this.widthOverTrail : undefined;
    let hasPreviousSide = false;
    let colorPoint: RenderPoint | undefined;
    let widthPoint: RenderPoint | undefined;
    let pointWidth = 0;

    for (let i = 0; i < count; i++) {
      const point = pointAt(i);
      const position = positions[i];
      const trailT = totalDistance > 0 ? distances[i] / totalDistance : 0;
      this.getTangent(positions, i, tangent);

      viewDirection.subVectors(cameraPosition, position);

      if (viewDirection.lengthSq() > 0) {
        viewDirection.normalize();
      } else {
        viewDirection.set(0, 0, 1);
      }

      side.crossVectors(tangent, viewDirection);

      if (side.lengthSq() < 0.000001) {
        if (hasPreviousSide) {
          side.copy(previousSide);
        } else {
          this.getPerpendicular(tangent, side);
        }
      }

      side.normalize();

      if (hasPreviousSide && side.dot(previousSide) < 0) {
        side.negate();
      }

      previousSide.copy(side);
      hasPreviousSide = true;

      normal.crossVectors(side, tangent).normalize();

      // Particle-mode points share one particle, so its lifetime values are evaluated once per strip.
      if (point !== widthPoint) {
        widthPoint = point;
        pointWidth = evaluateDynamicNumber(this.width, point.particleTime, point.particleId);
        if (this.sizeAffectsWidth) pointWidth *= point.particleSize;
      }

      const halfWidth = 0.5 * pointWidth * (constantWidthOverTrail ?? evaluateDynamicNumber(
        this.widthOverTrail,
        trailT,
        point.particleId,
      ));

      const vertex = (baseVertex + i * 2);
      const p = vertex * 3;
      const positionData = this.positionData;
      positionData[p] = position.x - side.x * halfWidth;
      positionData[p + 1] = position.y - side.y * halfWidth;
      positionData[p + 2] = position.z - side.z * halfWidth;
      positionData[p + 3] = position.x + side.x * halfWidth;
      positionData[p + 4] = position.y + side.y * halfWidth;
      positionData[p + 5] = position.z + side.z * halfWidth;

      const normalData = this.normalData;
      normalData[p] = normalData[p + 3] = normal.x;
      normalData[p + 1] = normalData[p + 4] = normal.y;
      normalData[p + 2] = normalData[p + 5] = normal.z;

      const u = this.getTextureU(
        i,
        count,
        distances[i],
        totalDistance,
      );

      // Warp only the longitudinal texture coordinate; both sides retain the same U and unchanged V.
      const stretchedU = this.textureStretch(u, distances[i], totalDistance);
      const uv = vertex * 2;
      this.uvData[uv] = stretchedU;
      this.uvData[uv + 1] = 0;
      this.uvData[uv + 2] = stretchedU;
      this.uvData[uv + 3] = 1;

      if (point !== colorPoint) {
        colorPoint = point;
        lifetimeColor.copy(evaluateDynamicColor(this.colorOverLifetime, point.particleTime, point.particleId));
        if (this.inheritParticleColor) lifetimeColor.multiply(point.particleColor);
      }

      finalColor.copy(lifetimeColor).multiply(
        constantTrailColor ?? evaluateDynamicColor(this.colorOverTrail, trailT, point.particleId),
      );

      const alpha = this.inheritParticleColor ? point.particleAlpha : 1;
      const c = vertex * 4;
      const colorData = this.colorData;
      colorData[c] = colorData[c + 4] = finalColor.r;
      colorData[c + 1] = colorData[c + 5] = finalColor.g;
      colorData[c + 2] = colorData[c + 6] = finalColor.b;
      colorData[c + 3] = colorData[c + 7] = alpha;
    }

    // Build tris
    const indexData = this.indexData;
    let index = this.indexCount;
    for (let i = 0; i < count - 1; i++) {
      const a = baseVertex + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;

      indexData[index++] = a;
      indexData[index++] = b;
      indexData[index++] = c;
      indexData[index++] = b;
      indexData[index++] = d;
      indexData[index++] = c;
    }
    this.indexCount = index;
    this.vertexCount = baseVertex + count * 2;
  }

  private getTangent(path: readonly THREE.Vector3[], index: number, tangent: THREE.Vector3): THREE.Vector3 {
    if (index === 0) {
      tangent.subVectors(
        path[1],
        path[0],
      );
    } else if (
      index === path.length - 1
    ) {
      tangent.subVectors(
        path[index],
        path[index - 1],
      );
    } else {
      tangent.subVectors(
        path[index + 1],
        path[index - 1],
      );
    }

    /*
     * Duplicate trail positions can otherwise give us an
     * unusable zero-length tangent.
     */
    if (tangent.lengthSq() < 0.000001) {
      if (index > 0) {
        tangent.subVectors(
          path[index],
          path[index - 1],
        );
      }

      if (tangent.lengthSq() < 0.000001 && index < path.length - 1) {
        tangent.subVectors(
          path[index + 1],
          path[index],
        );
      }
    }

    if (tangent.lengthSq() < 0.000001) {
      tangent.set(1, 0, 0);
    }

    return tangent.normalize();
  }

  private getPerpendicular(tangent: THREE.Vector3, target: THREE.Vector3): THREE.Vector3 {
    const reference = Math.abs(tangent.z) < 0.9
      ? this.scratchReference.set(0, 0, 1)
      : this.scratchReference.set(0, 1, 0);

    return target
      .crossVectors(
        tangent,
        reference,
      )
      .normalize();
  }

  private getTextureU(
    index: number,
    pointCount: number,
    distance: number,
    totalDistance: number,
  ): number {
    switch (this.textureMode) {
      case TrailTextureMode.Tile:
        return distance;

      case TrailTextureMode.RepeatPerSegment:
        return index;

      case TrailTextureMode.DistributePerSegment:
        return pointCount > 1 ? index / (pointCount - 1) : 0;

      case TrailTextureMode.Stretch:
      default:
        return totalDistance > 0 ? distance / totalDistance : 0;
    }
  }

  private getParticleSize(particle: Particle): number {
    return Math.max(
      Math.abs(particle.scale.x),
      Math.abs(particle.scale.y),
      Math.abs(particle.scale.z),
    );
  }

  private particleHasTrail(id: string): boolean {
    const ratio = THREE.MathUtils.clamp(this.ratio, 0, 1);

    if (ratio <= 0) {
      return false;
    }

    if (ratio >= 1) {
      return true;
    }

    const random = seedrandom.tychei(id).quick();
    return random < ratio;
  }

  private preprocessMaterial(material: THREE.Material | THREE.Material[]): void {
    if (Array.isArray(material)) {
      material.forEach((item) => this.preprocessMaterial(item));
      return;
    }

    material.vertexColors = true;
    material.transparent = true;
    material.needsUpdate = true;
  }

  private updateMaterialEnvironment(system: ParticleSystem): void {
    const materials = Array.isArray(this.material)
      ? this.material
      : [this.material];

    materials.forEach((material) => this.updateSingleMaterialEnvironment(material, system));
  }

  private restoreMaterialEnvironment(): void {
    this.materialEnvironmentState.forEach((original, material) => {
      const envMaterial = material as THREE.Material & {
        envMap?: THREE.Texture | null;
        envMapIntensity?: number;
      };

      envMaterial.envMap = original.envMap;
      envMaterial.envMapIntensity = original.envMapIntensity;
      material.needsUpdate = true;
    });

    this.materialEnvironmentState.clear();
  }

  private updateSingleMaterialEnvironment(
    material: THREE.Material,
    system: ParticleSystem,
  ): void {
    const envMaterial = material as THREE.Material & {
      envMap?: THREE.Texture | null;
      envMapIntensity?: number;
    };

    if (!('envMap' in envMaterial)) return;

    if (!this.materialEnvironmentState.has(material)) {
      this.materialEnvironmentState.set(material, {
        envMap: envMaterial.envMap,
        envMapIntensity: envMaterial.envMapIntensity,
      });
    }

    const original = this.materialEnvironmentState.get(material);

    if (system.useLiveCubemap) {
      const nextMap = system.liveCubemap.map ?? null;

      if (
        envMaterial.envMap !== nextMap
        || envMaterial.envMapIntensity !== system.liveCubemap.intensity
      ) {
        envMaterial.envMap = nextMap;
        envMaterial.envMapIntensity = system.liveCubemap.intensity;
        material.needsUpdate = true;
      }

      return;
    }

    if (!original) return;

    if (
      envMaterial.envMap !== original.envMap
      || envMaterial.envMapIntensity !== original.envMapIntensity
    ) {
      envMaterial.envMap = original.envMap;
      envMaterial.envMapIntensity = original.envMapIntensity;
      material.needsUpdate = true;
    }
  }
}

export default TrailRenderer;
