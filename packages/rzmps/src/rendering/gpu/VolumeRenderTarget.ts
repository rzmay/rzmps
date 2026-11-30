import * as THREE from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer, type Node } from 'three/webgpu';
import {
  Fn,
  If,
  cameraFar,
  cameraNear,
  cameraProjectionMatrix,
  exp,
  float,
  floor,
  max,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  screenUV,
  texture,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';

export interface VolumeResolutionOptions {
  /** Scene-render GPU budget in milliseconds, excluding simulation compute. Defaults to 16.7. */
  targetFrameTime?: number;
  /** Lowest adaptive scale relative to the fixed downsample setting. Defaults to 0.5. */
  minimumScale?: number;
}

type TimingBackend = { trackTimestamp?: boolean };
const timingOwners = new WeakMap<TimingBackend, { previous: boolean; owners: Set<VolumeRenderTarget> }>();

/** Pooled screen-space volume reconstruction. Simulation fields and along-ray quality stay unchanged. @internal */
export default class VolumeRenderTarget {
  private readonly emptyDepth = new THREE.DepthTexture(1, 1);
  readonly sceneDepth = texture(this.emptyDepth);
  readonly material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  private readonly color = texture(new THREE.Texture());
  private readonly metadata = texture(new THREE.Texture());
  private readonly respectDepth = uniform(1);
  private readonly size = uniform(new THREE.Vector2(1, 1));
  private readonly targets = new Map<number, THREE.RenderTarget>();
  private readonly scene = new THREE.Scene();
  private proxy?: THREE.Mesh;
  private scale = 1;
  private downsample = 1;
  private dynamic = true;
  private average = 0;
  private observations = 0;
  private frames = 0;
  private timingPending = false;
  private timingBackend?: TimingBackend;
  private disposed = false;

  constructor() {
    this.material.fragmentNode = this.createCompositeNode();
  }

  /** Four-tap reference remains available for focused reconstruction regressions. */
  private createCompositeNode(fast = true): Node<'vec4'> {
    return Fn(() => {
      const uv = screenUV;
      const sum = vec4(0).toVar(), weights = float(0).toVar();
      const fallback = vec4(0).toVar(), closestDepth = float(1e30).toVar();
      const reconstruct = () => {
        const raw = this.sceneDepth.sample(uv).level(float(0)).r;
        const orthographic = cameraProjectionMatrix.mul(vec4(0, 0, 0, 1)).w.equal(1);
        const sceneZ = orthographic.select(
          orthographicDepthToViewZ(raw, cameraNear, cameraFar),
          perspectiveDepthToViewZ(raw, cameraNear, cameraFar),
        ).toVar();
        const tolerance = max(sceneZ.abs().mul(0.002), 0.01).toVar();
        const p = uv.mul(this.size).sub(0.5), base = floor(p), fraction = p.sub(base);
        const taps = [0, 1].flatMap(y => [0, 1].map(x => ({
          uv: base.add(vec2(x, y)).add(0.5).div(this.size),
          spatial: (x ? fraction.x : float(1).sub(fraction.x)).mul(y ? fraction.y : float(1).sub(fraction.y)),
        })));
        const metadata = taps.map(tap => this.metadata.sample(tap.uv).level(float(0)).toVar());
        const compatible = metadata.map(info => info.y.greaterThanEqual(sceneZ.sub(tolerance)));
        const weighted = () => {
          for (let index = 0; index < taps.length; index++) {
            const { uv, spatial } = taps[index], info = metadata[index];
            const sample = this.color.sample(uv).level(float(0));
            const difference = info.x.sub(sceneZ).abs();
            const bilateral = exp(difference.div(tolerance).negate()).mul(compatible[index].select(1, 0));
            const weight = spatial.mul(this.respectDepth.greaterThan(0).select(bilateral, float(1)));
            sum.addAssign(sample.mul(weight));
            weights.addAssign(weight);
            If(compatible[index].and(sample.a.greaterThan(0))
              .and(spatial.greaterThan(0)).and(difference.lessThan(closestDepth)), () => {
              closestDepth.assign(difference);
              fallback.assign(sample);
            });
          }
        };
        if (fast) {
          // Matching opaque depths have a common bilateral weight, which cancels during normalization.
          // Preserve the four-tap fallback if normalization would instead choose a representative ray.
          const common = exp(metadata[0].x.sub(sceneZ).abs().div(tolerance).negate());
          let flat = common.greaterThan(1e-6);
          for (let index = 0; index < metadata.length; index++) {
            flat = flat.and(compatible[index]).and(metadata[index].x.equal(metadata[0].x));
          }
          If(flat, () => { sum.assign(this.color.sample(uv).level(float(0))); weights.assign(1); })
            .Else(weighted);
        } else weighted();
      };
      if (fast) {
        // With depth disabled, premultiplied hardware interpolation needs no metadata reads at all.
        If(this.respectDepth.lessThan(0.5), () => {
          sum.assign(this.color.sample(uv).level(float(0))); weights.assign(1);
        }).Else(reconstruct);
      } else reconstruct();
      const result = weights.greaterThan(1e-6).select(sum.div(weights.max(1e-6)), fallback);
      return vec4(result.rgb.div(result.a.max(1e-6)), result.a);
    })();
  }

  get resolutionScale(): number {
    return (this.dynamic ? this.scale : 1) / this.downsample;
  }

  /** Fixed screen-resolution divisor, with optional timing-based adaptation on top. */
  configure(downsample: number, dynamic: boolean): void {
    if (!Number.isFinite(downsample) || downsample < 1) {
      throw new RangeError('Volume downsample must be finite and at least one.');
    }
    this.downsample = downsample;
    this.dynamic = dynamic;
    if (!dynamic) {
      this.releaseTiming();
      if (downsample === 1) {
        this.targets.forEach(target => target.dispose());
        this.targets.clear();
      }
    }
  }

  /** GPU time only: pipeline compilation/CPU stalls must not lower image resolution. */
  observe(milliseconds: number, options: VolumeResolutionOptions): void {
    const budget = options.targetFrameTime ?? 16.7,
      minimum = options.minimumScale ?? 0.5;
    if (!(budget > 0) || !Number.isFinite(budget) || !(minimum > 0 && minimum <= 1)) {
      throw new RangeError('Volume dynamic resolution requires a positive budget and minimumScale in (0, 1].');
    }
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return;
    this.average = this.average ? this.average * 0.9 + milliseconds * 0.1 : milliseconds;
    if (++this.observations < 24) return;
    this.observations = 0;
    if (this.average > budget * 1.15) this.scale = Math.max(minimum, Math.round((this.scale - 0.1) * 10) / 10);
    else if (this.average < budget * 0.7) this.scale = Math.min(1, Math.round((this.scale + 0.1) * 10) / 10);
  }

  render(
    renderer: WebGPURenderer,
    camera: THREE.Camera,
    source: THREE.Mesh,
    rayMaterial: MeshBasicNodeMaterial,
    options: VolumeResolutionOptions,
    opaqueDepth: THREE.DepthTexture,
  ): void {
    const backend = renderer.backend as {
      trackTimestamp?: boolean;
      device?: { features: { has(feature: string): boolean } };
    };
    if (this.dynamic && backend.device?.features.has('timestamp-query') && this.timingBackend !== backend) {
      this.releaseTiming();
      const state = timingOwners.get(backend) ?? { previous: !!backend.trackTimestamp, owners: new Set() };
      state.owners.add(this);
      timingOwners.set(backend, state);
      this.timingBackend = backend;
      backend.trackTimestamp = true;
    }
    const timestamps = this.dynamic && backend.trackTimestamp;
    if (++this.frames % 8 === 0 && !this.timingPending && timestamps) {
      this.timingPending = true;
      // Adapt to render cost only: lowering image resolution cannot recover simulation time.
      // Resolve after the application has submitted the rest of this frame, never inside the render pass.
      void Promise.resolve()
        .then(() =>
          renderer.resolveTimestampsAsync('render'),
        )
        .then(() => {
          if (!this.disposed)
            this.observe(renderer.info.render.timestamp, options);
        })
        .catch(() => {
          /* Unavailable timestamps keep the current quality. */
        })
        .finally(() => {
          this.timingPending = false;
        });
    }
    const scale = this.resolutionScale;
    if (scale >= 1) return;
    this.sceneDepth.value = opaqueDepth;
    this.respectDepth.value = rayMaterial.depthTest ? 1 : 0;
    const previousTarget = renderer.getRenderTarget();
    const full = previousTarget
      ? new THREE.Vector2(previousTarget.width, previousTarget.height)
      : renderer.getDrawingBufferSize(new THREE.Vector2());
    let target = this.targets.get(scale);
    if (!target) {
      target = new THREE.RenderTarget(1, 1, { count: 2, type: THREE.HalfFloatType, depthBuffer: false });
      target.textures[0].name = 'output';
      target.textures[1].name = 'volumeMetadata';
      // Only opaque depth and representative volume depth are consumed; alpha already marks empty rays.
      target.textures[1].format = THREE.RGFormat;
      // Filter radiance in premultiplied space; depth metadata must stay point sampled.
      target.textures[0].minFilter = target.textures[0].magFilter = THREE.LinearFilter;
      target.textures[1].minFilter = target.textures[1].magFilter = THREE.NearestFilter;
      this.targets.set(scale, target);
    }
    // Retain the active scale and one recent scale, rather than every adaptive/user setting ever visited.
    this.targets.delete(scale);
    this.targets.set(scale, target);
    while (this.targets.size > 2) {
      const oldest = this.targets.keys().next().value!;
      this.targets.get(oldest)!.dispose();
      this.targets.delete(oldest);
    }
    target.setSize(Math.max(1, Math.ceil(full.x * scale)), Math.max(1, Math.ceil(full.y * scale)));
    this.color.value = target.textures[0];
    this.metadata.value = target.textures[1];
    this.size.value.set(target.width, target.height);
    if (!this.proxy) {
      this.proxy = new THREE.Mesh(source.geometry, rayMaterial);
      this.proxy.matrixAutoUpdate = false;
      this.proxy.frustumCulled = false;
      this.scene.add(this.proxy);
    }
    this.proxy.material = rayMaterial;
    this.proxy.matrix.copy(source.matrixWorld);
    const clearColor = renderer.getClearColor(new THREE.Color()),
      clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear,
      mrt = renderer.getMRT();
    const previousBlend = rayMaterial.blending,
      depthTest = rayMaterial.depthTest;
    try {
      // The outer opaque-stage snapshot is already ordered before this nested volume draw.
      // MRT writes premultiplied radiance and explicit metadata; composition performs blending exactly once.
      rayMaterial.blending = THREE.NoBlending;
      rayMaterial.depthTest = false;
      renderer.setMRT(null);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0, 0);
      renderer.autoClear = true;
      renderer.render(this.scene, camera);
    } finally {
      rayMaterial.blending = previousBlend;
      rayMaterial.depthTest = depthTest;
      renderer.setRenderTarget(previousTarget);
      renderer.setMRT(mrt);
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.autoClear = autoClear;
    }
  }

  /** Restore timestamp tracking when the last adaptive volume releases its renderer. */
  releaseTiming(): void {
    const backend = this.timingBackend;
    if (!backend) return;
    const state = timingOwners.get(backend);
    state?.owners.delete(this);
    if (state && state.owners.size === 0) {
      backend.trackTimestamp = state.previous;
      timingOwners.delete(backend);
    }
    this.timingBackend = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.releaseTiming();
    this.targets.forEach(target => target.dispose());
    this.targets.clear();
    this.emptyDepth.dispose();
    this.material.dispose();
    this.scene.clear();
  }
}
