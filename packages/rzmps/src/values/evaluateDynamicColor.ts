import * as THREE from 'three';
import type { ColorRepresentation } from 'three';
import acceptColor from './acceptColor';
import type { DynamicValue } from './dynamicValue.types';
import evaluateDynamic from './evaluateDynamic';

// Hoisted so evaluation does not allocate a closure per call.
const lerp = (a: THREE.Color, b: THREE.Color, t: number): THREE.Color =>
  a.clone().add(b.clone().sub(a).multiplyScalar(t));

export default function evaluateDynamicColor(
  value: DynamicValue<ColorRepresentation> = new THREE.Color(),
  time = 0,
  seed: string | undefined = undefined,
): THREE.Color {
  return evaluateDynamic<THREE.Color, ColorRepresentation>(
    value,
    lerp,
    time,
    seed,
    acceptColor,
  ).clone();
}
