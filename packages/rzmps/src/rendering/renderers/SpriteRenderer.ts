import TextureAtlas from '../TextureAtlas';
import DepthMaterialCache from '../DepthMaterialCache';
import prepareTaggedSelection, { type TaggedSelection } from '../../core/tags/prepareTaggedSelection';
import selectByTags from '../../core/tags/selectByTags';
import selectByTagsGPU from '../../core/tags/selectByTagsGPU';
import type { TaggedValue } from '../../types/taggedValue.types';
import { rotateXYZ, transformDirectionGPU } from '../../simulation/gpu/transforms.utils';
import * as THREE from 'three';
import type { Node } from 'three/webgpu';
import Renderer, { type RendererOptions } from '../../core/Renderer';
import Particle from '../../core/Particle';
import ParticleSystem from '../../core/ParticleSystem';
import defaultTex from '../../assets/textures/default.png';
import UnlitSprite, { type UnlitSpriteOptions } from '../materials/unlitSprite';
import LitSprite, { type LitSpriteOptions } from '../materials/litSprite';
import WebGPUUnlitSprite from '../materials/webGPUUnlitSprite';
import WebGPULitSprite from '../materials/webGPULitSprite';
import unlitSpriteQuadVert from '../shaders/UnlitSpriteQuad.vert';
import litSpriteQuadVert from '../shaders/LitSpriteQuad.vert';
import type { DynamicValue } from '../../values/dynamicValue.types';
import evaluateDynamicNumber from '../../values/evaluateDynamicNumber';
import seedrandom from 'seedrandom';
import { SpriteMaterialType } from '../../enums/SpriteMaterialType';
import { TRAIL_RENDERER_USER_DATA_KEY } from './TrailRenderer';
import { PARTICLE_RENDERER_OBJECT_KEY } from './LiveCubemap';
import { WebGPURenderer } from 'three/webgpu';
import {
  cameraPosition,
  cameraWorldMatrix,
  cos,
  float,
  hash,
  uint,
  uniformArray,
  modelWorldMatrix,
  positionGeometry,
  sin,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { GPUParticleBufferState, GPUParticleRenderBufferState } from '../../simulation/gpu/Particle';

export const SCENE_COLOR_DATA_USER_DATA_KEY = '__rzmps_sceneColorData';

type SceneDepthData = {
  target: THREE.WebGLRenderTarget;
  materials: DepthMaterialCache;
  camera: THREE.Camera;
  frame: number;
  rendering: boolean;
};

type SceneColorData = {
  texture: THREE.FramebufferTexture;
  frame: number;
  target?: THREE.WebGLRenderTarget | null;
  face?: number;
};

type WebGPUSceneDepthData = {
  target: THREE.RenderTarget;
  materials: DepthMaterialCache;
  camera: THREE.Camera;
  rendering: boolean;
};

type HiddenSpriteRenderer = {
  object: THREE.Object3D;
  visible: boolean;
};

export const SPRITE_RENDERER_USER_DATA_KEY = '__rzmps_spriteRenderer';
export const SCENE_DEPTH_DATA_USER_DATA_KEY = '__rzmps_sceneDepthData';
export const WEBGPU_SCENE_DEPTH_DATA_USER_DATA_KEY = '__rzmps_webgpuSceneDepthData';

export interface SpriteRendererOptions extends RendererOptions {
  /** Texture-list index; omission chooses a stable random entry for each particle. */
  textureIndex?: DynamicValue<number>;
  /** Atlas animation frames per second; may vary with particle age. */
  fps: DynamicValue<number>;
  /** Faces sprites toward the active camera.
   * @defaultValue true */
  billboard: boolean;
  /** Applies perspective size falloff.
   * @defaultValue true */
  sizeAttenuation: boolean;
  /** Atlas tile size; leave at zero to derive from grid dimensions. */
  tileSize: { x: number; y: number };
  /** Atlas tile inset used to avoid adjacent-tile sampling. */
  tileMargin: { x: number; y: number };
  /** Atlas columns and rows.
   * @defaultValue { x: 1, y: 1 } */
  gridSize: { x: number; y: number };
  /** Number of animation frames in the atlas.
   * @defaultValue 1 */
  frames: number;
  /** Offsets animation by a particle-ID-seeded frame selection. */
  randomStartFrame: boolean;
  /** Opacity texture or URL, loaded during renderer setup. */
  alphaMap: string | THREE.Texture;
  material: SpriteMaterialType;
  /** Material settings; transmission and soft intersections may require scene captures. */
  materialOptions: Partial<LitSpriteOptions | UnlitSpriteOptions>;
  /** Allows sprite geometry to cast shadows when scene shadow rendering is enabled. */
  castShadow: boolean;
  /** Intersection fade distance; zero disables depth-based soft particles. */
  softParticleDistance: number;
}

/** Billboard or oriented sprites with WebGL and WebGPU material paths, optional atlases, and soft intersections. */
class SpriteRenderer extends Renderer {
  texture: THREE.Texture;
  /** Original resource tree, retained for tooling and serialization. */
  readonly textureSource: TaggedValue<string | THREE.Texture>;
  /** Optional GPU atlas created from a texture list; invalidate dynamic sources here. */
  readonly textureAtlas?: TextureAtlas;
  textureIndex?: DynamicValue<number>;
  private textureAliases: number[] = [];
  private textureAliasNode?: ReturnType<typeof uniformArray>;
  private textureListCount = 0;
  private readonly textureSelection?: TaggedSelection<string | THREE.Texture>;

  override get selectionTags(): readonly string[] {
    return this.textureSelection?.tags ?? [];
  }

  frames = 1;

  alphaMap?: THREE.Texture;

  materialType: SpriteMaterialType = SpriteMaterialType.Unlit;

  tileSize: THREE.Vector2 = new THREE.Vector2(0, 0);

  tileMargin: THREE.Vector2 = new THREE.Vector2(0, 0);

  gridSize: THREE.Vector2 = new THREE.Vector2(1, 1);

  fps: DynamicValue<number> = 1;

  billboard: boolean = true;

  sizeAttenuation: boolean = true;

  randomStartFrame: boolean = false;

  castShadow: boolean = false;

  softParticleDistance: number = 0;

  private material: THREE.ShaderMaterial;
  private quadMaterial: THREE.ShaderMaterial;
  private webgpuMaterial: THREE.Material;
  private webgpuGPUMaterial?: THREE.Material;
  private webgpuGPUMaterialBuffer?: GPUParticleBufferState | GPUParticleRenderBufferState;
  private webgpuGPUMaterialBufferVersion = -1;
  private webgpuGPUMaterialRendererVersion = -1;
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly hiddenMaterial = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    transparent: true,
    opacity: 0,
  });

  private _materialOptions?: Partial<LitSpriteOptions | UnlitSpriteOptions>;
  get materialOptions(): Partial<LitSpriteOptions | UnlitSpriteOptions> {
    return this._materialOptions ?? {};
  }
  set materialOptions(value: Partial<LitSpriteOptions | UnlitSpriteOptions> | undefined) {
    this._materialOptions = value;
    this.material?.dispose();
    this.quadMaterial?.dispose();
    this.webgpuMaterial?.dispose();
    this.material = this.loadMaterial(value);
    this.quadMaterial = this.loadMaterial(value, true);
    this.points.material = this.material;
    this.webglQuadMesh.material = this.quadMaterial;
    this.webgpuMaterial = this.loadWebGPUMaterial(value);
    this.webgpuGPUMaterial?.dispose();
    this.webgpuGPUMaterial = undefined;
    this.webgpuGPUMaterialBuffer = undefined;
    this.webgpuGPUMaterialBufferVersion = -1;
    this.webgpuMesh.material = this.webgpuMaterial;
    this.environmentSource = undefined;
    this.updateTransmissionRenderOrder();
  }

  private environmentSource?: THREE.Texture;
  private environmentRenderer?: THREE.WebGLRenderer;
  private environmentRenderTarget?: THREE.WebGLRenderTarget;

  private readonly geometry: THREE.BufferGeometry;

  private readonly points: THREE.Points;
  private readonly webglQuadGeometry: THREE.PlaneGeometry;
  private readonly webglQuadMesh: THREE.InstancedMesh;
  private webglQuadSpriteDataAttribute: THREE.InstancedBufferAttribute;
  private readonly webgpuGeometry: THREE.PlaneGeometry;
  private readonly webgpuMesh: THREE.InstancedMesh;
  private readonly gpuCameraZoom = uniform(1, 'float');
  // Inverse world rotation of the sprite mesh, refreshed each render: billboards face the camera in world space
  // while their quads are drawn in the mesh's frame, which follows any rotation of its parents.
  private readonly gpuWorldToMeshRotation = uniform(new THREE.Matrix4());
  private readonly webgpuDepthPlaceholder = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  private webgpuSpriteDataAttribute: THREE.InstancedBufferAttribute;
  private webgpuCapacity = 10000;
  private webgpuIdentityMatrixCapacity = 0;
  private webgpuInstancesUseCPUTransforms = false;

  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly cameraQuaternion = new THREE.Quaternion();
  private readonly meshRotationInverse = new THREE.Quaternion();
  private readonly rotationMatrix = new THREE.Matrix4();
  private readonly rollQuaternion = new THREE.Quaternion();
  private readonly rollAxis = new THREE.Vector3(0, 0, 1);
  private readonly euler = new THREE.Euler();
  private readonly scaleVector = new THREE.Vector3();
  private readonly color = new THREE.Color();
  private readonly cameraPosition = new THREE.Vector3();
  private readonly particleWorldPosition = new THREE.Vector3();

  constructor(texture: TaggedValue<string | THREE.Texture> = defaultTex, options: Partial<SpriteRendererOptions> = {}) {
    super(options);

    this.textureSource = texture;
    // Textures loaded from URLs belong to this renderer; textures passed in remain the caller's.
    const loader = new THREE.TextureLoader();
    const textureLoader = {
      load: (url: string, onLoad?: (texture: THREE.Texture<HTMLImageElement>) => void) => {
        const loaded = loader.load(url, onLoad);
        this.ownedTextures.push(loaded);
        return loaded;
      },
    };
    const choices = prepareTaggedSelection(
      texture,
      (value): value is string | THREE.Texture => typeof value === 'string' || value instanceof THREE.Texture,
    );
    if (choices.structured) this.textureSelection = choices;
    let sourceTexture = choices.values[0];
    if (!choices.single) {
      this.textureAtlas = new TextureAtlas(this.atlasOptions);
      const loaded = new Map<string, THREE.Texture>();
      this.textureAliases = choices.values.map(source => {
        if (typeof source !== 'string') return this.textureAtlas!.add(source);
        let image = loaded.get(source);
        if (!image) {
          image = textureLoader.load(source);
          loaded.set(source, image);
        }
        return this.textureAtlas!.add(image);
      });
      this.textureAliasNode = uniformArray(this.textureAliases, 'float');
      this.textureAtlas.update();
      this.textureListCount = this.textureAliases.length;
      sourceTexture = this.textureAtlas.texture;
    }
    this.texture =
      typeof sourceTexture === 'string'
        ? textureLoader.load(sourceTexture, tex => {
            if (!options.tileSize) {
              this.tileSize = new THREE.Vector2(
                tex.image.naturalWidth / this.gridSize.x,
                tex.image.naturalHeight / this.gridSize.y,
              );
            }
          })
        : sourceTexture;

    this.textureIndex = options.textureIndex;
    this.fps = options.fps ?? 1;
    this.billboard = options.billboard ?? this.billboard;
    this.sizeAttenuation = options.sizeAttenuation ?? true;
    this.alphaMap = typeof options.alphaMap === 'string' ? textureLoader.load(options.alphaMap) : options.alphaMap;
    this.materialType = (options.material as SpriteMaterialType) ?? this.materialType;
    this.tileSize = new THREE.Vector2(options.tileSize?.x, options.tileSize?.y);
    this.tileMargin = new THREE.Vector2(options.tileMargin?.x, options.tileMargin?.y);
    this.gridSize = new THREE.Vector2(options.gridSize?.x ?? 1, options.gridSize?.y ?? 1);
    this.castShadow = options.castShadow ?? this.castShadow;
    this.softParticleDistance = options.softParticleDistance ?? options.materialOptions?.softParticleDistance ?? 0;

    this.frames = options.frames ?? this.gridSize.x * this.gridSize.y;
    this.randomStartFrame = options.randomStartFrame ?? this.textureListCount > 0;
    if (this.textureAtlas) {
      this.gridSize.copy(this.textureAtlas.grid);
      this.frames = this.textureListCount;
      this.fps = options.fps ?? 0;
    }

    this.geometry = new THREE.BufferGeometry();

    // Set material options and load material
    this._materialOptions = options.materialOptions;
    this.material = this.loadMaterial(this._materialOptions);
    this.quadMaterial = this.loadMaterial(this._materialOptions, true);
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.castShadow = this.castShadow;
    this.points.visible = false;
    this.points.material = this.hiddenMaterial;

    this.webglQuadGeometry = new THREE.PlaneGeometry(1, 1);
    this.webglQuadSpriteDataAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(this.webgpuCapacity * 4),
      4,
    );
    this.webglQuadGeometry.setAttribute('instanceSpriteData', this.webglQuadSpriteDataAttribute);
    this.webglQuadMesh = new THREE.InstancedMesh(this.webglQuadGeometry, this.quadMaterial, this.webgpuCapacity);
    this.webglQuadMesh.frustumCulled = false;
    this.webglQuadMesh.castShadow = this.castShadow;
    this.webglQuadMesh.count = 0;
    this.webglQuadMesh.visible = false;
    this.webglQuadMesh.setColorAt(0, new THREE.Color(1, 1, 1));

    this.webgpuGeometry = new THREE.PlaneGeometry(1, 1);
    this.webgpuSpriteDataAttribute = new THREE.InstancedBufferAttribute(new Float32Array(this.webgpuCapacity * 4), 4);

    this.webgpuGeometry.setAttribute('instanceSpriteData', this.webgpuSpriteDataAttribute);

    this.webgpuMaterial = this.loadWebGPUMaterial(this._materialOptions);
    this.webgpuMesh = new THREE.InstancedMesh(this.webgpuGeometry, this.webgpuMaterial, this.webgpuCapacity);
    // Three wraps large instance matrices in a cached interleaved buffer. Dynamic
    // usage makes that wrapper upload CPU/GPU transition edits every frame.
    this.webgpuMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.webgpuMesh.frustumCulled = false;
    this.webgpuMesh.castShadow = this.castShadow;
    this.webgpuMesh.count = 0;
    this.webgpuMesh.visible = false;
    this.webgpuMesh.setColorAt(0, new THREE.Color(1, 1, 1));

    // Add user data to the points so we can recognize it elsewhere
    this.points.userData[SPRITE_RENDERER_USER_DATA_KEY] = true;
    this.webglQuadMesh.userData[SPRITE_RENDERER_USER_DATA_KEY] = true;
    this.webgpuMesh.userData[SPRITE_RENDERER_USER_DATA_KEY] = true;
    this.updateTransmissionRenderOrder();
  }

  setup(system: ParticleSystem) {
    system.addRendererObject(this.points);
    system.addRendererObject(this.webglQuadMesh);
    system.addRendererObject(this.webgpuMesh);

    this.points.onBeforeRender = (renderer, scene, camera) => {
      this.setActiveRenderer(renderer);

      if (renderer instanceof THREE.WebGLRenderer) {
        this.prepareWebGLRender(renderer, scene, camera, system);
      }
    };

    this.webglQuadMesh.onBeforeRender = (renderer, scene, camera) => {
      this.setActiveRenderer(renderer);

      if (renderer instanceof THREE.WebGLRenderer) {
        this.prepareWebGLRender(renderer, scene, camera, system);
      }
    };

    this.webgpuMesh.onBeforeRender = renderer => {
      this.setActiveRenderer(renderer);
      this.gpuWorldToMeshRotation.value.extractRotation(this.webgpuMesh.matrixWorld).invert();
    };
  }

  _update(particles: Particle[], system: ParticleSystem): void {
    const selectedParticles = this.textureSelection
      ? particles.filter(particle => this.getParticleFrame(particle) >= 0)
      : particles;
    this.setActiveRenderer(system.sceneRenderer);
    this.updateTextureAtlas(system.sceneRenderer);
    this.appearance?.attributes(this.geometry, selectedParticles, false);
    this.appearance?.attributes(this.webglQuadGeometry, selectedParticles, true);
    this.appearance?.attributes(this.webgpuGeometry, selectedParticles, true);

    // Update attributes
    if (system.sceneRenderer instanceof WebGPURenderer) {
      this.webgpuMesh.material = this.webgpuMaterial;
      if (system.sceneCamera) {
        this.updateWebGPUInstances(
          selectedParticles,
          system.sceneCamera,
          system.sceneCameraQuaternion,
          this.sizeAttenuation,
          this.billboard,
        );
      }
    } else if (this.billboard) {
      this.updateAttributes(selectedParticles);
    } else {
      this.updateWebGLQuadInstances(selectedParticles, system.sceneCamera);
    }

    // Should the points cast a shadow?
    this.points.castShadow = this.castShadow;
    this.webglQuadMesh.castShadow = this.castShadow;
    this.webgpuMesh.castShadow = this.castShadow;

    // Prefer explicit renderer settings, then the copied material's compatible reflection map.
    const copiedEnvironment = this.appearance?.environment(this.materialTarget);
    let environment: THREE.Texture | undefined;
    if (this._materialOptions && 'envMap' in this._materialOptions) {
      environment = this._materialOptions.envMap;
    } else if (system.useLiveCubemap) {
      environment = system.liveCubemap.map;
    } else {
      environment = copiedEnvironment?.envMap ?? system.scene?.environment ?? undefined;
    }

    const envIntensity =
      system.useLiveCubemap && !('envMap' in (this._materialOptions ?? {}))
        ? system.liveCubemap.intensity
        : this._materialOptions && 'envIntensity' in this._materialOptions
          ? (this._materialOptions.envIntensity ?? 1)
          : (copiedEnvironment?.envMapIntensity ?? system.scene?.environmentIntensity ?? 1);

    if (system.sceneRenderer instanceof WebGPURenderer) {
      this.updateWebGPUEnvironmentMap(environment ?? null, envIntensity);
      this.updateWebGPUSoftParticles(system.sceneRenderer, system.scene, system.sceneCamera);
      return;
    }

    this.setUniformValue('envIntensity', envIntensity);
    this.setUniformValue('sizeAttenuation', this.sizeAttenuation);

    // Set uniforms for soft particles
    this.setUniformValue('softParticles', Boolean(this.softParticleDistance));
    this.setUniformValue('softParticleDistance', this.softParticleDistance);

    // Get depth texture for soft particles
    if (!(system.sceneRenderer instanceof THREE.WebGLRenderer)) return;
    if (!(system.scene instanceof THREE.Scene)) return;
    if (!(system.sceneCamera instanceof THREE.Camera)) return;

    const depthTexture = this.getSceneDepth(system.sceneRenderer, system.scene, system.sceneCamera);
    const cameraNear = 'near' in system.sceneCamera ? system.sceneCamera.near : undefined;
    const cameraFar = 'far' in system.sceneCamera ? system.sceneCamera.far : undefined;
    const softParticles =
      this.softParticleDistance > 0 &&
      Boolean(depthTexture) &&
      typeof cameraNear === 'number' &&
      typeof cameraFar === 'number';

    if (softParticles && depthTexture) {
      this.setUniformValue('softParticles', true);
      this.setUniformValue('sceneDepthTexture', depthTexture);

      const depthResolution = this.getUniformValue<THREE.Vector2>('depthResolution', () => new THREE.Vector2());
      system.sceneRenderer.getDrawingBufferSize(depthResolution);

      this.setUniformValue('depthCameraNear', cameraNear);
      this.setUniformValue('depthCameraFar', cameraFar);
    } else {
      this.setUniformValue('softParticles', false);
    }

    // Update environment map
    this.updateEnvironmentMap(system.sceneRenderer, environment ?? null, system.useLiveCubemap);
  }

  private ensureInstanceCapacity(count: number): void {
    if (count <= this.webgpuCapacity) return;
    this.webgpuCapacity = 2 ** Math.ceil(Math.log2(count));
    for (const mesh of [this.webgpuMesh, this.webglQuadMesh]) {
      mesh.dispose();
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(this.webgpuCapacity * 16), 16).setUsage(
        THREE.DynamicDrawUsage,
      );
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.webgpuCapacity * 3), 3);
    }
    this.webgpuSpriteDataAttribute = new THREE.InstancedBufferAttribute(new Float32Array(this.webgpuCapacity * 4), 4);
    this.webgpuGeometry.setAttribute('instanceSpriteData', this.webgpuSpriteDataAttribute);
    this.webglQuadSpriteDataAttribute = new THREE.InstancedBufferAttribute(
      new Float32Array(this.webgpuCapacity * 4),
      4,
    );
    this.webglQuadGeometry.setAttribute('instanceSpriteData', this.webglQuadSpriteDataAttribute);
    this.webgpuIdentityMatrixCapacity = 0;
  }

  protected _updateGPU(buffers: GPUParticleBufferState | GPUParticleRenderBufferState, system: ParticleSystem): void {
    this.updateTextureAtlas(system.sceneRenderer);
    this.ensureInstanceCapacity(buffers.count);
    this.prepareGPUVisibility(system);
    this.gpuCameraZoom.value = system.sceneCamera instanceof THREE.PerspectiveCamera ? system.sceneCamera.zoom : 1;
    this.setActiveRenderer(system.sceneRenderer);
    this.webgpuMesh.count = Math.min(buffers.count, this.webgpuCapacity);
    this.webgpuMesh.castShadow = this.castShadow;

    if (this.webgpuGPUMaterialBuffer !== buffers) {
      this.webgpuIdentityMatrixCapacity = 0;
    }
    this.syncIdentityWebGPUInstances(this.webgpuMesh.count);
    if (this.webgpuInstancesUseCPUTransforms) {
      this.webgpuMesh.instanceMatrix.needsUpdate = true;
      this.webgpuInstancesUseCPUTransforms = false;
    }
    this.applyGPUWebGPUNodes(buffers, system);
    if ('bindIndirect' in buffers) buffers.bindIndirect(this.webgpuGeometry, system.sceneRenderer as WebGPURenderer);
    else this.webgpuGeometry.indirect = null;

    const copiedEnvironment = this.appearance?.environment(this.materialTarget);
    let environment: THREE.Texture | undefined;
    if (this._materialOptions && 'envMap' in this._materialOptions) {
      environment = this._materialOptions.envMap;
    } else if (system.useLiveCubemap) {
      environment = system.liveCubemap.map;
    } else {
      environment = copiedEnvironment?.envMap ?? system.scene?.environment ?? undefined;
    }

    const envIntensity =
      system.useLiveCubemap && !('envMap' in (this._materialOptions ?? {}))
        ? system.liveCubemap.intensity
        : this._materialOptions && 'envIntensity' in this._materialOptions
          ? (this._materialOptions.envIntensity ?? 1)
          : (copiedEnvironment?.envMapIntensity ?? system.scene?.environmentIntensity ?? 1);

    this.updateWebGPUEnvironmentMap(environment ?? null, envIntensity);
    this.updateWebGPUSoftParticles(system.sceneRenderer as WebGPURenderer, system.scene, system.sceneCamera);
  }

  private updateAttributes(particles: Particle[]) {
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array(particles.flatMap((particle: Particle) => particle.position.toArray())),
        3,
      ),
    );

    this.geometry.setAttribute(
      'scale',
      new THREE.BufferAttribute(
        new Float32Array(particles.flatMap((particle: Particle) => particle.scale.toArray())),
        3,
      ),
    );

    this.geometry.setAttribute(
      'color',
      new THREE.BufferAttribute(
        new Float32Array(particles.flatMap((particle: Particle) => particle.color.toArray().concat(particle.alpha))),
        4,
      ),
    );

    this.geometry.setAttribute(
      'spriteData',
      new THREE.BufferAttribute(
        new Float32Array(
          particles.flatMap((particle: Particle) => [
            particle.rotation.x,
            this.getParticleFrame(particle),
            particle.distortionStrength,
          ]),
        ),
        3,
      ),
    );
  }

  destroy(): void {
    super.reset();
    this.environmentRenderTarget?.dispose();
    this.environmentRenderTarget = undefined;

    this.geometry.dispose();
    this.material.dispose();
    this.textureAtlas?.dispose();
    this.ownedTextures.forEach(texture => texture.dispose());
    this.ownedTextures.length = 0;
    this.disposeMaterialCopy();
    this.webglQuadGeometry.dispose();
    this.quadMaterial.dispose();
    this.webgpuGeometry.dispose();
    this.webgpuMaterial.dispose();
    this.webgpuGPUMaterial?.dispose();
    this.webgpuDepthPlaceholder.dispose();
    this.hiddenMaterial.dispose();

    this.points.removeFromParent();
    this.webglQuadMesh.removeFromParent();
    this.webgpuMesh.removeFromParent();
  }

  clear(): void {
    this.updateAttributes([]);
    this.webglQuadMesh.count = 0;
    this.webgpuMesh.count = 0;
    this.webgpuGeometry.indirect = null;
    this.webgpuIdentityMatrixCapacity = 0;
    this.webgpuMesh.material = this.webgpuMaterial;
    this.webgpuGPUMaterial?.dispose();
    this.webgpuGPUMaterial = undefined;
    this.webgpuGPUMaterialBuffer = undefined;
    this.webgpuGPUMaterialBufferVersion = -1;
    this.webgpuGPUMaterialRendererVersion = -1;
  }

  protected onMaterialCopyChange(): void {
    if (!this.points) return;
    this.materialOptions = this._materialOptions;
  }

  private updateTextureAtlas(renderer: ParticleSystem['sceneRenderer']): void {
    if (!this.textureAtlas) return;

    this.textureAtlas.update(renderer);
    this.gridSize.copy(this.textureAtlas.grid);
    const inset = this.textureAtlas.padding / (this.textureAtlas.tileSize + 2 * this.textureAtlas.padding);
    this.setUniformValue('atlasInset', inset);
  }

  private loadMaterial(options: Partial<LitSpriteOptions | UnlitSpriteOptions> | undefined, quad: boolean = false) {
    const createMaterial = this.materialType === SpriteMaterialType.Lit ? LitSprite : UnlitSprite;
    const vertexShader = quad
      ? this.materialType === SpriteMaterialType.Lit
        ? litSpriteQuadVert
        : unlitSpriteQuadVert
      : undefined;
    const defines = {
      ...options?.defines,
      ...(!quad && { USE_POINT_SPRITE: '' }),
    };

    const material = createMaterial(this.texture, {
      ...(options ?? {}),
      defines,
      ...(vertexShader && { vertexShader }),

      atlasInset: this.textureAtlas
        ? this.textureAtlas.padding / (this.textureAtlas.tileSize + 2 * this.textureAtlas.padding)
        : 0,
      frames: this.frames,
      gridSize: this.gridSize,
      alphaMap: this.alphaMap,
      softParticleDistance: this.softParticleDistance,
    });
    this.appearance?.shader(material, false);
    return material;
  }

  private loadWebGPUMaterial(
    options: Partial<LitSpriteOptions | UnlitSpriteOptions> | undefined,
    gpuNodes?: {
      spriteDataNode: Node<'vec4'>;
      colorNode: Node<'vec3'>;
      materialCopyNodes?: ReturnType<import('../compositing/Appearance').default['nodes']>;
    },
  ) {
    const createMaterial = this.materialType === SpriteMaterialType.Lit ? WebGPULitSprite : WebGPUUnlitSprite;

    const material = createMaterial(this.texture, {
      ...(options ?? {}),

      atlasInset: this.textureAtlas?.insetNode ?? 0,
      frames: this.frames,
      gridSize: this.gridSize,
      alphaMap: this.alphaMap,
      softParticleDistance: this.softParticleDistance,
      sceneDepthTexture: this.webgpuDepthPlaceholder,
      ...(this.appearance && { materialCopyNodes: this.appearance.nodes() }),
      ...gpuNodes,
    });

    this.appearance?.trackMaterial(material);
    return material;
  }

  private hasTransmission(options: Partial<LitSpriteOptions | UnlitSpriteOptions> | undefined): boolean {
    return this.getTransmissionAmount(options) > 0;
  }

  private getTransmissionAmount(options: Partial<LitSpriteOptions | UnlitSpriteOptions> | undefined): number {
    return options?.transmission ?? (options?.transmissionMap ? 1 : 0);
  }

  private updateTransmissionRenderOrder(): void {
    const renderOrder = this.hasTransmission(this._materialOptions) ? 1 : 0;

    this.points.renderOrder = renderOrder;
    this.webglQuadMesh.renderOrder = renderOrder;
    this.webgpuMesh.renderOrder = renderOrder;

  }

  override selectRenderBackend(renderer: THREE.WebGLRenderer | WebGPURenderer): void {
    this.setActiveRenderer(renderer);
  }

  private setActiveRenderer(renderer: THREE.WebGLRenderer | WebGPURenderer | undefined): void {
    const webglActive = renderer instanceof THREE.WebGLRenderer;

    this.points.visible = webglActive && this.billboard;
    this.points.material = this.points.visible ? this.material : this.hiddenMaterial;
    this.webglQuadMesh.visible = webglActive && !this.billboard;
    this.webgpuMesh.visible = renderer instanceof WebGPURenderer;
  }

  private prepareWebGLRender(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    system: ParticleSystem,
  ): void {
    this.setUniformValue('viewportHeight', this.getWebGLRenderPassHeight(renderer));

    const isSceneCamera = !system.sceneCamera || camera === system.sceneCamera;
    this.setUniformValue('softParticles', isSceneCamera && Boolean(this.softParticleDistance));
    this.setUniformValue('useTransmission', true);
    this.setUniformValue('transmission', this.getTransmissionAmount(this._materialOptions));

    if (this.hasTransmission(this._materialOptions)) {
      const sceneColorTexture = this.getSceneColor(renderer, scene);
      this.setUniformValue('sceneColorTexture', sceneColorTexture);

      const sceneColorResolution = this.getUniformValue<THREE.Vector2>(
        'sceneColorResolution',
        () => new THREE.Vector2(),
      );
      const target = renderer.getRenderTarget();
      if (target) sceneColorResolution.set(target.width, target.height);
      else renderer.getDrawingBufferSize(sceneColorResolution);
      this.setUniformValue('sceneColorResolution', sceneColorResolution);
    }
  }

  private getWebGLRenderPassHeight(renderer: THREE.WebGLRenderer): number {
    const renderTarget = renderer.getRenderTarget();
    if (renderTarget) return renderTarget.height || 600;

    const viewport = renderer.getCurrentViewport(new THREE.Vector4());
    if (viewport.w > 0) return viewport.w;

    const drawingBufferSize = renderer.getDrawingBufferSize(new THREE.Vector2());
    return drawingBufferSize.y || 600;
  }

  private updateWebGPUInstances(
    particles: Particle[],
    camera: THREE.Camera | undefined,
    cameraQuaternion?: THREE.Quaternion,
    sizeAttenuation = true,
    billboard = true,
  ): void {
    this.ensureInstanceCapacity(particles.length);
    const count = particles.length;

    // CPU rendering writes complete transforms into these matrices. GPU node
    // materials require identity matrices before applying storage-buffer state.
    this.webgpuIdentityMatrixCapacity = 0;
    this.webgpuInstancesUseCPUTransforms = true;
    this.webgpuGeometry.indirect = null;
    this.webgpuMesh.count = count;

    if (cameraQuaternion) {
      this.cameraQuaternion.copy(cameraQuaternion);
    } else if (camera) {
      camera.getWorldQuaternion(this.cameraQuaternion);
    } else {
      this.cameraQuaternion.identity();
    }
    // Instance matrices are in the mesh's frame; express the camera's world orientation there, so billboards
    // still face the camera under a rotated parent.
    this.webgpuMesh.updateWorldMatrix(true, false);
    this.meshRotationInverse
      .setFromRotationMatrix(this.rotationMatrix.extractRotation(this.webgpuMesh.matrixWorld))
      .invert();
    this.cameraQuaternion.premultiply(this.meshRotationInverse);

    for (let index = 0; index < count; index += 1) {
      const particle = particles[index];

      if (billboard) {
        this.rollQuaternion.setFromAxisAngle(this.rollAxis, particle.rotation.x);
        this.quaternion.copy(this.cameraQuaternion).multiply(this.rollQuaternion);
      } else {
        this.euler.set(particle.rotation.x, particle.rotation.y, particle.rotation.z);
        this.quaternion.setFromEuler(this.euler);
      }
      this.scaleVector.copy(this.getWebGPUWorldScale(particle, camera, this.webgpuMesh.parent, sizeAttenuation));

      this.matrix.compose(particle.position, this.quaternion, this.scaleVector);

      this.webgpuMesh.setMatrixAt(index, this.matrix);
      this.webgpuMesh.setColorAt(index, this.color.copy(particle.color));

      this.webgpuSpriteDataAttribute.setXYZW(
        index,
        this.getParticleFrame(particle),
        particle.alpha,
        billboard ? particle.rotation.x : 0,
        particle.distortionStrength,
      );
    }

    this.webgpuMesh.instanceMatrix.needsUpdate = true;
    if (this.webgpuMesh.instanceColor) this.webgpuMesh.instanceColor.needsUpdate = true;
    this.webgpuSpriteDataAttribute.needsUpdate = true;
  }

  private syncIdentityWebGPUInstances(count: number): void {
    if (this.webgpuIdentityMatrixCapacity >= count) return;

    this.matrix.identity();

    for (let index = this.webgpuIdentityMatrixCapacity; index < count; index += 1) {
      this.webgpuMesh.setMatrixAt(index, this.matrix);
      this.webgpuMesh.setColorAt(index, this.color.setRGB(1, 1, 1));
    }

    if (this.webgpuMesh.instanceColor) this.webgpuMesh.instanceColor.needsUpdate = true;
    this.webgpuIdentityMatrixCapacity = count;
    this.webgpuMesh.instanceMatrix.needsUpdate = true;
  }

  private applyGPUWebGPUNodes(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
  ): void {
    if (
      this.webgpuGPUMaterialBuffer !== buffers ||
      this.webgpuGPUMaterialBufferVersion !== buffers.version ||
      this.webgpuGPUMaterialRendererVersion !== this.version ||
      !this.webgpuGPUMaterial
    ) {
      this.webgpuGPUMaterial?.dispose();
      this.webgpuGPUMaterial = this.loadWebGPUMaterial(this._materialOptions, {
        spriteDataNode: this.getGPUSpriteDataNode(buffers, system),
        colorNode: buffers.particle.color,
        ...(this.appearance && {
          materialCopyNodes: this.appearance.nodes(
            buffers.particle.materialCopy,
            buffers.particle.materialCopyU,
            buffers.particle.materialCopyV,
          ),
        }),
      });
      (this.webgpuGPUMaterial as THREE.Material & { positionNode?: Node }).positionNode = this.getGPUPositionNode(
        buffers,
        system,
      );
      this.webgpuGPUMaterialBuffer = buffers;
      this.webgpuGPUMaterialBufferVersion = buffers.version;
      this.webgpuGPUMaterialRendererVersion = this.version;
    }

    this.webgpuMesh.material = this.webgpuGPUMaterial;
  }

  protected getGPUConfigurationSignature(): string {
    return [
      this.texture.uuid,
      this.alphaMap?.uuid ?? '',
      this.materialType,
      this.frames,
      this.gridSize.x,
      this.gridSize.y,
      this.billboard ? 1 : 0,
      this.sizeAttenuation ? 1 : 0,
      this.randomStartFrame ? 1 : 0,
      this.softParticleDistance > 0 ? 1 : 0,
      this._materialOptions?.transmissionMap?.uuid ?? '',
      (this._materialOptions as { normalMap?: THREE.Texture } | undefined)?.normalMap?.uuid ?? '',
      this.getGPUOptionSignature(this._materialOptions),
    ].join(':');
  }

  protected onGPUConfigurationChange(): void {
    this.webgpuGPUMaterial?.dispose();
    this.webgpuGPUMaterial = undefined;
    this.webgpuGPUMaterialBuffer = undefined;
    this.webgpuGPUMaterialBufferVersion = -1;
    this.webgpuGPUMaterialRendererVersion = -1;
  }

  private getGPUPositionNode(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
  ): Node<'vec3'> {
    const particle = buffers.particle;
    const visible = this.getGPUVisibilityNode(particle, system);
    const scaleMultiplier = this.getGPUScaleMultiplierNode();
    const attenuationScale =
      !this.sizeAttenuation && system.sceneCamera instanceof THREE.PerspectiveCamera
        ? modelWorldMatrix
            .mul(vec4(particle.position, 1))
            .xyz.distance(cameraPosition)
            .max(system.sceneCamera.near)
            .div(this.gpuCameraZoom.max(0.000001))
        : float(1);
    // Read the original quad: positionLocal may include cached CPU instance transforms during a mode switch.
    const localQuad = vec3(
      positionGeometry.x.mul(particle.scale.x).mul(visible).mul(scaleMultiplier).mul(attenuationScale),
      positionGeometry.y.mul(particle.scale.y).mul(visible).mul(scaleMultiplier).mul(attenuationScale),
      float(0),
    );
    // Roll the billboard before converting camera orientation into the resolved simulation frame.
    const cosAngle = cos(particle.rotation.x);
    const sinAngle = sin(particle.rotation.x);
    const rolledQuad = vec3(
      localQuad.x.mul(cosAngle).sub(localQuad.y.mul(sinAngle)),
      localQuad.x.mul(sinAngle).add(localQuad.y.mul(cosAngle)),
      localQuad.z,
    );
    const orientedQuad = this.billboard
      ? this.gpuWorldToMeshRotation.mul(vec4(transformDirectionGPU(rolledQuad, cameraWorldMatrix), 0)).xyz
      : rotateXYZ(localQuad, particle.rotation);

    return orientedQuad.add(particle.position) as Node<'vec3'>;
  }

  private getGPUSpriteDataNode(
    buffers: GPUParticleBufferState | GPUParticleRenderBufferState,
    system: ParticleSystem,
  ): Node<'vec4'> {
    const particle = buffers.particle;
    const baseVisible = this.getGPUVisibilityNode(particle, system);
    if (this.textureSelection) {
      const index =
        this.textureIndex !== undefined
          ? this.evaluateDynamicGPU.number('textureIndex', () => this.textureIndex, particle.time, 0, particle.index)
          : this.randomStartFrame
            ? undefined
            : float(0);
      const frame = particle.realtime
        .div(1000)
        .mul(this.evaluateDynamicGPU.number('fps', () => this.fps, particle.time, 0, particle.index))
        .floor();
      const selected = selectByTagsGPU(
        this.textureSelection,
        particle.tagMask,
        tag => system.getGPURendererTagMask([tag]) ?? 0,
        particle.id.x.bitXor(particle.id.y),
        index,
        frame,
      );
      const visible = baseVisible.mul(selected.greaterThanEqual(0).select(1, 0));
      const tile = this.textureAliasNode!.element(uint(selected.max(0))) as unknown as Node<'float'>;
      return vec4(
        tile,
        particle.alpha.mul(visible),
        this.billboard ? particle.rotation.x : float(0),
        particle.distortionStrength.mul(visible),
      ).toVarying('taggedSpriteData');
    }
    const visible = baseVisible;
    const startFrame =
      this.textureIndex !== undefined
        ? this.evaluateDynamicGPU
            .number('textureIndex', () => this.textureIndex, particle.time, 0, particle.index)
            .floor()
        : this.randomStartFrame
          ? hash(particle.index.add(particle.generation.mul(65537)))
              .mul(Math.max(this.frames, 1))
              .floor()
          : float(0);
    const frame = particle.realtime
      .div(1000)
      .mul(this.evaluateDynamicGPU.number('fps', () => this.fps, particle.time, 1, particle.index))
      .floor()
      .mod(Math.max(this.frames, 1));

    const frameCount = Math.max(this.frames, 1);
    const selected = frame.add(startFrame).mod(frameCount).add(frameCount).mod(frameCount);
    const tile = this.textureAliasNode
      ? (this.textureAliasNode.element(uint(selected)) as unknown as Node<'float'>)
      : selected;
    return vec4(
      tile,
      particle.alpha.mul(visible),
      this.billboard ? particle.rotation.x : float(0),
      particle.distortionStrength.mul(visible),
    ) as Node<'vec4'>;
  }

  private updateWebGLQuadInstances(particles: Particle[], camera: THREE.Camera | undefined): void {
    this.ensureInstanceCapacity(particles.length);
    const count = particles.length;

    this.webglQuadMesh.count = count;

    for (let index = 0; index < count; index += 1) {
      const particle = particles[index];

      this.euler.set(particle.rotation.x, particle.rotation.y, particle.rotation.z);
      this.quaternion.setFromEuler(this.euler);
      this.scaleVector.copy(
        this.getWebGPUWorldScale(particle, camera, this.webglQuadMesh.parent, this.sizeAttenuation),
      );

      this.matrix.compose(particle.position, this.quaternion, this.scaleVector);

      this.webglQuadMesh.setMatrixAt(index, this.matrix);
      this.webglQuadMesh.setColorAt(index, this.color.copy(particle.color));
      this.webglQuadSpriteDataAttribute.setXYZW(
        index,
        this.getParticleFrame(particle),
        particle.alpha,
        0,
        particle.distortionStrength,
      );
    }

    this.webglQuadMesh.instanceMatrix.needsUpdate = true;
    if (this.webglQuadMesh.instanceColor) this.webglQuadMesh.instanceColor.needsUpdate = true;
    this.webglQuadSpriteDataAttribute.needsUpdate = true;
  }

  private getWebGPUWorldScale(
    particle: Particle,
    camera: THREE.Camera | undefined,
    parent: THREE.Object3D | null,
    sizeAttenuation = true,
  ): THREE.Vector3 {
    const width = particle.scale.x;
    const height = particle.scale.y;

    if (!(camera instanceof THREE.PerspectiveCamera)) {
      this.scaleVector.set(width, height, 1);
      return this.scaleVector;
    }

    this.scaleVector.set(width, height, 1);
    if (sizeAttenuation) {
      return this.scaleVector;
    }

    camera.getWorldPosition(this.cameraPosition);
    this.particleWorldPosition.copy(particle.position);
    parent?.localToWorld(this.particleWorldPosition);

    const distance = this.particleWorldPosition.distanceTo(this.cameraPosition);
    this.scaleVector.multiplyScalar(Math.max(distance, camera.near) / Math.max(camera.zoom, 0.000001));

    return this.scaleVector;
  }

  private getParticleFrame(particle: Particle): number {
    if (this.textureSelection) {
      const index =
        this.textureIndex !== undefined
          ? evaluateDynamicNumber(this.textureIndex, particle.time, particle.id)
          : this.randomStartFrame
            ? undefined
            : 0;
      const frame = Math.floor(
        (particle.realtime / 1000) * evaluateDynamicNumber(this.fps, particle.time, particle.id),
      );
      const selected = selectByTags(this.textureSelection, particle.tags, particle.id, index, frame);
      return selected < 0 ? -1 : this.textureAliases[selected];
    }
    const selected =
      (this.textureIndex !== undefined
        ? Math.floor(evaluateDynamicNumber(this.textureIndex, particle.time, particle.id))
        : this.randomStartFrame
          ? Math.floor(seedrandom.tychei(particle.id).quick() * this.frames)
          : 0) +
      (Math.floor((particle.realtime / 1000) * evaluateDynamicNumber(this.fps, particle.time, particle.id)) %
        this.frames);
    const wrapped = ((selected % this.frames) + this.frames) % this.frames;
    return this.textureAliases.length ? this.textureAliases[wrapped] : selected;
  }

  private updateWebGPUEnvironmentMap(environment: THREE.Texture | null, intensity: number): void {
    if (this.materialType !== SpriteMaterialType.Lit) return;

    const material = this.webgpuMaterial as THREE.MeshStandardMaterial;
    const nextEnvironment = environment ?? null;

    if (material.envMap === nextEnvironment && material.envMapIntensity === intensity) return;

    material.envMap = nextEnvironment;
    material.envMapIntensity = intensity;
    material.needsUpdate = true;
  }

  private updateWebGPUSoftParticles(
    renderer: WebGPURenderer,
    scene: THREE.Scene | undefined,
    camera: THREE.Camera | undefined,
  ): void {
    if (!this.softParticleDistance) return;
    if (!renderer || !scene || !camera) return;

    const depth = this.getWebGPUSceneDepth(renderer, scene, camera);
    // Materials can outlive a scene or render target. Refresh the sampler without recompiling the shader.
    for (const material of [this.webgpuMaterial, this.webgpuGPUMaterial]) {
      const node = material?.userData.sceneDepthNode;
      if (node && depth) node.value = depth;
    }
  }

  private updateEnvironmentMap(
    renderer: THREE.WebGLRenderer,
    environment: THREE.Texture | null,
    force: boolean = false,
  ): void {
    if (this.materialType !== SpriteMaterialType.Lit) return;

    if (
      // Published CubeUV maps already contain the latest capture; their sampler setup stays unchanged.
      (!force || environment?.mapping === THREE.CubeUVReflectionMapping) &&
      environment === this.environmentSource &&
      renderer === this.environmentRenderer
    ) {
      return;
    }

    this.environmentRenderTarget?.dispose();
    this.environmentRenderTarget = undefined;

    this.environmentSource = environment ?? undefined;
    this.environmentRenderer = renderer;

    if (!environment) {
      this.setEnvironmentMap(null);
      return;
    }

    // Already a PMREM CubeUV texture.
    if (environment.mapping === THREE.CubeUVReflectionMapping) {
      this.setEnvironmentMap(environment);
      return;
    }

    const pmremGenerator = new THREE.PMREMGenerator(renderer);

    let renderTarget: THREE.WebGLRenderTarget;

    if ((environment as THREE.CubeTexture).isCubeTexture) {
      renderTarget = pmremGenerator.fromCubemap(environment as THREE.CubeTexture);
    } else {
      renderTarget = pmremGenerator.fromEquirectangular(environment);
    }

    pmremGenerator.dispose();

    this.environmentRenderTarget = renderTarget;

    this.setEnvironmentMap(renderTarget.texture);
  }

  private setEnvironmentMap(environment: THREE.Texture | null): void {
    if (this.materialType !== SpriteMaterialType.Lit) return;

    const materials = [this.material, this.quadMaterial];

    materials.forEach(material => {
      material.uniforms.envMap.value = environment;
      material.uniforms.hasEnvMap.value = environment !== null;
    });

    if (!environment) {
      materials.forEach(material => {
        delete material.defines?.ENVMAP_TYPE_CUBE_UV;
        delete material.defines?.CUBEUV_TEXEL_WIDTH;
        delete material.defines?.CUBEUV_TEXEL_HEIGHT;
        delete material.defines?.CUBEUV_MAX_MIP;

        material.needsUpdate = true;
      });
      return;
    }

    const image = environment.source.data as {
      width: number;
      height: number;
    };

    const imageHeight = image.height;

    const maxMip = Math.log2(imageHeight) - 2;

    const texelHeight = 1 / imageHeight;

    const texelWidth = 1 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16));

    materials.forEach(material => {
      material.defines ??= {};

      material.defines.ENVMAP_TYPE_CUBE_UV = '';
      material.defines.CUBEUV_TEXEL_WIDTH = `${texelWidth}`;
      material.defines.CUBEUV_TEXEL_HEIGHT = `${texelHeight}`;
      material.defines.CUBEUV_MAX_MIP = `${maxMip}.0`;

      material.needsUpdate = true;
    });
  }

  private setUniformValue<T>(name: string, value: T): void {
    [this.material, this.quadMaterial].forEach(material => {
      material.uniforms[name] ??= { value };
      material.uniforms[name].value = value;
    });
  }

  private getUniformValue<T>(name: string, create: () => T): T {
    this.material.uniforms[name] ??= { value: create() };
    return this.material.uniforms[name].value as T;
  }

  private getSceneColor(renderer: THREE.WebGLRenderer, scene: THREE.Scene): THREE.FramebufferTexture {
    const cache = (scene.userData[SCENE_COLOR_DATA_USER_DATA_KEY] ??= new WeakMap()) as WeakMap<object, SceneColorData>;
    const target = renderer.getRenderTarget();
    const key = target ?? renderer;
    let data = cache.get(key);
    const size = target ? new THREE.Vector2(target.width, target.height)
      : renderer.getDrawingBufferSize(new THREE.Vector2());
    const type = target?.texture.type ?? THREE.UnsignedByteType;
    const createTexture = () => {
      const texture = new THREE.FramebufferTexture(size.x, size.y);
      texture.type = type;
      return texture;
    };

    if (!data) {
      data = {
        texture: createTexture(),
        frame: -1,
      };

      cache.set(key, data);
      if (target) {
        const snapshot = data;
        target.addEventListener('dispose', () => {
          snapshot.texture.dispose();
          cache.delete(key);
        });
      }
    }

    if (data.texture.image.width !== size.x || data.texture.image.height !== size.y || data.texture.type !== type) {
      data.texture.dispose();
      data.texture = createTexture();
      data.frame = -1;
    }

    const frame = renderer.info.render.frame;

    const face = renderer.getActiveCubeFace();
    if (data.frame !== frame || data.target !== target || data.face !== face) {
      renderer.copyFramebufferToTexture(data.texture);
      data.frame = frame;
      data.target = target;
      data.face = face;
    }

    return data.texture;
  }

  private getSceneDepth(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ): THREE.DepthTexture | undefined {
    let data = scene.userData[SCENE_DEPTH_DATA_USER_DATA_KEY] as SceneDepthData | undefined;

    if (!data) {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());

      const depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);

      const target = new THREE.WebGLRenderTarget(size.x, size.y, {
        depthBuffer: true,
        depthTexture,
      });

      data = {
        target,
        materials: new DepthMaterialCache(false),
        camera: camera.clone(),
        frame: -1,
        rendering: false,
      };

      scene.userData[SCENE_DEPTH_DATA_USER_DATA_KEY] = data;
    }

    if (data.rendering) {
      return data.target.depthTexture ?? undefined;
    }

    const frame = renderer.info.render.frame;

    if (data.frame === frame) {
      return data.target.depthTexture ?? undefined;
    }

    data.frame = frame;
    data.rendering = true;

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());

    if (data.target.width !== size.x || data.target.height !== size.y) {
      data.target.setSize(size.x, size.y);
    }

    const previousTarget = renderer.getRenderTarget();
    const hiddenSpriteRenderers = this.hideSpriteRenderers(scene);
    const restoreMaterials = data.materials.apply(scene);

    try {
      renderer.setRenderTarget(data.target);
      renderer.clear();

      renderer.render(scene, this.copyDepthCamera(data, camera));

      data.frame = renderer.info.render.frame;
    } finally {
      renderer.setRenderTarget(previousTarget);
      restoreMaterials();
      this.restoreSpriteRenderers(hiddenSpriteRenderers);
      data.rendering = false;
    }

    return data.target.depthTexture ?? undefined;
  }

  private getWebGPUSceneDepth(
    renderer: WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ): THREE.DepthTexture | undefined {
    const cache = (scene.userData[WEBGPU_SCENE_DEPTH_DATA_USER_DATA_KEY] ??= new WeakMap()) as
      WeakMap<WebGPURenderer, WebGPUSceneDepthData>;
    let data = cache.get(renderer);

    if (!data) {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());

      const target = new THREE.RenderTarget(size.x, size.y, {
        depthBuffer: true,
        depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType),
        samples: 0,
      });

      data = {
        target,
        materials: new DepthMaterialCache(true),
        camera: camera.clone(),
        rendering: false,
      };

      cache.set(renderer, data);
    }

    if (data.rendering) {
      return data.target.depthTexture ?? undefined;
    }

    data.rendering = true;

    const previousTarget = renderer.getRenderTarget();
    const hiddenParticleRenderers = this.hideParticleRenderers(scene);
    const restoreMaterials = data.materials.apply(scene);

    try {
      const size = renderer.getDrawingBufferSize(new THREE.Vector2());
      data.target.setSize(Math.max(1, size.x), Math.max(1, size.y));

      renderer.setRenderTarget(data.target);
      renderer.clear();
      renderer.render(scene, this.copyDepthCamera(data, camera));
    } finally {
      renderer.setRenderTarget(previousTarget);
      restoreMaterials();
      this.restoreParticleRenderers(hiddenParticleRenderers);
      data.rendering = false;
    }

    return data.target.depthTexture ?? undefined;
  }

  private hideSpriteRenderers(scene: THREE.Scene): HiddenSpriteRenderer[] {
    return this.hideParticleRenderers(scene);
  }

  private copyDepthCamera(data: { camera: THREE.Camera }, camera: THREE.Camera): THREE.Camera {
    camera.updateWorldMatrix(true, false);
    if (data.camera.constructor !== camera.constructor) data.camera = camera.clone();
    data.camera.copy(camera, false);
    data.camera.matrixAutoUpdate = data.camera.matrixWorldAutoUpdate = false;
    data.camera.matrix.copy(camera.matrixWorld);
    return data.camera;
  }

  private hideParticleRenderers(scene: THREE.Scene, includeTrails: boolean = true): HiddenSpriteRenderer[] {
    const hidden: HiddenSpriteRenderer[] = [];

    scene.traverse(object => {
      const isSpriteRenderer = object.userData[SPRITE_RENDERER_USER_DATA_KEY];
      const isTrailRenderer = includeTrails && object.userData[TRAIL_RENDERER_USER_DATA_KEY];

      // Transparent field renderers are not opaque scene depth. In particular, a volume proxy
      // must not become a solid depth box or launch nested volume passes during soft-particle depth capture.
      const materials = object instanceof THREE.Mesh
        ? Array.isArray(object.material) ? object.material : [object.material] : [];
      const isTransparentParticleRenderer = includeTrails && object.userData[PARTICLE_RENDERER_OBJECT_KEY]
        && materials.length > 0 && materials.every(material => material.transparent || !material.depthWrite);
      if (!isSpriteRenderer && !isTrailRenderer && !isTransparentParticleRenderer) return;

      hidden.push({
        object,
        visible: object.visible,
      });

      object.visible = false;
    });

    return hidden;
  }

  private restoreSpriteRenderers(hidden: HiddenSpriteRenderer[]): void {
    this.restoreParticleRenderers(hidden);
  }

  private restoreParticleRenderers(hidden: HiddenSpriteRenderer[]): void {
    hidden.forEach(({ object, visible }) => {
      object.visible = visible;
    });
  }

  // Recursively fingerprint material options for shader invalidation.
  private getGPUOptionSignature(value: unknown, depth = 0): string {
    if (value === undefined || value === null) return String(value);
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
      return `${typeof value}:${value}`;
    }
    if (typeof value === 'function') return 'function';
    if (value instanceof THREE.Texture) return `texture:${value.uuid}`;
    if (value instanceof THREE.Color) return `color:${value.getHexString()}`;
    if (value instanceof THREE.Vector2 || value instanceof THREE.Vector3 || value instanceof THREE.Vector4) {
      return `${value.constructor.name}:${value.toArray().join(',')}`;
    }
    if (Array.isArray(value)) {
      return `array:${value.map(entry => this.getGPUOptionSignature(entry, depth + 1)).join(',')}`;
    }
    if (typeof value !== 'object' || depth >= 2) {
      return (value as { constructor?: { name?: string } }).constructor?.name ?? typeof value;
    }

    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .map(key => `${key}=${this.getGPUOptionSignature(record[key], depth + 1)}`)
      .join(';');
  }
}

export default SpriteRenderer;
