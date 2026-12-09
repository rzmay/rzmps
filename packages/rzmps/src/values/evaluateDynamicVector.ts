import * as THREE from 'three';
import type { Vector3Input } from './valueInput.types';
import acceptVector3 from './acceptVector3';
import type { DynamicValue } from './dynamicValue.types';
import evaluateDynamic from './evaluateDynamic';

// Hoisted so constant evaluation does not allocate a closure per call.
const lerp = (a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 =>
  a.clone().add(b.clone().sub(a).multiplyScalar(t));

export default function evaluateDynamicVector(
  value: DynamicValue<Vector3Input> = new THREE.Vector3(),
  time = 0,
  seed: string | undefined = undefined,
): THREE.Vector3 {
  return evaluateDynamic<THREE.Vector3, Vector3Input>(
    value,
    lerp,
    time,
    seed,
    acceptVector3,
  );
}
