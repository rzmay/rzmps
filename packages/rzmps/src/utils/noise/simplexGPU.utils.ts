import type { Node } from 'three/webgpu';
import { Fn, float, max, vec4 } from 'three/tsl';
import simplexLatticeGPU from './simplexLatticeGPU';
import { latticeHashGPU } from './hash.utils';

type LatticeHash = (point: Node<'ivec4'>) => Node<'uint'>;

/** Shared simplex geometry/gradients; hash injection is internal and used by the algorithm benchmark. */
export function createSimplexGPU(hash: LatticeHash, suffix: string) {
  const corner3 = Fn(([cell, point]: [Node<'ivec4'>, Node<'vec3'>]) => {
    const h = hash(cell).mod(12).toVar();
    const u = h.lessThan(8).select(point.x, point.y), v = h.lessThan(4).select(point.y, point.z);
    const gradient = h.bitAnd(1).equal(0).select(u, u.negate())
      .add(h.bitAnd(2).equal(0).select(v, v.negate()));
    const m = max(float(0.5).sub(point.dot(point)), 0).toVar();
    const square = m.mul(m).toVar();
    return square.mul(square).mul(gradient);
  }).setLayout({ name: `rzmps_simplexCorner3_${suffix}`, type: 'float',
    inputs: [{ name: 'cell', type: 'ivec4' }, { name: 'point', type: 'vec3' }] });

  const corner4 = Fn(([cell, point]: [Node<'ivec4'>, Node<'vec4'>]) => {
    const h = hash(cell).bitAnd(31).toVar();
    const u = h.lessThan(24).select(point.x, point.y), v = h.lessThan(16).select(point.y, point.z);
    const t = h.lessThan(8).select(point.z, point.w);
    const gradient = h.bitAnd(1).equal(0).select(u, u.negate())
      .add(h.bitAnd(2).equal(0).select(v, v.negate())).add(h.bitAnd(4).equal(0).select(t, t.negate()));
    const m = max(float(0.5).sub(point.dot(point)), 0).toVar();
    const square = m.mul(m).toVar();
    return square.mul(square).mul(gradient);
  }).setLayout({ name: `rzmps_simplexCorner4_${suffix}`, type: 'float',
    inputs: [{ name: 'cell', type: 'ivec4' }, { name: 'point', type: 'vec4' }] });

  const noise3 = Fn(([position]: [Node<'vec3'>]) => {
    let sum: Node<'float'> | undefined;
    simplexLatticeGPU(vec4(position, 0), 3, (cell, point) => {
      const value = corner3(cell, point.xyz);
      sum = sum ? sum.add(value) : value;
    });
    return sum!.mul(74);
  }).setLayout({ name: `rzmps_simplex3_${suffix}`, type: 'float', inputs: [{ name: 'position', type: 'vec3' }] });

  const noise4 = Fn(([position]: [Node<'vec4'>]) => {
    let sum: Node<'float'> | undefined;
    simplexLatticeGPU(position, 4, (cell, point) => {
      const value = corner4(cell, point);
      sum = sum ? sum.add(value) : value;
    });
    return sum!.mul(72);
  }).setLayout({ name: `rzmps_simplex4_${suffix}`, type: 'float', inputs: [{ name: 'position', type: 'vec4' }] });

  return { noise3, noise4 };
}

const simplex = /* @__PURE__ */ createSimplexGPU(latticeHashGPU, 'pcg');
export const simplex3GPU = simplex.noise3;
export const simplex4GPU = simplex.noise4;
