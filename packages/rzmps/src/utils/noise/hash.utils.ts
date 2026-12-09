import type { Node } from 'three/webgpu';
import { Fn, uint } from 'three/tsl';

/** PCG RXS-M-XS avalanche; integer overflow is part of the function on both backends. */
export function pcgHash(value: number): number {
  const state = (Math.imul(value, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

export function latticeHash(x: number, y: number, z: number, w = 0): number {
  return pcgHash(Math.imul(x, 73856093) ^ Math.imul(y, 19349663)
    ^ Math.imul(z, 83492791) ^ Math.imul(w, -1640531535));
}

export const latticeHashGPU = /* @__PURE__ */ Fn(([point]: [Node<'ivec4'>]) => {
  const key = uint(point.x).mul(73856093).bitXor(uint(point.y).mul(19349663))
    .bitXor(uint(point.z).mul(83492791)).bitXor(uint(point.w).mul(2654435761));
  const state = key.mul(747796405).add(2891336453).toVar();
  const word = state.shiftRight(state.shiftRight(28).add(4)).bitXor(state).mul(277803737).toVar();
  return word.shiftRight(22).bitXor(word);
}).setLayout({ name: 'rzmps_latticeHash', type: 'uint', inputs: [{ name: 'point', type: 'ivec4' }] });
