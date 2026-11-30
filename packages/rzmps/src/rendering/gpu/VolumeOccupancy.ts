import * as THREE from 'three';
import { Storage3DTexture, type ComputeNode, type Node } from 'three/webgpu';
import {
  Fn, If, Loop, float, int, ivec3, localId, max, storageTexture, texture3D, textureStore,
  uint, uniform, vec3, vec4, workgroupArray, workgroupBarrier, workgroupId,
} from 'three/tsl';
import type { ParticleSpatialGridRenderer } from '../../spatial/structures/ParticleSpatialGrid';

type SharedValues = { element(index: Node | number): Node<'float'> };

/** Conservative 8³ render tiles, built cooperatively without changing ray traversal. @internal */
export default class VolumeOccupancy {
  texture: Storage3DTexture;
  readonly resolution: THREE.Vector3;
  private readonly node: ComputeNode;
  private version = -1;
  private readonly sourceNode: ReturnType<typeof texture3D>;
  private readonly outputNode: ReturnType<typeof storageTexture>;
  private readonly sampleNode: ReturnType<typeof texture3D>;
  private readonly dimensionsNode;
  private readonly sourceDimensionsNode;

  constructor(source: THREE.Texture, readonly sourceResolution: THREE.Vector3) {
    this.resolution = sourceResolution.clone().divideScalar(8).ceil();
    this.texture = this.createTexture();
    this.sourceNode = texture3D(source);
    this.outputNode = storageTexture(this.texture);
    this.sampleNode = texture3D(this.texture);
    this.dimensionsNode = uniform(this.resolution);
    this.sourceDimensionsNode = uniform(sourceResolution);
    const shared = workgroupArray('float', 64) as unknown as SharedValues;
    this.node = Fn(() => {
      const c = ivec3(workgroupId);
      const occupied = float(0).toVar();

      // Each lane examines part of the tile plus the existing two-texel reconstruction halo.
      Loop(27, ({ i }) => {
        const lane = localId.x.add(uint(i).mul(64));
        const offset = ivec3(int(lane.mod(12)), int(lane.div(12).mod(12)), int(lane.div(144))).sub(2);
        const sample = c.mul(8).add(offset);
        If(occupied.equal(0).and(vec3(sample).greaterThanEqual(0).all())
          .and(vec3(sample).lessThan(this.sourceDimensionsNode).all()), () => {
          const density = this.sourceNode.sample(vec3(sample).add(0.5).div(this.sourceDimensionsNode))
            .level(float(0)).r;
          If(density.greaterThan(0), () => occupied.assign(1));
        });
      });

      // Every lane reaches every barrier, including tiles outside the physical support.
      shared.element(localId.x).assign(occupied);
      workgroupBarrier();
      for (let stride = 32; stride >= 1; stride /= 2) {
        If(localId.x.lessThan(stride), () => {
          shared.element(localId.x).assign(max(shared.element(localId.x), shared.element(localId.x.add(stride))));
        });
        workgroupBarrier();
      }
      If(localId.x.equal(0), () => {
        textureStore(this.outputNode, c, vec4(shared.element(uint(0)), 0, 0, 1)).toWriteOnly();
      });
    })().computeKernel([64]).setName('rzmps.volume.rendererOccupancy');
    this.node.dispatchSize = this.resolution.toArray();
  }

  private createTexture(): Storage3DTexture {
    const texture = new Storage3DTexture(this.resolution.x, this.resolution.y, this.resolution.z);
    texture.type = THREE.UnsignedByteType;
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    return texture;
  }

  updateSource(renderer: ParticleSpatialGridRenderer, source: THREE.Texture, dimensions: THREE.Vector3): void {
    if (this.sourceNode.value !== source) this.version = -1;
    this.sourceNode.value = source;
    if (this.sourceResolution.equals(dimensions)) return;
    this.sourceResolution.copy(dimensions);
    this.resolution.copy(dimensions).divideScalar(8).ceil();
    const previous = this.texture;
    this.texture = this.createTexture();
    this.outputNode.value = this.sampleNode.value = this.texture;
    this.node.dispatchSize = this.resolution.toArray();
    this.version = -1;
    const device = (renderer.backend as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device;
    void device.queue.onSubmittedWorkDone().then(() => previous.dispose(), () => previous.dispose());
  }

  getResolutionNode(): Node<'vec3'> { return this.dimensionsNode; }
  sample(uv: Node<'vec3'>): Node<'vec4'> { return this.sampleNode.sample(uv).level(float(0)); }

  /** Compile without changing occupancy or dispatching work. */
  async prepare(renderer: ParticleSpatialGridRenderer): Promise<void> {
    const compiler = renderer as ParticleSpatialGridRenderer & {
      compileComputeAsync?: (nodes: ComputeNode[]) => Promise<void>;
    };
    await compiler.compileComputeAsync?.([this.node]);
  }

  update(renderer: ParticleSpatialGridRenderer, version: number): void {
    if (version === this.version) return;
    renderer.compute(this.node);
    this.version = version;
  }

  dispose(): void { this.node.dispose(); this.texture.dispose(); }
}
