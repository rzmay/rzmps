import * as THREE from 'three';

/** Clip projected receiver triangles to the exact warped square, preserving interpolated surface attributes. */
export default function trimDecalGeometry(geometry: THREE.BufferGeometry, polygon: THREE.Vector2[]): void {
  let area = 0;

  for (let i = 0; i < polygon.length; i++) {
    area += polygon[i].cross(polygon[(i + 1) % polygon.length]);
  }

  // Axis-aligned footprints already fill their projector; avoid rebuilding their geometry.
  if (Math.abs(area) >= 2 - 1e-7) return;
  const boundary = area < 0 ? polygon.slice().reverse() : polygon;

  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  const positions: number[] = [], normals: number[] = [], coordinates: number[] = [];

  for (let triangle = 0; triangle < position.count; triangle += 3) {
    let vertices = [0, 1, 2].map(corner => {
      const i = triangle + corner;
      return [uv.getX(i), uv.getY(i), position.getX(i), position.getY(i), position.getZ(i),
        normal.getX(i), normal.getY(i), normal.getZ(i)];
    });

    // Homographies preserve straight edges, so convex clipping matches the shader's UV mask exactly.
    for (let edge = 0; edge < boundary.length && vertices.length; edge++) {
      const a = boundary[edge], b = boundary[(edge + 1) % boundary.length];
      const distance = (v: number[]) => (b.x - a.x) * (v[1] - a.y) - (b.y - a.y) * (v[0] - a.x);
      const clipped: number[][] = [];

      for (let i = 0; i < vertices.length; i++) {
        const previous = vertices[(i + vertices.length - 1) % vertices.length], current = vertices[i];
        const from = distance(previous), to = distance(current);
        const fromInside = from >= -1e-7, toInside = to >= -1e-7;

        if (fromInside !== toInside) {
          const fraction = THREE.MathUtils.clamp(from / (from - to), 0, 1);
          clipped.push(previous.map((value, component) => value + fraction * (current[component] - value)));
        }

        if (toInside) clipped.push(current);
      }

      vertices = clipped;
    }

    for (let i = 1; i + 1 < vertices.length; i++) {
      for (const vertex of [vertices[0], vertices[i], vertices[i + 1]]) {
        coordinates.push(vertex[0], vertex[1]);
        positions.push(vertex[2], vertex[3], vertex[4]);
        normals.push(vertex[5], vertex[6], vertex[7]);
      }
    }
  }

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coordinates, 2));
}
