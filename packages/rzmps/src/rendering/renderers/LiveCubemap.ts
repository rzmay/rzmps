import * as THREE from 'three';
// The public three/webgpu export shares the prebuilt bundle; a three/src path would duplicate its modules.
import { CubeRenderTarget, WebGPURenderer } from 'three/webgpu';

export const LIVE_CUBEMAP_CAMERA_KEY = '__rzmps_liveCubemapCamera';
export const PARTICLE_RENDERER_OBJECT_KEY = '__rzmps_particleRendererObject';

export interface LiveCubemapOptions {
  /** Capture size relative to the viewport, rounded to a power of two with a 16px minimum. Defaults to 1 / 16. */
  resolutionScale: number;
  /** Maximum scheduled capture frequency; rendering the six faces is additional work. Defaults to 24. */
  fps: number;
  /** Reflection intensity supplied to consuming materials. Defaults to 1. */
  intensity: number;
  /** Hides the capture owner during environment rendering. Defaults to false. */
  excludeParent: boolean;
  /** Hides particle renderer objects during captures. Defaults to false. */
  excludeParticleRenderers: boolean;
}

type HiddenObject = {
  object: THREE.Object3D;
  visible: boolean;
};

/** Owns dynamic environment capture for both rendering backends; updates require a scene and initialized renderer. */
export default class LiveCubemap extends THREE.Object3D {

  static isLiveCubemapCamera(camera?: THREE.Camera): boolean {
    return Boolean(
      camera?.userData?.[LIVE_CUBEMAP_CAMERA_KEY]
      || camera?.parent?.userData?.[LIVE_CUBEMAP_CAMERA_KEY]
      || camera?.parent instanceof THREE.CubeCamera,
    );
  }

  fps: number = 24;
  resolutionScale: number = 1 / 16;
  intensity: number = 1;
  excludeParent: boolean = false;
  excludeParticleRenderers: boolean = false;

  get map(): THREE.Texture | undefined { return this._filteredTarget?.texture ?? this._renderTarget?.texture }

  private _updateAccumulator: number = 0;

  private _renderTarget?: THREE.WebGLCubeRenderTarget | CubeRenderTarget;
  private _cubeCamera?: THREE.CubeCamera;
  private _pmremGenerator?: THREE.PMREMGenerator;
  private _filteredTarget?: THREE.WebGLRenderTarget;

  constructor(options: Partial<LiveCubemapOptions> = {}) {
    super();

    this.fps = options.fps ?? this.fps;
    this.resolutionScale = options.resolutionScale ?? this.resolutionScale;
    this.intensity = options.intensity ?? this.intensity;
    this.excludeParent = options.excludeParent ?? this.excludeParent;
    this.excludeParticleRenderers = options.excludeParticleRenderers ?? this.excludeParticleRenderers;
  }

  setup(parent: THREE.Object3D) {
    parent.add(this);
  }

  update(scene?: THREE.Scene, renderer?: THREE.WebGLRenderer | WebGPURenderer, deltaTime: number = 0): void {
    if (
      !scene
      || !renderer
    ) return;

    // A probe needs the newest frame, not a backlog of missed six-face captures.
    const interval = 1 / this.fps;
    this._updateAccumulator += deltaTime;
    if (this._updateAccumulator < interval) return;
    this._updateAccumulator %= interval;

    const rendererResolution = new THREE.Vector2();
    renderer.getSize(rendererResolution);
    rendererResolution.multiplyScalar(this.resolutionScale);

    // Three.js's PMREM filtering requires cube faces of at least 16 pixels.
    const resolution = Math.max(16, THREE.MathUtils.ceilPowerOfTwo(
      Math.max(rendererResolution.x, rendererResolution.y),
    ));

    if (!this._renderTarget) {
      if (renderer instanceof WebGPURenderer) {
        // Using WebGPU
        this._renderTarget = new CubeRenderTarget(resolution, {
          type: THREE.HalfFloatType,
          format: THREE.RGBAFormat,
          generateMipmaps: true,
          minFilter: THREE.LinearMipmapLinearFilter,
        });
      } else {
        // Using WebGL
        this._renderTarget = new THREE.WebGLCubeRenderTarget(resolution, {
          type: THREE.HalfFloatType,
          format: THREE.RGBAFormat,
          generateMipmaps: true,
          minFilter: THREE.LinearMipmapLinearFilter,
        });
      }
    } else {
      this._renderTarget.setSize(resolution, resolution);
    }

    if (!this._cubeCamera) {
      this._cubeCamera = new THREE.CubeCamera(0.1, 1000, this._renderTarget);

      // Track so particle system knows not to treat this as the active camera
      this._cubeCamera.userData[LIVE_CUBEMAP_CAMERA_KEY] = true;
      this._cubeCamera.children.forEach((child) => {
        child.userData[LIVE_CUBEMAP_CAMERA_KEY] = true;
      });

      // Should be positioned at the same place as the system
      this.add(this._cubeCamera);
    }

    const previousClearColor = new THREE.Color();
    const previousClearAlpha = renderer.getClearAlpha();

    const backgroundColor = scene.background instanceof THREE.Color
      ? scene.background
      : undefined;
    const previousBackground = scene.background;

    if (backgroundColor) {
      renderer.getClearColor(previousClearColor);
      renderer.setClearColor(backgroundColor, 1);
      scene.background = null;
    }

    const excludedParent = this.excludeParent ? this.parent : undefined;

    // Skip the owner entirely: colorWrite alone still runs shaders and samples its live environment.
    const hiddenParent = excludedParent ? [{ object: excludedParent, visible: excludedParent.visible }] : [];
    if (excludedParent) excludedParent.visible = false;

    const hiddenParticleRenderers = this.excludeParticleRenderers
      ? this.hideParticleRenderers(scene)
      : [];
    const previousTarget = renderer.getRenderTarget();
    const previousFace = renderer.getActiveCubeFace();
    const previousLevel = renderer.getActiveMipmapLevel();
    const xrEnabled = renderer.xr.enabled;
    const generateMipmaps = this._renderTarget.texture.generateMipmaps;

    // Captures hide the owner, so updating shared shadow maps here would erase its main-view shadow.
    const shadows: { shadow: THREE.LightShadow; autoUpdate: boolean; needsUpdate: boolean }[] = [];
    scene.traverse(object => {
      const shadow = (object as THREE.Light & { shadow?: THREE.LightShadow }).shadow;
      if (!object.castShadow || !shadow) return;
      shadows.push({ shadow, autoUpdate: shadow.autoUpdate, needsUpdate: shadow.needsUpdate });
      shadow.autoUpdate = false;
      shadow.needsUpdate = false;
    });
    const webglShadows = renderer instanceof THREE.WebGLRenderer ? renderer.shadowMap : undefined;
    const shadowMapState = webglShadows && {
      autoUpdate: webglShadows.autoUpdate,
      needsUpdate: webglShadows.needsUpdate,
    };
    if (webglShadows) {
      webglShadows.autoUpdate = false;
      webglShadows.needsUpdate = false;
    }

    try {
      this._cubeCamera.update(renderer, scene);

      // Finish WebGL filtering before publishing the map. Lazy PMREM conversion inside a consumer's
      // draw nests renderer.render() during uniform setup and can corrupt its texture-unit allocation.
      if (renderer instanceof THREE.WebGLRenderer) {
        this._pmremGenerator ??= new THREE.PMREMGenerator(renderer);
        this._filteredTarget = this._pmremGenerator.fromCubemap(
          this._renderTarget.texture as THREE.CubeTexture, this._filteredTarget,
        );
        this._filteredTarget.texture.pmremVersion = this._renderTarget.texture.pmremVersion;
      }
    } finally {
      for (const { shadow, autoUpdate, needsUpdate } of shadows) {
        shadow.autoUpdate = autoUpdate;
        shadow.needsUpdate = needsUpdate;
      }
      if (webglShadows && shadowMapState) Object.assign(webglShadows, shadowMapState);
      this._renderTarget.texture.generateMipmaps = generateMipmaps;
      renderer.xr.enabled = xrEnabled;
      if (renderer instanceof THREE.WebGLRenderer)
        renderer.setRenderTarget(previousTarget as THREE.WebGLRenderTarget | null, previousFace, previousLevel);
      else renderer.setRenderTarget(previousTarget, previousFace, previousLevel);
      this.restoreHiddenObjects(hiddenParent);
      this.restoreHiddenObjects(hiddenParticleRenderers);

      if (backgroundColor) {
        scene.background = previousBackground;
        renderer.setClearColor(previousClearColor, previousClearAlpha);
      }
    }
  }

  dispose(): void {
    this._filteredTarget?.dispose();
    this._pmremGenerator?.dispose();
    this._filteredTarget = undefined;
    this._pmremGenerator = undefined;
    this._renderTarget?.dispose();
    this._cubeCamera?.removeFromParent();
    this._renderTarget = undefined;
    this._cubeCamera = undefined;
  }

  private hideParticleRenderers(scene: THREE.Scene): HiddenObject[] {
    const hidden: HiddenObject[] = [];

    scene.traverse((object) => {
      if (!object.userData[PARTICLE_RENDERER_OBJECT_KEY]) return;

      hidden.push({
        object,
        visible: object.visible,
      });
      object.visible = false;
    });

    return hidden;
  }

  private restoreHiddenObjects(hidden: HiddenObject[]): void {
    hidden.forEach(({ object, visible }) => {
      object.visible = visible;
    });
  }

}
