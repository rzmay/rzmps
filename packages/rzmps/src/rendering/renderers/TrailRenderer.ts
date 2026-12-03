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
import type { GPUParticleReadbackField } from '../../simulation/gpu/GPUSelectiveReadbackState';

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
}

type RenderPoint = {
  position: THREE.Vector3;
  particleTime: number;
  particleColor: THREE.Color;
  particleAlpha: number;
  particleSize: number;
  particleId: string;
}

/** Builds particle trails or ribbons; trail lifetime and vertex spacing control persistence and geometry costs. */
class TrailRenderer extends Renderer {
  /** Reusable longitudinal UV mappings, independent of the material and rendering backend. */
  static readonly TextureStretch = {
    /** Preserve the coordinates produced by textureMode. */
    Linear: (x: number): number => x,

    /** Hold the texture's center slice over the body, mapping its two halves onto world-space end caps.
     * Caps are limited to half the trail length, so short trails map the full texture continuously.
     * Zero samples the center slice everywhere. Uses worldX rather than the texture mode's U.
     */
    CapLength(capLength: number): TrailTextureStretch {
      if (!Number.isFinite(capLength) || capLength < 0) {
        throw new RangeError('Trail texture cap length must be finite and nonnegative.');
      }
      const stretch: TrailTextureStretch = (_x, worldX, trailLength) => {
        const cap = Math.min(capLength, trailLength * 0.5);
        if (cap <= 0) return 0.5;
        if (worldX < cap) return 0.5 * worldX / cap;
        if (worldX > trailLength - cap) return 1 - 0.5 * (trailLength - worldX) / cap;
        return 0.5;
      };

      // Preserve the factory argument when exporting demo code instead of serializing a closed-over variable.
      stretch.toString = () => `TrailRenderer.TextureStretch.CapLength(${capLength})`;
      return stretch;
    },
  };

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

  private materialEnvironmentState = new Map<THREE.Material, {
    envMap?: THREE.Texture | null;
    envMapIntensity?: number;
  }>();

  constructor(
    options: Partial<TrailRendererOptions> = {},
  ) {
    super(options);

    const textureLoader = new THREE.TextureLoader();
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

    this.material = options.material ?? new THREE.MeshStandardMaterial({
      map: this.texture,
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,

      ...options.materialOptions,
    });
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

  setup(system: ParticleSystem): void {
    system.addRendererObject(this.mesh);

    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      if (!(renderer instanceof WebGPURenderer)) return;
      if (system.sceneCamera && camera !== system.sceneCamera) return;
      this.rebuildGeometry(camera);
    };
  }

  protected get updateGPUUsesCPUReadback(): boolean { return true; }

  protected _updateGPU(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
    deltaTime = 0,
  ): void {
    const fields: GPUParticleReadbackField[] = ['position', 'time', 'realtime'];
    if (this.mode === TrailMode.Particle) fields.push('lifetime');
    if (this.sizeAffectsWidth || this.sizeAffectsLifetime) fields.push('scale');
    if (this.inheritParticleColor) fields.push('color', 'alpha');
    this.updateCPUFromGPU(
      buffers,
      system,
      deltaTime,
      buffers.count,
      fields,
    );
  }

  _update(particles: Particle[], system: ParticleSystem, deltaTime: number): void {
    this.particles = particles;
    this.elapsedTime += Math.max(0, deltaTime);

    this.mesh.castShadow = this.castShadow;
    this.mesh.receiveShadow = this.receiveShadow;
    this.updateMaterialEnvironment(system);

    if (this.mode === TrailMode.Particle) {
      this.updateParticleTrails(
        particles,
      );
    }

    if (system.sceneCamera) {
      this.rebuildGeometry(system.sceneCamera);
    }
  }

  destroy(): void {
    super.reset();
    this.cancelGPUSelectiveReadback();
    this.restoreMaterialEnvironment();
    this.geometry.dispose();

    this.trails.clear();

    this.mesh.removeFromParent();
  }

  clear(): void {
    this.cancelGPUSelectiveReadback();
    this.trails.clear();
    this.particles.length = 0;
  }

  private updateParticleTrails(particles: Particle[]): void {
    const now = this.elapsedTime;
    const aliveParticles = new Set<string>();

    // Adding new trail points
    particles.forEach((particle) => {
      aliveParticles.add(particle.id);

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
        };

        this.trails.set(particle.id, trail);

        this.addTrailPoint(
          trail,
          particle,
          now,
        );
      }

      trail.alive = true;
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
      if (!aliveParticles.has(id)) {
        trail.alive = false;

        if (this.dieWithParticles) {
          this.trails.delete(id);

          continue;
        }
      }

      while (trail.points.length > 0 && trail.points[0].expiresAt <= now) {
        trail.points.shift();
      }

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

    trail.points.push({
      position: particle.position.clone(),
      createdAt: now,
      expiresAt: now + Math.max(
        0,
        vertexLifetime,
      ),
    });
  }

  private getPaths(): RenderPoint[][] {
    if (this.mode === TrailMode.Ribbon) {
      return this.getRibbonPaths();
    }

    return this.getParticlePaths();
  }

  private getParticlePaths(): RenderPoint[][] {
    const paths: RenderPoint[][] = [];

    for (const trail of this.trails.values()) {
      if (trail.points.length === 0) {
        continue;
      }

      const path = trail.points.map((point): RenderPoint => ({
        position: point.position,
        particleTime: trail.particleTime,
        particleColor: trail.particleColor,
        particleAlpha: trail.particleAlpha,
        particleSize: trail.particleSize,
        particleId: trail.particleId,
      }));

      if (trail.alive) {
        const lastPosition = path[path.length - 1].position;

        if (lastPosition.distanceToSquared(trail.headPosition) > 0) {
          path.push({
            position: trail.headPosition,
            particleTime: trail.particleTime,
            particleColor: trail.particleColor,
            particleAlpha: trail.particleAlpha,
            particleSize: trail.particleSize,
            particleId: trail.particleId,
          });
        }
      }

      if (path.length >= 2) {
        paths.push(path);
      }
    }

    return paths;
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
    const paths = this.getPaths();

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
    this.mesh.worldToLocal(cameraPosition);

    for (const path of paths) {
      this.appendPathGeometry(
        path,
        cameraPosition,
        positions,
        normals,
        uvs,
        colors,
        indices,
      );
    }

    if (positions.length === 0) {
      this.setEmptyGeometry();
      return;
    }

    this.geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        positions,
        3,
      ),
    );

    this.geometry.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(
        normals,
        3,
      ),
    );

    this.geometry.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute(
        uvs,
        2,
      ),
    );

    this.geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(
        colors,
        4,
      ),
    );

    this.geometry.setIndex(indices);
    this.geometry.computeVertexNormals();
    this.geometry.setDrawRange(0, Infinity);

    if (positions.length > 0) {
      this.geometry.computeBoundingSphere();
    } else {
      this.geometry.boundingSphere = null;
    }
  }

  private setEmptyGeometry(): void {
    this.geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        new Float32Array(12),
        3,
      ),
    );

    this.geometry.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(
        new Float32Array([
          0, 0, 1,
          0, 0, 1,
          0, 0, 1,
          0, 0, 1,
        ]),
        3,
      ),
    );

    this.geometry.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute(
        new Float32Array(8),
        2,
      ),
    );

    this.geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(
        new Float32Array([
          1, 1, 1, 0,
          1, 1, 1, 0,
          1, 1, 1, 0,
          1, 1, 1, 0,
        ]),
        4,
      ),
    );

    this.geometry.setIndex([0, 1, 2, 1, 3, 2]);
    this.geometry.setDrawRange(0, 0);
    this.geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(),
      0,
    );
  }

  private appendPathGeometry(
    path: RenderPoint[],
    cameraPosition: THREE.Vector3,
    positions: number[],
    normals: number[],
    uvs: number[],
    colors: number[],
    indices: number[],
  ): void {
    if (path.length < 2) {
      return;
    }

    const baseVertex = positions.length / 3;
    const distances = new Array<number>(path.length);

    distances[0] = 0;

    for (let i = 1; i < path.length; i++) {
      distances[i] = distances[i - 1] + path[i].position.distanceTo(
        path[i - 1].position,
      );
    }

    const totalDistance = distances[distances.length - 1];

    let previousSide: THREE.Vector3 | undefined;

    for (let i = 0; i < path.length; i++) {
      const point = path[i];
      const trailT = totalDistance > 0 ? distances[i] / totalDistance : 0;
      const tangent = this.getTangent(path, i);

      const viewDirection = cameraPosition.clone().sub(point.position);

      if (viewDirection.lengthSq() > 0) {
        viewDirection.normalize();
      } else {
        viewDirection.set(0, 0, 1);
      }

      const side = new THREE.Vector3().crossVectors(tangent, viewDirection);

      if (side.lengthSq() < 0.000001) {
        if (previousSide) {
          side.copy(previousSide);
        } else {
          side.copy(this.getPerpendicular(tangent));
        }
      }

      side.normalize();

      if (previousSide && side.dot(previousSide) < 0) {
        side.negate();
      }

      previousSide = side.clone();

      const normal = new THREE.Vector3()
        .crossVectors(side, tangent)
        .normalize();

      let width = evaluateDynamicNumber(
        this.width,
        point.particleTime,
        point.particleId,
      );

      width *= evaluateDynamicNumber(
        this.widthOverTrail,
        trailT,
        point.particleId,
      );

      if (this.sizeAffectsWidth) {
        width *= point.particleSize;
      }

      const halfWidth = width * 0.5;
      const left = point.position
        .clone()
        .addScaledVector(side, -halfWidth);

      const right = point.position
        .clone()
        .addScaledVector(side, halfWidth);

      positions.push(
        left.x,
        left.y,
        left.z,

        right.x,
        right.y,
        right.z,
      );

      normals.push(
        normal.x,
        normal.y,
        normal.z,

        normal.x,
        normal.y,
        normal.z,
      );

      const u = this.getTextureU(
        i,
        path.length,
        distances[i],
        totalDistance,
      );

      // Warp only the longitudinal texture coordinate; both sides retain the same U and unchanged V.
      const stretchedU = this.textureStretch(u, distances[i], totalDistance);
      uvs.push(stretchedU, 0, stretchedU, 1);

      const lifetimeColor = evaluateDynamicColor(
        this.colorOverLifetime,
        point.particleTime,
        point.particleId,
      ).clone();

      const trailColor = evaluateDynamicColor(
        this.colorOverTrail,
        trailT,
        point.particleId,
      ).clone();

      const finalColor = lifetimeColor.multiply(trailColor);

      if (this.inheritParticleColor) {
        finalColor.multiply(
          point.particleColor,
        );
      }

      const alpha = this.inheritParticleColor ? point.particleAlpha : 1;

      colors.push(
        finalColor.r,
        finalColor.g,
        finalColor.b,
        alpha,

        finalColor.r,
        finalColor.g,
        finalColor.b,
        alpha,
      );
    }

    // Build tris
    for (let i = 0; i < path.length - 1; i++) {
      const a = baseVertex + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;

      indices.push(a, b, c, b, d, c);
    }
  }

  private getTangent(path: RenderPoint[], index: number): THREE.Vector3 {
    const tangent = new THREE.Vector3();

    if (index === 0) {
      tangent.subVectors(
        path[1].position,
        path[0].position,
      );
    } else if (
      index === path.length - 1
    ) {
      tangent.subVectors(
        path[index].position,
        path[index - 1].position,
      );
    } else {
      tangent.subVectors(
        path[index + 1].position,
        path[index - 1].position,
      );
    }

    /*
     * Duplicate trail positions can otherwise give us an
     * unusable zero-length tangent.
     */
    if (tangent.lengthSq() < 0.000001) {
      if (index > 0) {
        tangent.subVectors(
          path[index].position,
          path[index - 1].position,
        );
      }

      if (tangent.lengthSq() < 0.000001 && index < path.length - 1) {
        tangent.subVectors(
          path[index + 1].position,
          path[index].position,
        );
      }
    }

    if (tangent.lengthSq() < 0.000001) {
      tangent.set(1, 0, 0);
    }

    return tangent.normalize();
  }

  private getPerpendicular(tangent: THREE.Vector3): THREE.Vector3 {
    const reference = Math.abs(tangent.z) < 0.9
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);

    return new THREE.Vector3()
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
