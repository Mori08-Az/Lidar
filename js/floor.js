// Floor detection + floor-area measurement.
//
// Pure functions that work on a flat Float32Array of world-space triangles
// (9 floats per triangle: ax ay az bx by bz cx cy cz, Y is "up", units = metres).
// No three.js dependency, so it can be unit-tested in Node.

export const M2_TO_FT2 = 10.763910416709722;

const UP_COS = 0.8; // a triangle counts as "floor-like" if its normal is within ~37° of straight up
const BIN = 0.05; // height histogram resolution (m)
const TOL = 0.12; // a triangle belongs to a level if its centroid is within this of the level height (m)

/**
 * Work out which axis is "up" in a raw scan (before any rotation).
 * Floors and ceilings are the biggest flat surfaces in a room, so the axis
 * with the most area facing along it is up.
 * Returns { axis: 0|1|2, sign: 1|-1 }.
 */
export function detectUp(tris) {
  const sum = [
    [0, 0],
    [0, 0],
    [0, 0],
  ];
  for (let i = 0; i < tris.length; i += 9) {
    const e1x = tris[i + 3] - tris[i], e1y = tris[i + 4] - tris[i + 1], e1z = tris[i + 5] - tris[i + 2];
    const e2x = tris[i + 6] - tris[i], e2y = tris[i + 7] - tris[i + 1], e2z = tris[i + 8] - tris[i + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(cx, cy, cz);
    if (len < 1e-12) continue;
    const area = len / 2;
    const c = [cx / len, cy / len, cz / len];
    for (let a = 0; a < 3; a++) {
      if (c[a] > UP_COS) sum[a][0] += area * c[a];
      else if (c[a] < -UP_COS) sum[a][1] += -area * c[a];
    }
  }
  let axis = 1;
  let best = -1;
  for (let a = 0; a < 3; a++) {
    const total = sum[a][0] + sum[a][1];
    if (total > best) {
      best = total;
      axis = a;
    }
  }
  const sign = sum[axis][1] > sum[axis][0] * 1.3 ? -1 : 1;
  return { axis, sign };
}

/**
 * Find candidate floor heights: peaks in a histogram of up-facing surface area by height.
 * Returns [{ y, area, isFloor }] sorted bottom to top.
 */
export function detectLevels(tris) {
  const n = tris.length / 9;
  const projA = new Float32Array(n);
  const cyArr = new Float32Array(n);
  let minY = Infinity;
  let maxY = -Infinity;
  for (let t = 0; t < n; t++) {
    const i = t * 9;
    const e1x = tris[i + 3] - tris[i], e1y = tris[i + 4] - tris[i + 1], e1z = tris[i + 5] - tris[i + 2];
    const e2x = tris[i + 6] - tris[i], e2y = tris[i + 7] - tris[i + 1], e2z = tris[i + 8] - tris[i + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(cx, cy, cz);
    if (len < 1e-12) continue;
    const ny = cy / len;
    if (ny > UP_COS) {
      const y = (tris[i + 1] + tris[i + 4] + tris[i + 7]) / 3;
      projA[t] = (len / 2) * ny;
      cyArr[t] = y;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!isFinite(minY)) return [];

  const bins = Math.min(200000, Math.ceil((maxY - minY) / BIN) + 7);
  const hist = new Float64Array(bins);
  for (let t = 0; t < n; t++) {
    if (projA[t] === 0) continue;
    const b = Math.min(bins - 4, Math.floor((cyArr[t] - minY) / BIN) + 3);
    hist[b] += projA[t];
  }
  const score = new Float64Array(bins);
  for (let b = 2; b < bins - 2; b++) {
    score[b] = hist[b - 2] + hist[b - 1] + hist[b] + hist[b + 1] + hist[b + 2];
  }

  // Greedy peak picking with minimum 0.3 m separation.
  const order = Array.from(score.keys()).sort((a, b) => score[b] - score[a]);
  const maxScore = score[order[0]];
  const floor = Math.max(1.0, maxScore * 0.03);
  const picked = [];
  for (const b of order) {
    if (score[b] < floor || picked.length >= 12) break;
    if (picked.every((p) => Math.abs(p - b) > 6)) picked.push(b);
  }
  const levels = picked.map((b) => {
    let wy = 0;
    let w = 0;
    for (let k = b - 3; k <= b + 3; k++) {
      if (k < 0 || k >= bins) continue;
      wy += hist[k] * (minY + (k - 3 + 0.5) * BIN);
      w += hist[k];
    }
    const y = w > 0 ? wy / w : minY + (b - 3 + 0.5) * BIN;
    return { y, area: score[b], isFloor: score[b] >= maxScore * 0.35 };
  });
  levels.sort((a, b) => a.y - b.y);
  return levels;
}

/**
 * Measure the floor at height `y`.
 * Rasterises every floor-like triangle near that height onto a 2D grid, so overlapping
 * triangles are not double counted. Returns:
 *   scanned : m² of floor the scanner actually saw
 *   filled  : m² including enclosed gaps (e.g. floor hidden under a table/sofa)
 *   grid    : { ox, oz, cell, w, h, data } data: 0 empty, 1 scanned, 2 filled gap
 *   highlight : Float32Array of triangles that were counted (for drawing an overlay)
 */
export function measureLevel(tris, y) {
  const n = tris.length / 9;
  const picked = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let t = 0; t < n; t++) {
    const i = t * 9;
    const e1x = tris[i + 3] - tris[i], e1y = tris[i + 4] - tris[i + 1], e1z = tris[i + 5] - tris[i + 2];
    const e2x = tris[i + 6] - tris[i], e2y = tris[i + 7] - tris[i + 1], e2z = tris[i + 8] - tris[i + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(cx, cy, cz);
    if (len < 1e-12 || cy / len <= UP_COS) continue;
    const ymid = (tris[i + 1] + tris[i + 4] + tris[i + 7]) / 3;
    if (Math.abs(ymid - y) > TOL) continue;
    picked.push(t);
    for (let k = 0; k < 9; k += 3) {
      const x = tris[i + k], z = tris[i + k + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!picked.length) return { scanned: 0, filled: 0, grid: null, highlight: new Float32Array(0) };

  let cell = 0.05;
  let w, h;
  for (;;) {
    w = Math.ceil((maxX - minX) / cell) + 3;
    h = Math.ceil((maxZ - minZ) / cell) + 3;
    if (w * h <= 6e6) break;
    cell *= 1.5;
  }
  const ox = minX - cell;
  const oz = minZ - cell;
  const data = new Uint8Array(w * h);
  const highlight = new Float32Array(picked.length * 9);

  picked.forEach((t, idx) => {
    const i = t * 9;
    for (let k = 0; k < 9; k++) highlight[idx * 9 + k] = tris[i + k];
    rasterTriangle(
      data, w, ox, oz, cell,
      tris[i], tris[i + 2], tris[i + 3], tris[i + 5], tris[i + 6], tris[i + 8],
    );
  });

  let scannedCells = 0;
  for (let k = 0; k < data.length; k++) if (data[k]) scannedCells++;

  // Flood-fill empty cells from the outside; empty cells that can't be reached are enclosed gaps.
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  stack[sp++] = 0;
  outside[0] = 1;
  while (sp) {
    const c = stack[--sp];
    const x = c % w;
    const z = (c / w) | 0;
    if (x > 0) { const q = c - 1; if (!data[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } }
    if (x < w - 1) { const q = c + 1; if (!data[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } }
    if (z > 0) { const q = c - w; if (!data[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } }
    if (z < h - 1) { const q = c + w; if (!data[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } }
  }
  let gapCells = 0;
  for (let k = 0; k < data.length; k++) {
    if (!data[k] && !outside[k]) {
      data[k] = 2;
      gapCells++;
    }
  }

  const c2 = cell * cell;
  return {
    scanned: scannedCells * c2,
    filled: (scannedCells + gapCells) * c2,
    grid: { ox, oz, cell, w, h, data },
    highlight,
  };
}

function rasterTriangle(data, w, ox, oz, cell, ax, az, bx, bz, cx, cz) {
  const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
  const minz = Math.min(az, bz, cz), maxz = Math.max(az, bz, cz);
  const i0 = Math.floor((minx - ox) / cell), i1 = Math.floor((maxx - ox) / cell);
  const j0 = Math.floor((minz - oz) / cell), j1 = Math.floor((maxz - oz) / cell);
  const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  let hit = false;
  if (Math.abs(d) > 1e-12) {
    for (let j = j0; j <= j1; j++) {
      const pz = oz + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i++) {
        const px = ox + (i + 0.5) * cell;
        const l1 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
        const l2 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) {
          data[j * w + i] = 1;
          hit = true;
        }
      }
    }
  }
  if (!hit) {
    // Triangle smaller than a cell: still mark the cell it sits in.
    const gi = Math.floor(((ax + bx + cx) / 3 - ox) / cell);
    const gj = Math.floor(((az + bz + cz) / 3 - oz) / cell);
    data[gj * w + gi] = 1;
  }
}

/** Area (m²) and perimeter (m) of a polygon given as [{x,z}] on the floor plane. */
export function polygonStats(pts) {
  let a = 0;
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[(i + 1) % pts.length];
    a += pts[i].x * q.z - q.x * pts[i].z;
    p += Math.hypot(q.x - pts[i].x, q.z - pts[i].z);
  }
  return { area: Math.abs(a) / 2, perimeter: pts.length > 1 ? p : 0 };
}
