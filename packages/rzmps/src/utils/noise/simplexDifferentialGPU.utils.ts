import type { Node } from 'three/webgpu';
import { Fn, float, max, mix, step, struct, uvec3, vec3, vec4 } from 'three/tsl';
import simplexLatticeGPU from './simplexLatticeGPU';
import { latticeHashGPU } from './hash.utils';
import { SimplexOutput } from './simplex.types';

// Three's struct nodes expose these extensions at runtime but omit them from their TypeScript declaration.
interface GradientPairNode {
  toVar(): GradientPairNode;
  get(name: string): Node<'vec3'>;
}

/** Sparse, fixed-length edge gradients; no normalization, lookup table or trigonometry. */
export function simplexGradientGPU(dimension: 3 | 4, bits: Node<'uint'>): Node<'vec4'> {
  const h = (dimension === 3 ? bits.mod(12) : bits.bitAnd(31)).toVar();
  // Materialize shared signs before using them in different conditional scopes.
  const a = h.bitAnd(1).equal(0).select(float(1), float(-1)).toVar();
  const b = h.bitAnd(2).equal(0).select(float(1), float(-1)).toVar();
  if (dimension === 3) return vec4(h.lessThan(8).select(a, float(0)),
    h.greaterThanEqual(8).select(a, h.lessThan(4).select(b, float(0))),
    h.greaterThanEqual(4).select(b, float(0)), 0);
  const c = h.bitAnd(4).equal(0).select(float(1), float(-1)).toVar();
  return vec4(h.lessThan(24).select(a, float(0)),
    h.greaterThanEqual(24).select(a, float(0)).add(h.lessThan(16).select(b, float(0))),
    h.greaterThanEqual(16).select(b, float(0)).add(h.lessThan(8).select(c, float(0))),
    h.greaterThanEqual(8).select(c, float(0)));
}

/** One PCG word supplies disjoint gradient bit windows; geometry and attenuation are shared. */
function vectorDot(dimension: 3 | 4, bits: Node<'uint'>, point: Node<'vec4'>): Node<'vec3'> {
  const codes = uvec3(bits, bits.shiftRight(8), bits.shiftRight(16));
  const h = (dimension === 3 ? codes.mod(12) : codes.mod(32)).toVar();
  // Numeric masks keep channel selection component-wise; TSL conditional select reduces vector conditions.
  const indices = vec3(h).toVar();
  const sign = (bit: number) => vec3(uvec3(h.x.shiftRight(bit).bitAnd(1),
    h.y.shiftRight(bit).bitAnd(1), h.z.shiftRight(bit).bitAnd(1))).mul(-2).add(1);
  const u = mix(vec3(point.x), vec3(point.y), step(vec3(dimension === 3 ? 8 : 24), indices));
  const v = mix(vec3(point.y), vec3(point.z), step(vec3(dimension === 3 ? 4 : 16), indices));
  let value = u.mul(sign(0)).add(v.mul(sign(1)));
  if (dimension === 4) {
    const w = mix(vec3(point.z), vec3(point.w), step(vec3(8), indices));
    value = value.add(w.mul(sign(2)));
  }
  return value;
}

function createKernel(dimension: 3 | 4, mode: SimplexOutput) {
  const Pair = struct({ first: 'vec3', second: 'vec3' }, `SimplexPair${dimension}`);
  const corner = Fn(([cell, point]: [Node<'ivec4'>, Node<'vec4'>]) => {
    const bits = latticeHashGPU(cell).toVar();
    const m = max(float(0.5).sub(point.dot(point)), 0).toVar();
    const m2 = m.mul(m).toVar(), m4 = m2.mul(m2).toVar();
    if (mode === SimplexOutput.Vector) return vec4(vectorDot(dimension, bits, point).mul(m4), 0);

    const a = simplexGradientGPU(dimension, bits).toVar(), qa = a.dot(point).toVar();
    const factor = m2.mul(m).mul(-8).toVar();
    const da = a.xyz.mul(m4).add(point.xyz.mul(factor.mul(qa)));
    if (mode === SimplexOutput.Derivative) return vec4(da, m4.mul(qa));

    const b = simplexGradientGPU(dimension, bits.shiftRight(8)).toVar(), qb = b.dot(point).toVar();
    const db = b.xyz.mul(m4).add(point.xyz.mul(factor.mul(qb)));
    if (mode === SimplexOutput.Bitangent) return Pair(da, db);

    const c = simplexGradientGPU(dimension, bits.shiftRight(16)).toVar(), qc = c.dot(point).toVar();
    const constantCurl = vec3(c.y.sub(b.z), a.z.sub(c.x), b.x.sub(a.y));
    return vec4(constantCurl.mul(m4).add(point.xyz.cross(vec3(qa, qb, qc)).mul(factor)), 0);
  }).setLayout({ name: `rzmps_simplexCorner_${dimension}_${mode}`,
    type: mode === SimplexOutput.Bitangent ? `SimplexPair${dimension}` : 'vec4',
    inputs: [{ name: 'cell', type: 'ivec4' }, { name: 'point', type: 'vec4' }] });

  return Fn(([position]: [Node<'vec4'>]) => {
    const gain = dimension === 3 ? 74 : 72;
    const sum = vec4(0).toVar();
    if (mode === SimplexOutput.Bitangent) {
      const first = vec3(0).toVar(), second = vec3(0).toVar();
      simplexLatticeGPU(position, dimension, (cell, point) => {
        const pair = (corner(cell, point) as unknown as GradientPairNode).toVar();
        first.addAssign(pair.get('first')); second.addAssign(pair.get('second'));
      });
      return vec4(first.cross(second).mul(gain * gain), 0);
    }
    simplexLatticeGPU(position, dimension, (cell, point) => sum.addAssign(corner(cell, point) as Node<'vec4'>));
    return sum.mul(gain);
  }).setLayout({ name: `rzmps_simplex_${dimension}_${mode}`, type: 'vec4',
    inputs: [{ name: 'position', type: 'vec4' }] });
}

const spatial = {
  [SimplexOutput.Vector]: createKernel(3, SimplexOutput.Vector),
  [SimplexOutput.Derivative]: createKernel(3, SimplexOutput.Derivative),
  [SimplexOutput.Curl]: createKernel(3, SimplexOutput.Curl),
  [SimplexOutput.Bitangent]: createKernel(3, SimplexOutput.Bitangent),
};
const evolving = {
  [SimplexOutput.Vector]: createKernel(4, SimplexOutput.Vector),
  [SimplexOutput.Derivative]: createKernel(4, SimplexOutput.Derivative),
  [SimplexOutput.Curl]: createKernel(4, SimplexOutput.Curl),
  [SimplexOutput.Bitangent]: createKernel(4, SimplexOutput.Bitangent),
};

/** Raw signed field: derivative packs (dx,dy,dz,value); other modes pack (x,y,z,0). */
export function simplexDifferentialGPU(position: Node<'vec3'>, time: Node<'float'> | null,
  mode: SimplexOutput): Node<'vec4'> {
  return (time ? evolving : spatial)[mode](vec4(position, time ?? float(0)));
}
