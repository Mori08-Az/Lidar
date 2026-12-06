import * as THREE from 'three';

// A small made-up house so the app can be tried without a scan.
// Rooms (interior, metres):  living 5x5 (25), kitchen 4x5 (20), bedroom 3.8x3 (11.4),
// bath 2x3 (6), bedroom 2 3x3 (9)  => 71.4 m², minus a 1.2x1.2 table footprint that a
// scanner could not see underneath (so "scanned" = 69.96 m², "with gaps filled" = 71.4 m²).
export const DEMO_TRUTH = { total: 71.4, scanned: 71.4 - 1.44 };

const H = 2.6;

export function buildDemoHouse() {
  const g = new THREE.Group();
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.9, side: THREE.DoubleSide });
  const floorMat = new THREE.MeshStandardMaterial({ color: 0xb98b5e, roughness: 0.7, side: THREE.DoubleSide });
  const tileMat = new THREE.MeshStandardMaterial({ color: 0x9fb4c0, roughness: 0.5, side: THREE.DoubleSide });
  const ceilMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 1, side: THREE.DoubleSide });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.6 });

  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  // Floor patch with the small bumps and fine triangles a LiDAR mesh has.
  function floorRect(x0, z0, x1, z1, mat) {
    const w = x1 - x0, d = z1 - z0;
    const geo = new THREE.PlaneGeometry(w, d, Math.max(1, Math.ceil(w / 0.25)), Math.max(1, Math.ceil(d / 0.25)));
    geo.rotateX(-Math.PI / 2); // faces up
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, (rnd() - 0.5) * 0.02);
    geo.translate(x0 + w / 2, 0, z0 + d / 2);
    g.add(new THREE.Mesh(geo, mat));
  }

  function box(x0, y0, z0, x1, y1, z1, mat) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), mat);
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    g.add(m);
  }

  // Wall along X (z in [z0,z1]) or along Z (x in [x0,x1]) with door gaps.
  function wallX(z0, z1, xa, xb, doors = []) {
    let cur = xa;
    for (const [d0, d1] of [...doors].sort((a, b) => a[0] - b[0])) {
      if (d0 > cur) box(cur, 0, z0, d0, H, z1, wallMat);
      box(d0, 2.0, z0, d1, H, z1, wallMat);
      cur = d1;
    }
    if (xb > cur) box(cur, 0, z0, xb, H, z1, wallMat);
  }
  function wallZ(x0, x1, za, zb, doors = []) {
    let cur = za;
    for (const [d0, d1] of [...doors].sort((a, b) => a[0] - b[0])) {
      if (d0 > cur) box(x0, 0, cur, x1, H, d0, wallMat);
      box(x0, 2.0, d0, x1, H, d1, wallMat);
      cur = d1;
    }
    if (zb > cur) box(x0, 0, cur, x1, H, zb, wallMat);
  }

  // Floors. Living room has a hole where the table stands.
  const t = { x0: 1.9, z0: 1.9, x1: 3.1, z1: 3.1 };
  floorRect(0, 0, 5, t.z0, floorMat);
  floorRect(0, t.z1, 5, 5, floorMat);
  floorRect(0, t.z0, t.x0, t.z1, floorMat);
  floorRect(t.x1, t.z0, 5, t.z1, floorMat);
  floorRect(5.2, 0, 9.2, 5, floorMat); // kitchen
  floorRect(0, 5.2, 3.8, 8.2, floorMat); // bedroom
  floorRect(4, 5.2, 6, 8.2, tileMat); // bath
  floorRect(6.2, 5.2, 9.2, 8.2, floorMat); // bedroom 2

  // Table (top is a second, higher flat surface that must not be mistaken for the floor).
  box(t.x0, 0.72, t.z0, t.x1, 0.78, t.z1, woodMat);
  for (const [x, z] of [[t.x0 + 0.05, t.z0 + 0.05], [t.x1 - 0.1, t.z0 + 0.05], [t.x0 + 0.05, t.z1 - 0.1], [t.x1 - 0.1, t.z1 - 0.1]]) {
    box(x, 0, z, x + 0.05, 0.72, z + 0.05, woodMat);
  }

  // Outer walls (thickness 0.2).
  wallX(-0.2, 0, -0.2, 9.4); // north
  wallX(8.2, 8.4, -0.2, 9.4); // south
  wallZ(-0.2, 0, 0, 8.2); // west
  wallZ(9.2, 9.4, 0, 8.2, [[2.5, 3.5]]); // east, with a front door
  // Inner walls.
  wallZ(5, 5.2, 0, 5, [[1.8, 3.0]]); // living | kitchen
  wallX(5, 5.2, 0, 9.2, [[1.2, 2.2], [4.3, 5.0], [7.0, 8.0]]); // north rooms | south rooms
  wallZ(3.8, 4, 5.2, 8.2, [[6.0, 7.0]]); // bedroom | bath
  wallZ(6, 6.2, 5.2, 8.2, [[6.0, 7.0]]); // bath | bedroom 2

  // Ceiling over everything (faces down).
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 8.6, 38, 34), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(4.6, H, 4.1);
  g.add(ceil);

  g.updateMatrixWorld(true);
  return g;
}
