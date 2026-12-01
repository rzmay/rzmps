import type { Vector4 } from 'three';
import { latticeHash } from './hash.utils';
import { SimplexOutput } from './simplex.types';

const f = Math.fround;

/** Scalar and vector kernels use identical fixed-length edge gradients. */
function gradientDot(h: number, dimension: 3 | 4, x: number, y: number, z: number, w: number): number {
  const u = h < (dimension === 3 ? 8 : 24) ? x : y;
  const v = h < (dimension === 3 ? 4 : 16) ? y : z;
  const a = (h & 1 ? -u : u) + (h & 2 ? -v : v);
  if (dimension === 3) return a;
  const t = h < 8 ? z : w;
  return a + (h & 4 ? -t : t);
}

/** Shared lattice traversal and analytic corner derivatives; scalar sampling remains a separate fast path. */
export function simplexDifferential(x: number, y: number, z: number, time: number | null,
  mode: SimplexOutput, target: Vector4): Vector4 {
  const dimension = time === null ? 3 : 4;
  const F = f(dimension === 3 ? 1 / 3 : (Math.sqrt(5) - 1) / 4);
  const G = f(dimension === 3 ? 1 / 6 : (5 - Math.sqrt(5)) / 20);
  const px = f(x), py = f(y), pz = f(z), pw = f(time ?? 0);
  const skew = f((dimension === 3 ? f(f(px + py) + pz) : f(f(f(px + py) + pz) + pw)) * F);
  const i = Math.floor(f(px + skew)), j = Math.floor(f(py + skew)), k = Math.floor(f(pz + skew));
  const l = dimension === 3 ? 0 : Math.floor(f(pw + skew));
  const unskew = f(f(i + j + k + l) * G);
  const x0 = f(f(px - i) + unskew), y0 = f(f(py - j) + unskew), z0 = f(f(pz - k) + unskew);
  const w0 = dimension === 3 ? 0 : f(f(pw - l) + unskew);
  const xy = x0 >= y0 ? 1 : 0, xz = x0 >= z0 ? 1 : 0, yz = y0 >= z0 ? 1 : 0;
  const xw = dimension === 3 ? 0 : x0 >= w0 ? 1 : 0;
  const yw = dimension === 3 ? 0 : y0 >= w0 ? 1 : 0, zw = dimension === 3 ? 0 : z0 >= w0 ? 1 : 0;
  const rx = xy + xz + xw, ry = 1 - xy + yz + yw, rz = 2 - xz - yz + zw;
  const rw = 3 - xw - yw - zw;
  const gain = dimension === 3 ? 74 : 72;
  let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
  target.set(0, 0, 0, 0);

  for (let corner = 0; corner <= dimension; corner++) {
    const threshold = dimension - corner;
    const a = rx >= threshold ? 1 : 0, b = ry >= threshold ? 1 : 0, c = rz >= threshold ? 1 : 0;
    const d = dimension === 3 ? 0 : rw >= threshold ? 1 : 0;
    const dx = x0 - a + corner * G, dy = y0 - b + corner * G, dz = z0 - c + corner * G;
    const dw = dimension === 3 ? 0 : w0 - d + corner * G;
    const m = Math.max(0.5 - dx * dx - dy * dy - dz * dz - dw * dw, 0);
    if (!m) continue;
    const m2 = m * m, m4 = m2 * m2, factor = -8 * m2 * m;
    const bits = latticeHash(i + a, j + b, k + c, l + d);
    const channels = mode === SimplexOutput.Derivative ? 1 : mode === SimplexOutput.Bitangent ? 2 : 3;

    for (let channel = 0; channel < channels; channel++) {
      const code = bits >>> (channel * 8), h = dimension === 3 ? code % 12 : code & 31;
      const q = gradientDot(h, dimension, dx, dy, dz, dw);
      if (mode === SimplexOutput.Vector) {
        if (channel === 0) target.x += m4 * q;
        else if (channel === 1) target.y += m4 * q;
        else target.z += m4 * q;
        continue;
      }

      const sa = h & 1 ? -1 : 1, sb = h & 2 ? -1 : 1, sc = h & 4 ? -1 : 1;
      const gx = h < (dimension === 3 ? 8 : 24) ? sa : 0;
      const gy = dimension === 3 ? h >= 8 ? sa : h < 4 ? sb : 0 : (h >= 24 ? sa : 0) + (h < 16 ? sb : 0);
      const gz = dimension === 3 ? h >= 4 ? sb : 0 : (h >= 16 ? sb : 0) + (h < 8 ? sc : 0);
      const tx = m4 * gx + factor * dx * q, ty = m4 * gy + factor * dy * q, tz = m4 * gz + factor * dz * q;
      if (mode === SimplexOutput.Derivative) {
        target.x += tx; target.y += ty; target.z += tz; target.w += m4 * q;
      } else if (mode === SimplexOutput.Bitangent) {
        if (channel === 0) { ax += tx; ay += ty; az += tz; }
        else { bx += tx; by += ty; bz += tz; }
      } else if (channel === 0) {
        target.y += tz; target.z -= ty;
      } else if (channel === 1) {
        target.x -= tz; target.z += tx;
      } else {
        target.x += ty; target.y -= tx;
      }
    }
  }

  if (mode === SimplexOutput.Bitangent) {
    return target.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx, 0).multiplyScalar(gain * gain);
  }
  return target.multiplyScalar(gain);
}
