import * as THREE from 'three';
import { Storage3DTexture, type ComputeNode, type Node } from 'three/webgpu';
import { Fn, float, instanceIndex, int, ivec3, mix,
  storageTexture, texture3D, textureStore, vec3, vec4 } from 'three/tsl';
import { simplex3GPU } from '../noise/simplexGPU.utils';
import type { ParticleSpatialGridRenderer } from '../../spatial/structures/ParticleSpatialGrid';

export interface GPUNoiseCacheOptions {
  /** Texels along each tile axis. Defaults to 64; RGBA16F storage uses 8 bytes per texel. */
  resolution?: number;
  /** Tile width in base-noise coordinates, before octave/frequency transforms. Defaults to 16. */
  period?: number;
}

/** Reusable, optional approximation of base simplex noise. Prepare once, then share between GPU samplers.
 * Time, octaves and state-dependent transforms remain sampling operations, not baked appearance.
 * The tile repeats spatially and differs from the unbounded procedural field; CPU noise is unaffected.
 */
export default class GPUNoiseCache {
  readonly texture: Storage3DTexture;
  readonly resolution: number;
  readonly period: number;
  private readonly sampler;
  private readonly node: ComputeNode;
  private initialized = false;

  constructor(options: GPUNoiseCacheOptions = {}) {
    this.resolution = options.resolution ?? 64;
    this.period = options.period ?? 16;
    if (!Number.isSafeInteger(this.resolution) || this.resolution < 2
      || !Number.isFinite(this.period) || this.period <= 0) {
      throw new RangeError('GPU noise cache requires an integer resolution >= 2 and a positive finite period.');
    }

    this.texture = new Storage3DTexture(this.resolution, this.resolution, this.resolution);
    this.texture.type = THREE.HalfFloatType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = this.texture.wrapT = this.texture.wrapR = THREE.RepeatWrapping;
    this.sampler = texture3D(this.texture);
    const target = storageTexture(this.texture);

    this.node = Fn(() => {
      const c = ivec3(int(instanceIndex.mod(this.resolution)),
        int(instanceIndex.div(this.resolution).mod(this.resolution)),
        int(instanceIndex.div(this.resolution * this.resolution)));
      const uv = vec3(c).add(0.5).div(this.resolution);
      const p = uv.mul(this.period);
      const fade = uv.mul(uv).mul(uv).mul(uv.mul(uv.mul(6).sub(15)).add(10));
      const sample = (x: number, y: number, z: number) => simplex3GPU(p.sub(vec3(x, y, z).mul(this.period)));

      // Crossfade translated copies to make the tile seamless without changing the procedural helper.
      const near = mix(mix(sample(0, 0, 0), sample(1, 0, 0), fade.x),
        mix(sample(0, 1, 0), sample(1, 1, 0), fade.x), fade.y);
      const far = mix(mix(sample(0, 0, 1), sample(1, 0, 1), fade.x),
        mix(sample(0, 1, 1), sample(1, 1, 1), fade.x), fade.y);
      // Preserve approximate variance: blending independent tiles otherwise suppresses mask contrast.
      const variance = fade.mul(fade).add(vec3(1).sub(fade).pow(2));
      const value = mix(near, far, fade.z).div(variance.x.mul(variance.y).mul(variance.z).sqrt());
      textureStore(target, c, vec4(value, 0, 0, 1)).toWriteOnly();
    })().compute(this.resolution ** 3).setName('rzmps.noise.baseCache');
  }

  /** Signed base noise; the shared helper applies octave weights and normalization. */
  sample(position: Node<'vec3'>): Node<'float'> {
    return this.sampler.sample(position.div(this.period)).level(float(0)).r;
  }

  /** Submit initialization once. Call before any graph sampling this cache. */
  update(renderer: ParticleSpatialGridRenderer): void {
    if (this.initialized) return;
    renderer.compute(this.node);
    this.initialized = true;
  }

  async prepare(renderer: ParticleSpatialGridRenderer): Promise<void> {
    const compiler = renderer as ParticleSpatialGridRenderer & {
      compileComputeAsync?: (nodes: ComputeNode[]) => Promise<void>;
    };
    await compiler.compileComputeAsync?.([this.node]);
    this.update(renderer);
  }

  dispose(): void {
    this.node.dispose();
    this.texture.dispose();
  }
}
