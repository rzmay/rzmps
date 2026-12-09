import type { DynamicValue } from './dynamicValue.types';
import evaluateDynamic from './evaluateDynamic';

// Hoisted so constant evaluation does not allocate a closure per call.
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export default function evaluateDynamicNumber(
  value: DynamicValue<number> = 0,
  time = 0,
  seed: string | undefined = undefined,
): number {
  return evaluateDynamic<number>(
    value,
    lerp,
    time,
    seed,
  );
}
