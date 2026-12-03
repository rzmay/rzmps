// @ts-expect-error upstream deep entry point has no declaration
import type { BVHComputeData } from 'three-mesh-bvh/src/webgpu/BVHComputeData.js';
// @ts-expect-error upstream deep entry point has no declaration
import { wgslTagFn } from 'three-mesh-bvh/src/webgpu/nodes/WGSLTagFnNode.js';
// @ts-expect-error upstream deep entry point has no declaration
import { bvhNodeBoundsStruct, pointQueryResultStruct } from 'three-mesh-bvh/src/webgpu/tsl/structs.js';

/**
 * Adapts the BVH library's WGSL-only shapecast callbacks for containment and closest-point sampling.
 * Keep parity's half-open edge rule here: ordinary TSL material nodes cannot replace this traversal ABI.
 * @internal
 */
export default function createFluidColliderQueries(data: BVHComputeData) {
  const { index, attributes } = data.storage;
  const parity = data.getShapecastFn({
    name: 'rzmpsFluidParity',
    shapeStruct: 'vec3f',
    resultStruct: 'u32',
    intersectsBoundsFn: wgslTagFn /* wgsl */ `
      fn fluidRayBounds(p: vec3f, bounds: ${bvhNodeBoundsStruct}, result: ptr<function, u32>) -> u32 {
        let d = normalize(vec3f(1.0, 0.371, 0.529));
        let a = (vec3f(bounds.min[0], bounds.min[1], bounds.min[2]) - p) / d;
        let b = (vec3f(bounds.max[0], bounds.max[1], bounds.max[2]) - p) / d;
        let lo = min(a, b); let hi = max(a, b);
        return select(0u, 1u, min(min(hi.x, hi.y), hi.z) >= max(0.0, max(max(lo.x, lo.y), lo.z)));
      }
    `,
    intersectRangeFn: wgslTagFn /* wgsl */ `
      fn fluidRayRange(p: vec3f, offset: u32, count: u32, result: ptr<function, u32>) -> bool {
        let d = normalize(vec3f(1.0, 0.371, 0.529));
        let u = normalize(vec3f(-d.y, d.x, 0.0)); let v = cross(d, u);
        for (var i = offset; i < offset + count; i++) {
          let a = ${attributes}[${index}[i * 3u]].position.xyz - p;
          let b = ${attributes}[${index}[i * 3u + 1u]].position.xyz - p;
          let c = ${attributes}[${index}[i * 3u + 2u]].position.xyz - p;
          let n = cross(b - a, c - a); let denominator = dot(d, n);
          if (abs(denominator) < 1e-15 || dot(a, n) / denominator < 0.0) { continue; }
          var q = array<vec2f, 3>(vec2f(dot(a, u), dot(a, v)), vec2f(dot(b, u), dot(b, v)),
            vec2f(dot(c, u), dot(c, v)));
          let ab = q[1] - q[0]; let ac = q[2] - q[0];
          if (ab.x * ac.y - ab.y * ac.x < 0.0) { let temp = q[1]; q[1] = q[2]; q[2] = temp; }
          var hit = true;
          for (var edge = 0u; edge < 3u; edge++) {
            let first = q[edge]; let delta = q[(edge + 1u) % 3u] - first;
            let e = delta.x * (-first.y) - delta.y * (-first.x);
            // Half-open projected edges count a shared triangle edge/vertex exactly once.
            let topLeft = delta.y > 0.0 || (delta.y == 0.0 && delta.x < 0.0);
            hit = hit && (e > 0.0 || (e == 0.0 && topLeft));
          }
          if (hit) { *result += 1u; }
        }
        return false;
      }
    `,
  });
  const classify = wgslTagFn /* wgsl */ `
    fn fluidInside(p: vec3f) -> f32 {
      var hits = 0u;
      ${parity}(p, &hits);
      return f32(hits & 1u);
    }
  `;
  const distance = wgslTagFn /* wgsl */ `
    fn fluidShellDistance(p: vec3f) -> f32 {
      var result: ${pointQueryResultStruct};
      result.found = false;
      result.distanceSq = 3.402823466e+38;
      ${data.fns.closestPointToPoint}(p, &result);
      return select(3.402823466e+38, result.distanceSq, result.found);
    }
  `;
  return { classify, distance };
}
