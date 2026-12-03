import * as THREE from 'three';
import { decalHitNormal } from './decalWarp.utils';

interface PathSample {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  endpoint: boolean;
  span: number;
}

/** Distance credits follow receiver-local candidates, independently of particle IDs. @internal */
export default class DecalPathSampler {
  private receiver?: THREE.Object3D;
  private position = new THREE.Vector3();
  private normal = new THREE.Vector3();
  private remainder = 0;

  reset(receiver?: THREE.Object3D): void {
    if (receiver && receiver !== this.receiver) return;
    this.receiver = undefined;
    this.remainder = 0;
  }

  *sample(hit: THREE.Intersection, rate: number): Generator<PathSample> {
    const receiver = hit.object;
    receiver.updateWorldMatrix(true, false);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(receiver.matrixWorld);
    const normal = decalHitNormal(hit);
    const previous = this.position.clone().applyMatrix4(receiver.matrixWorld);
    const previousNormal = this.normal.clone().applyMatrix3(normalMatrix).normalize();
    const sameReceiver = this.receiver === receiver;

    // Save every candidate, including those that have not earned a placement yet.
    this.receiver = receiver;
    this.position.copy(hit.point).applyMatrix4(receiver.matrixWorld.clone().invert());
    this.normal.copy(normal).applyMatrix3(normalMatrix.clone().invert()).normalize();
    if (!sameReceiver) {
      this.remainder = 0;
      yield { point: hit.point, normal, endpoint: true, span: 0 };
      return;
    }

    const distance = previous.distanceTo(hit.point);
    if (!Number.isFinite(distance) || distance === 0) return;
    const spacing = 1 / rate;
    const first = spacing - this.remainder;
    const total = this.remainder + distance;
    const count = Math.floor(total / spacing + 1e-9);
    if (!Number.isSafeInteger(count)) throw new RangeError('Decal path requests an unsafe number of placements.');
    this.remainder = Math.max(0, total - count * spacing);

    // Emit lazily so a long jump does not allocate a materialized list of samples.
    for (let i = 0; i < count; i++) {
      const fraction = Math.min(1, (first + i * spacing) / distance);
      const direction = previousNormal.clone().lerp(normal, fraction);
      if (direction.lengthSq() < 1e-12) direction.copy(normal);
      yield {
        point: previous.clone().lerp(hit.point, fraction),
        normal: direction.normalize(),
        endpoint: fraction >= 1 - 1e-9,
        span: distance,
      };
    }
  }
}
