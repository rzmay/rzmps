import * as THREE from 'three';
import type { SpatialEffectSignedDistance } from './SpatialEffect';

/** Signed distances sampled on a regular grid of points covering a local-space box. */
export interface SignedDistanceGrid {
  values: Float32Array;
  /** Point counts per axis. */
  points: [number, number, number];
  min: THREE.Vector3;
  spacing: number;
}

// Sphere tracing finds where a ray from the origin leaves the volume; it stops at this distance.
const PROBE_LIMIT = 100;
const PROBE_STEPS = 128;

/**
 * Local box that contains an unbounded signed-distance volume, found by tracing from its origin along each
 * axis. An axis the volume does not leave within the probe limit, such as along a slab, uses the largest
 * finite extent. Undefined when the origin is outside the volume, which leaves nothing to trace from.
 */
export function estimateSignedDistanceBounds(signedDistance: SpatialEffectSignedDistance): THREE.Box3 | undefined {
  const point = new THREE.Vector3();
  if (!(signedDistance(point) < 0)) return undefined;
  const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const extents = directions.map(([x, y, z]) => {
    let travelled = 0;
    for (let step = 0; step < PROBE_STEPS && travelled < PROBE_LIMIT; step += 1) {
      const distance = signedDistance(point.set(x, y, z).multiplyScalar(travelled));
      if (!Number.isFinite(distance)) return undefined;
      if (distance >= 0) return travelled;
      travelled += Math.max(-distance, 1e-3);
    }
    return undefined;
  });
  const fallback = Math.max(1, ...extents.filter((extent): extent is number => extent !== undefined));
  const extent = (index: number) => extents[index] ?? fallback;
  return new THREE.Box3(
    new THREE.Vector3(-extent(1), -extent(3), -extent(5)),
    new THREE.Vector3(extent(0), extent(2), extent(4)),
  );
}

/** Samples `signedDistance` over `bounds`, with `cells` cells along the longest axis and one cell of margin. */
export function sampleSignedDistanceGrid(
  signedDistance: SpatialEffectSignedDistance,
  bounds: THREE.Box3,
  cells: number,
): SignedDistanceGrid {
  const size = bounds.getSize(new THREE.Vector3());
  const spacing = Math.max(size.x, size.y, size.z, 1e-6) / cells;
  // A margin cell on each side closes surfaces that touch the box.
  const min = bounds.min.clone().subScalar(spacing);
  const points = [size.x, size.y, size.z].map(length => Math.ceil(length / spacing) + 3) as [number, number, number];
  const values = new Float32Array(points[0] * points[1] * points[2]);
  const position = new THREE.Vector3();
  let index = 0;
  for (let z = 0; z < points[2]; z += 1) {
    for (let y = 0; y < points[1]; y += 1) {
      for (let x = 0; x < points[0]; x += 1) {
        const distance = signedDistance(position.set(x, y, z).multiplyScalar(spacing).add(min));
        values[index++] = Number.isFinite(distance) ? distance : PROBE_LIMIT;
      }
    }
  }
  return { values, points, min, spacing };
}

// Corner offsets of a cell and the twelve edges between them, for locating surface crossings.
const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

/**
 * Surface nets mesh of the `level` isosurface of a sampled grid: one vertex per cell the surface crosses,
 * at the average of its edge crossings, and one quad per crossed grid edge.
 */
export function buildSignedDistanceSurface(grid: SignedDistanceGrid, level = 0): THREE.BufferGeometry {
  const { values, points: [nx, ny, nz], min, spacing } = grid;
  const value = (x: number, y: number, z: number) => values[x + nx * (y + ny * z)] - level;
  const cellIndex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cell = (x: number, y: number, z: number) => x + (nx - 1) * (y + (ny - 1) * z);
  const positions: number[] = [];
  const indices: number[] = [];
  const corner = new Float32Array(8);

  for (let z = 0; z < nz - 1; z += 1) {
    for (let y = 0; y < ny - 1; y += 1) {
      for (let x = 0; x < nx - 1; x += 1) {
        let inside = 0;
        for (let c = 0; c < 8; c += 1) {
          corner[c] = value(x + CORNERS[c][0], y + CORNERS[c][1], z + CORNERS[c][2]);
          if (corner[c] < 0) inside += 1;
        }
        if (inside === 0 || inside === 8) continue;
        let sx = 0, sy = 0, sz = 0, crossings = 0;
        for (const [a, b] of EDGES) {
          if ((corner[a] < 0) === (corner[b] < 0)) continue;
          const t = corner[a] / (corner[a] - corner[b]);
          sx += CORNERS[a][0] + (CORNERS[b][0] - CORNERS[a][0]) * t;
          sy += CORNERS[a][1] + (CORNERS[b][1] - CORNERS[a][1]) * t;
          sz += CORNERS[a][2] + (CORNERS[b][2] - CORNERS[a][2]) * t;
          crossings += 1;
        }
        cellIndex[cell(x, y, z)] = positions.length / 3;
        positions.push(
          min.x + (x + sx / crossings) * spacing,
          min.y + (y + sy / crossings) * spacing,
          min.z + (z + sz / crossings) * spacing,
        );
      }
    }
  }

  // Each crossed edge is shared by four cells, which all contain the surface; connect their vertices.
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const here = value(x, y, z) < 0;
        if (x < nx - 1 && y > 0 && z > 0 && y < ny - 1 && z < nz - 1 && here !== value(x + 1, y, z) < 0) {
          quad(cellIndex[cell(x, y - 1, z - 1)], cellIndex[cell(x, y, z - 1)], cellIndex[cell(x, y, z)],
            cellIndex[cell(x, y - 1, z)], here);
        }
        if (y < ny - 1 && x > 0 && z > 0 && x < nx - 1 && z < nz - 1 && here !== value(x, y + 1, z) < 0) {
          quad(cellIndex[cell(x - 1, y, z - 1)], cellIndex[cell(x - 1, y, z)], cellIndex[cell(x, y, z)],
            cellIndex[cell(x, y, z - 1)], here);
        }
        if (z < nz - 1 && x > 0 && y > 0 && x < nx - 1 && y < ny - 1 && here !== value(x, y, z + 1) < 0) {
          quad(cellIndex[cell(x - 1, y - 1, z)], cellIndex[cell(x, y - 1, z)], cellIndex[cell(x, y, z)],
            cellIndex[cell(x - 1, y, z)], here);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  return geometry;
}
