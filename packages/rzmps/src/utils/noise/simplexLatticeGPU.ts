import type { Node } from 'three/webgpu';
import { float, floor, ivec4, step, vec3, vec4 } from 'three/tsl';

type CornerVisitor = (cell: Node<'ivec4'>, displacement: Node<'vec4'>) => void;

/** Emit the shared simplex geometry once, independently of scalar/vector/differential contributions. */
export default function simplexLatticeGPU(position: Node<'vec4'>, dimension: 3 | 4, visit: CornerVisitor): void {
  if (dimension === 3) {
    const p = position.xyz;
    const cell = floor(p.add(p.x.add(p.y).add(p.z).mul(1 / 3))).toVar();
    const point = p.sub(cell).add(cell.x.add(cell.y).add(cell.z).mul(1 / 6)).toVar();
    const xy = step(point.y, point.x), xz = step(point.z, point.x), yz = step(point.z, point.y);
    const rank = vec3(xy.add(xz), float(1).sub(xy).add(yz), float(2).sub(xz).sub(yz)).toVar();
    const a = step(vec3(2), rank).toVar(), b = step(vec3(1), rank).toVar();
    visit(ivec4(vec4(cell, 0)), vec4(point, 0));
    visit(ivec4(vec4(cell.add(a), 0)), vec4(point.sub(a).add(1 / 6), 0));
    visit(ivec4(vec4(cell.add(b), 0)), vec4(point.sub(b).add(1 / 3), 0));
    visit(ivec4(vec4(cell.add(1), 0)), vec4(point.sub(0.5), 0));
    return;
  }

  const F = (Math.sqrt(5) - 1) / 4, G = (5 - Math.sqrt(5)) / 20;
  const cell = floor(position.add(position.x.add(position.y).add(position.z).add(position.w).mul(F))).toVar();
  const point = position.sub(cell).add(cell.x.add(cell.y).add(cell.z).add(cell.w).mul(G)).toVar();
  const xy = step(point.y, point.x), xz = step(point.z, point.x), xw = step(point.w, point.x);
  const yz = step(point.z, point.y), yw = step(point.w, point.y), zw = step(point.w, point.z);
  const rank = vec4(xy.add(xz).add(xw), float(1).sub(xy).add(yz).add(yw),
    float(2).sub(xz).sub(yz).add(zw), float(3).sub(xw).sub(yw).sub(zw)).toVar();
  visit(ivec4(cell), point);
  for (let corner = 1; corner <= 3; corner++) {
    const offset = step(vec4(4 - corner), rank).toVar();
    visit(ivec4(cell.add(offset)), point.sub(offset).add(corner * G));
  }
  visit(ivec4(cell.add(1)), point.sub(1).add(4 * G));
}
