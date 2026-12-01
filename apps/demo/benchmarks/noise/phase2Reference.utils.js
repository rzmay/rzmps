// Phase-one reference retained only for matched internal benchmarks.
import { Fn, float, floor, ivec4, max, step, uint, vec3, vec4 } from 'three/tsl';
const latticeHashGPU = Fn(([point]) => {
    const key = uint(point.x).mul(73856093).bitXor(uint(point.y).mul(19349663))
        .bitXor(uint(point.z).mul(83492791)).bitXor(uint(point.w).mul(2654435761));
    const state = key.mul(747796405).add(2891336453).toVar();
    const word = state.shiftRight(state.shiftRight(28).add(4)).bitXor(state).mul(277803737).toVar();
    return word.shiftRight(22).bitXor(word);
}).setLayout({ name: 'phase2_reference_hash', type: 'uint', inputs: [{ name: 'point', type: 'ivec4' }] });
/** Shared simplex geometry/gradients; hash injection is internal and used by the algorithm benchmark. */
export function createSimplexGPU(hash, suffix) {
    const corner3 = Fn(([cell, point]) => {
        const h = hash(cell).mod(12).toVar();
        const u = h.lessThan(8).select(point.x, point.y), v = h.lessThan(4).select(point.y, point.z);
        const gradient = h.bitAnd(1).equal(0).select(u, u.negate())
            .add(h.bitAnd(2).equal(0).select(v, v.negate()));
        const m = max(float(0.5).sub(point.dot(point)), 0).toVar();
        const square = m.mul(m).toVar();
        return square.mul(square).mul(gradient);
    }).setLayout({ name: `rzmps_simplexCorner3_${suffix}`, type: 'float',
        inputs: [{ name: 'cell', type: 'ivec4' }, { name: 'point', type: 'vec3' }] });
    const corner4 = Fn(([cell, point]) => {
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
    const noise3 = Fn(([position]) => {
        const cell = floor(position.add(position.x.add(position.y).add(position.z).mul(1 / 3))).toVar();
        const point = position.sub(cell).add(cell.x.add(cell.y).add(cell.z).mul(1 / 6)).toVar();
        const xy = step(point.y, point.x), xz = step(point.z, point.x), yz = step(point.z, point.y);
        const rank = vec3(xy.add(xz), float(1).sub(xy).add(yz), float(2).sub(xz).sub(yz)).toVar();
        const a = step(vec3(2), rank).toVar(), b = step(vec3(1), rank).toVar();
        return corner3(ivec4(vec4(cell, 0)), point)
            .add(corner3(ivec4(vec4(cell.add(a), 0)), point.sub(a).add(1 / 6)))
            .add(corner3(ivec4(vec4(cell.add(b), 0)), point.sub(b).add(1 / 3)))
            .add(corner3(ivec4(vec4(cell.add(1), 0)), point.sub(0.5))).mul(74);
    }).setLayout({ name: `rzmps_simplex3_${suffix}`, type: 'float', inputs: [{ name: 'position', type: 'vec3' }] });
    const noise4 = Fn(([position]) => {
        const F = (Math.sqrt(5) - 1) / 4, G = (5 - Math.sqrt(5)) / 20;
        const cell = floor(position.add(position.x.add(position.y).add(position.z).add(position.w).mul(F))).toVar();
        const point = position.sub(cell).add(cell.x.add(cell.y).add(cell.z).add(cell.w).mul(G)).toVar();
        const xy = step(point.y, point.x), xz = step(point.z, point.x), xw = step(point.w, point.x);
        const yz = step(point.z, point.y), yw = step(point.w, point.y), zw = step(point.w, point.z);
        const rank = vec4(
            xy.add(xz).add(xw), float(1).sub(xy).add(yz).add(yw),
            float(2).sub(xz).sub(yz).add(zw), float(3).sub(xw).sub(yw).sub(zw),
        ).toVar();
        let sum = corner4(ivec4(cell), point);
        for (let corner = 1; corner <= 3; corner++) {
            const offset = step(vec4(4 - corner), rank).toVar();
            sum = sum.add(corner4(ivec4(cell.add(offset)), point.sub(offset).add(corner * G)));
        }
        return sum.add(corner4(ivec4(cell.add(1)), point.sub(1).add(4 * G))).mul(72);
    }).setLayout({ name: `rzmps_simplex4_${suffix}`, type: 'float', inputs: [{ name: 'position', type: 'vec4' }] });
    return { noise3, noise4 };
}
const simplex = createSimplexGPU(latticeHashGPU, 'phase2Baseline');
export const simplex3GPU = simplex.noise3;
export const simplex4GPU = simplex.noise4;
