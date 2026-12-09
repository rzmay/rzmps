import { latticeHash } from './hash.utils';

// Simplex skew/rank/kernel construction follows Gustavson / Ashima webgl-noise (MIT).
// https://github.com/stegu/webgl-noise — see THIRD_PARTY_NOTICES.md for attribution.
// Radius² 0.5 makes omitted corners vanish on simplex boundaries; wider kernels can jump at rank changes.
// Scalar gains preserve useful variance with the unnormalized 12/32 edge-gradient sets.
const f = Math.fround;
const F3 = /* @__PURE__ */ f(1 / 3), G3 = /* @__PURE__ */ f(1 / 6);
const F4 = /* @__PURE__ */ f((Math.sqrt(5) - 1) / 4), G4 = /* @__PURE__ */ f((5 - Math.sqrt(5)) / 20);

function contribution3(i: number, j: number, k: number, x: number, y: number, z: number): number {
  const attenuation = Math.max(0.5 - x * x - y * y - z * z, 0);
  if (!attenuation) return 0;
  const h = latticeHash(i, j, k) % 12;
  const u = h < 8 ? x : y, v = h < 4 ? y : z;
  const gradient = (h & 1 ? -u : u) + (h & 2 ? -v : v);
  const square = attenuation * attenuation;
  return square * square * gradient;
}

/** Signed 3D simplex, four corners. Corner contributions are isolated for future derivative sampling. */
export function simplex3(a: number, b: number, c: number): number {
  let x = f(a), y = f(b), z = f(c);
  const skew = f(f(f(x + y) + z) * F3);
  const i = Math.floor(f(x + skew)), j = Math.floor(f(y + skew)), k = Math.floor(f(z + skew));
  const unskew = f(f(i + j + k) * G3);
  x = f(f(x - i) + unskew); y = f(f(y - j) + unskew); z = f(f(z - k) + unskew);
  const xy = x >= y ? 1 : 0, xz = x >= z ? 1 : 0, yz = y >= z ? 1 : 0;
  const rx = xy + xz, ry = 1 - xy + yz, rz = 2 - xz - yz;
  const ax = rx >= 2 ? 1 : 0, ay = ry >= 2 ? 1 : 0, az = rz >= 2 ? 1 : 0;
  const bx = rx >= 1 ? 1 : 0, by = ry >= 1 ? 1 : 0, bz = rz >= 1 ? 1 : 0;
  return 74 * (contribution3(i, j, k, x, y, z)
    + contribution3(i + ax, j + ay, k + az, x - ax + G3, y - ay + G3, z - az + G3)
    + contribution3(i + bx, j + by, k + bz, x - bx + 2 * G3, y - by + 2 * G3, z - bz + 2 * G3)
    + contribution3(i + 1, j + 1, k + 1, x - 0.5, y - 0.5, z - 0.5));
}

function contribution4(i: number, j: number, k: number, l: number,
  x: number, y: number, z: number, w: number): number {
  const attenuation = Math.max(0.5 - x * x - y * y - z * z - w * w, 0);
  if (!attenuation) return 0;
  const h = latticeHash(i, j, k, l) & 31;
  const u = h < 24 ? x : y, v = h < 16 ? y : z, t = h < 8 ? z : w;
  const gradient = (h & 1 ? -u : u) + (h & 2 ? -v : v) + (h & 4 ? -t : t);
  const square = attenuation * attenuation;
  return square * square * gradient;
}

/** Signed 4D simplex, five corners; time is independent of the three spatial coordinates. */
export function simplex4(a: number, b: number, c: number, d: number): number {
  let x = f(a), y = f(b), z = f(c), w = f(d);
  const skew = f(f(f(f(x + y) + z) + w) * F4);
  const i = Math.floor(f(x + skew)), j = Math.floor(f(y + skew));
  const k = Math.floor(f(z + skew)), l = Math.floor(f(w + skew));
  const unskew = f(f(i + j + k + l) * G4);
  x = f(f(x - i) + unskew); y = f(f(y - j) + unskew);
  z = f(f(z - k) + unskew); w = f(f(w - l) + unskew);
  const xy = x >= y ? 1 : 0, xz = x >= z ? 1 : 0, xw = x >= w ? 1 : 0;
  const yz = y >= z ? 1 : 0, yw = y >= w ? 1 : 0, zw = z >= w ? 1 : 0;
  const rx = xy + xz + xw, ry = 1 - xy + yz + yw;
  const rz = 2 - xz - yz + zw, rw = 3 - xw - yw - zw;
  let value = contribution4(i, j, k, l, x, y, z, w);
  for (let corner = 1; corner <= 3; corner++) {
    const a = rx >= 4 - corner ? 1 : 0, b = ry >= 4 - corner ? 1 : 0;
    const c = rz >= 4 - corner ? 1 : 0, d = rw >= 4 - corner ? 1 : 0;
    value += contribution4(i + a, j + b, k + c, l + d,
      x - a + corner * G4, y - b + corner * G4, z - c + corner * G4, w - d + corner * G4);
  }
  return 72 * (value + contribution4(i + 1, j + 1, k + 1, l + 1,
    x - 1 + 4 * G4, y - 1 + 4 * G4, z - 1 + 4 * G4, w - 1 + 4 * G4));
}
