/**
 * Marching cubes core — pure TypeScript, no three.js, shared by the worker,
 * the demo and the unit tests.
 *
 * The 256-entry edge table and the 256×16 triangle table are GENERATED, not
 * pasted: for every 8-bit corner-inside mask the surface contour is derived
 * by tracing line segments across the six cube faces (marching-squares per
 * face) and chaining them into closed loops over the crossed edges. Saddle
 * faces (4 crossings) are resolved by separating the inside corners — a rule
 * that depends only on the shared corner signs, so the two cells adjacent to
 * a face always agree and the merged mesh stays a closed 2-manifold. Each
 * loop is fan-triangulated; loop orientation is fixed by voting the Newell
 * normal against the segment-adjacent inside corners.
 *
 * Vertices are welded across cells via global grid-edge ids, placed by linear
 * interpolation to the isolevel crossing (never midpoint), and shaded with
 * normals from central differences of the analytic field function — never
 * triangle face normals.
 */

/* ------------------------------ cube topology ---------------------------- */

/** corner i sits at (i&1, (i>>1)&1, (i>>2)&1) */
const CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];

/** the 12 edges as corner-id pairs, grouped by axis (x, y, z) */
const EDGE_CORNERS: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7], // x-axis
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7], // y-axis
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7], // z-axis
];

/** the 6 faces as cycles of corner ids (cycle direction is irrelevant) */
const FACE_CORNERS: readonly (readonly number[])[] = [
  [0, 2, 6, 4], // x = 0
  [1, 3, 7, 5], // x = 1
  [0, 1, 5, 4], // y = 0
  [2, 3, 7, 6], // y = 1
  [0, 1, 3, 2], // z = 0
  [4, 5, 7, 6], // z = 1
];

/** corner-pair (lo*8+hi) -> edge id */
const EDGE_ID = (() => {
  const map = new Int8Array(64).fill(-1);
  for (let e = 0; e < 12; e++) {
    const [a, b] = EDGE_CORNERS[e] as readonly [number, number];
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    map[lo * 8 + hi] = e;
  }
  return map;
})();

/** midpoint of each edge on the unit cube (for loop orientation votes) */
const EDGE_MID: readonly (readonly [number, number, number])[] = EDGE_CORNERS.map(
  ([a, b]) => {
    const ca = CORNERS[a] as readonly [number, number, number];
    const cb = CORNERS[b] as readonly [number, number, number];
    return [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2, (ca[2] + cb[2]) / 2] as const;
  },
);

/** per face: the 4 edge ids around the cycle, parallel to FACE_CORNERS */
const FACE_EDGES: readonly (readonly number[])[] = FACE_CORNERS.map((cycle) => {
  const edges: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = cycle[i] as number;
    const b = cycle[(i + 1) & 3] as number;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    edges.push(EDGE_ID[lo * 8 + hi] as number);
  }
  return edges;
});

/** per face, per corner slot in the cycle: the two face edges incident to it */
const FACE_CORNER_EDGES: readonly (readonly (readonly [number, number])[])[] =
  FACE_CORNERS.map((cycle, f) =>
    cycle.map((_c, i) => {
      const prev = (i + 3) & 3;
      return [
        (FACE_EDGES[f] as readonly number[])[prev] as number,
        (FACE_EDGES[f] as readonly number[])[i] as number,
      ] as const;
    }),
  );

export const TRI_TABLE_STRIDE = 16;
export const MAX_TRIS_PER_CELL = 5;

/* ----------------------------- table generation -------------------------- */

export interface McTables {
  /** 256 entries: 12-bit mask of the cube edges pierced by the surface */
  edgeTable: Int32Array;
  /** 256×16: edge ids per triangle corner, -1 terminated (max 5 triangles) */
  triTable: Int32Array;
  /** 256 entries: triangle count per case */
  triCount: Uint8Array;
}

/**
 * Build the full marching-cubes lookup tables by face-contour tracing.
 * Throws if a case ever exceeds the classic 5-triangle budget.
 */
export function generateMcTables(): McTables {
  const edgeTable = new Int32Array(256);
  const triTable = new Int32Array(256 * TRI_TABLE_STRIDE).fill(-1);
  const triCount = new Uint8Array(256);

  for (let mask = 0; mask < 256; mask++) {
    const inside: boolean[] = [];
    for (let c = 0; c < 8; c++) inside[c] = ((mask >> c) & 1) === 1;
    let crossed = 0;
    for (let e = 0; e < 12; e++) {
      const [a, b] = EDGE_CORNERS[e] as readonly [number, number];
      if (inside[a] !== inside[b]) crossed |= 1 << e;
    }
    edgeTable[mask] = crossed;
    if (crossed === 0) continue;

    /* ---- segments: pair crossed edges face by face ---- */
    // each segment: [edgeA, edgeB, faceId]
    const segEdges: number[] = [];
    const segFace: number[] = [];
    for (let f = 0; f < 6; f++) {
      const fedges = FACE_EDGES[f] as readonly number[];
      const fcross: number[] = [];
      for (let e = 0; e < 4; e++) {
        const id = fedges[e] as number;
        if (((crossed >> id) & 1) === 1) fcross.push(id);
      }
      if (fcross.length === 2) {
        segEdges.push(fcross[0] as number, fcross[1] as number);
        segFace.push(f);
      } else if (fcross.length === 4) {
        // saddle: cut off each inside corner separately — both cells sharing
        // this face see the same corner signs, so they make the same cut.
        const cycle = FACE_CORNERS[f] as readonly number[];
        for (let i = 0; i < 4; i++) {
          if (!inside[cycle[i] as number]) continue;
          const [ea, eb] = (
            FACE_CORNER_EDGES[f] as readonly (readonly [number, number])[]
          )[i] as readonly [number, number];
          segEdges.push(ea, eb);
          segFace.push(f);
        }
      }
    }
    const segCount = segFace.length;

    // crossed edge -> the (exactly 2) segments touching it
    const edgeSegs: number[][] = [];
    for (let s = 0; s < segCount; s++) {
      for (let k = 0; k < 2; k++) {
        const e = segEdges[s * 2 + k] as number;
        (edgeSegs[e] ??= []).push(s);
      }
    }

    /* ---- chain segments into closed loops ---- */
    const segDone = new Array<boolean>(segCount).fill(false);
    let out = mask * TRI_TABLE_STRIDE;
    let tris = 0;
    for (let s0 = 0; s0 < segCount; s0++) {
      if (segDone[s0]) continue;
      const loop: number[] = [segEdges[s0 * 2] as number];
      segDone[s0] = true;
      let curSeg = s0;
      let curEdge = segEdges[s0 * 2 + 1] as number;
      while (curEdge !== loop[0]) {
        loop.push(curEdge);
        const segs = edgeSegs[curEdge] as number[];
        const next = (segs[0] as number) === curSeg ? (segs[1] as number) : (segs[0] as number);
        segDone[next] = true;
        const ea = segEdges[next * 2] as number;
        const eb = segEdges[next * 2 + 1] as number;
        curEdge = ea === curEdge ? eb : ea;
        curSeg = next;
      }

      /* ---- orient the loop so fan triangles face away from the inside ---- */
      // Newell normal of the midpoint polygon
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (let i = 0; i < loop.length; i++) {
        const p = EDGE_MID[loop[i] as number] as readonly [number, number, number];
        const q = EDGE_MID[loop[(i + 1) % loop.length] as number] as readonly [
          number,
          number,
          number,
        ];
        nx += (p[1] - q[1]) * (p[2] + q[2]);
        ny += (p[2] - q[2]) * (p[0] + q[0]);
        nz += (p[0] - q[0]) * (p[1] + q[1]);
      }
      // vote: the loop normal should point AWAY from the inside corners that
      // are adjacent to this loop's segments on their faces
      let vote = 0;
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i] as number;
        const b = loop[(i + 1) % loop.length] as number;
        // find the segment (= face) connecting edge a to edge b
        const segs = edgeSegs[a] as number[];
        let f = -1;
        for (const s of segs) {
          if (segEdges[s * 2] === b || segEdges[s * 2 + 1] === b) {
            f = segFace[s] as number;
            break;
          }
        }
        if (f < 0) continue;
        const cycle = FACE_CORNERS[f] as readonly number[];
        let ix = 0;
        let iy = 0;
        let iz = 0;
        let ic = 0;
        for (let ci = 0; ci < 4; ci++) {
          const corner = cycle[ci] as number;
          if (!inside[corner]) continue;
          const [ea, eb] = (
            FACE_CORNER_EDGES[f] as readonly (readonly [number, number])[]
          )[ci] as readonly [number, number];
          if (ea === a || ea === b || eb === a || eb === b) {
            const c = CORNERS[corner] as readonly [number, number, number];
            ix += c[0];
            iy += c[1];
            iz += c[2];
            ic++;
          }
        }
        if (ic === 0) continue;
        const ma = EDGE_MID[a] as readonly [number, number, number];
        const mb = EDGE_MID[b] as readonly [number, number, number];
        vote +=
          nx * (ix / ic - (ma[0] + mb[0]) / 2) +
          ny * (iy / ic - (ma[1] + mb[1]) / 2) +
          nz * (iz / ic - (ma[2] + mb[2]) / 2);
      }
      if (vote > 0) loop.reverse(); // normal points into the solid — flip

      /* ---- fan-triangulate ---- */
      const ntris = loop.length - 2;
      if (ntris > MAX_TRIS_PER_CELL) {
        throw new Error(
          `marching-cubes: case ${mask.toString(2)} needs ${ntris} triangles (budget ${MAX_TRIS_PER_CELL})`,
        );
      }
      for (let i = 0; i < ntris; i++) {
        triTable[out++] = loop[0] as number;
        triTable[out++] = loop[i + 1] as number;
        triTable[out++] = loop[i + 2] as number;
        tris++;
      }
    }
    triCount[mask] = tris;
  }

  return { edgeTable, triTable, triCount };
}

/* ------------------------------ polygonizer ------------------------------ */

export interface McBuffers {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface McResult extends McBuffers {
  vertexCount: number;
  triCount: number;
}

let cachedTables: McTables | null = null;
export function getMcTables(): McTables {
  cachedTables ??= generateMcTables();
  return cachedTables;
}

/** reusable weld maps (worker + tests are single-threaded per call) */
let weldN = -1;
let weldX: Int32Array;
let weldY: Int32Array;
let weldZ: Int32Array;

function weldMaps(n: number): [Int32Array, Int32Array, Int32Array] {
  const s = n + 1;
  if (weldN !== n) {
    weldN = n;
    weldX = new Int32Array(n * s * s);
    weldY = new Int32Array(s * n * s);
    weldZ = new Int32Array(s * s * n);
  }
  weldX.fill(-1);
  weldY.fill(-1);
  weldZ.fill(-1);
  return [weldX, weldY, weldZ];
}

export interface PolygonizeOptions {
  /** cells per side; grid is (n+1)³ points */
  n: number;
  /** world coordinate of the (0,0,0) grid corner (domain is a cube) */
  origin: number;
  /** cell size in world units */
  h: number;
  iso: number;
  /** (n+1)³ field values, index x + s*(y + s*z), s = n+1 */
  field: Float32Array;
  tables?: McTables;
  /**
   * analytic field function, sampled by central differences for vertex
   * normals; when omitted, normals are left as +Y
   */
  fieldFn?: ((x: number, y: number, z: number) => number) | null;
  /** capacity buffers to reuse; replaced (and returned) when too small */
  out?: McBuffers | null;
}

/**
 * Polygonize a sampled scalar field into an indexed triangle mesh with
 * cross-cell welded vertices. Returns exact counts plus the buffers holding
 * the data (either the reused `out` buffers or freshly allocated ones).
 */
export function polygonizeField(opts: PolygonizeOptions): McResult {
  const { n, origin, h, iso, field } = opts;
  const tables = opts.tables ?? getMcTables();
  const { edgeTable, triTable, triCount } = tables;
  const s = n + 1;
  const [xmap, ymap, zmap] = weldMaps(n);

  const inside = (v: number): boolean => v > iso;

  /* ---- pass 1: count crossed edges (welded) and triangles ---- */
  let vertexCount = 0;
  // x-edges: (x,y,z)->(x+1,y,z), x in [0,n); map slot x + n*(y + s*z)
  for (let z = 0; z < s; z++) {
    for (let y = 0; y < s; y++) {
      const row = y * s + z * s * s; // field row: x + s*(y + s*z)
      const slot = n * (y + s * z);
      for (let x = 0; x < n; x++) {
        const a = field[row + x] as number;
        const b = field[row + x + 1] as number;
        if (inside(a) !== inside(b)) {
          xmap[slot + x] = vertexCount++;
        }
      }
    }
  }
  // y-edges
  for (let z = 0; z < s; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < s; x++) {
        const i = x + s * (y + s * z);
        const a = field[i] as number;
        const b = field[i + s] as number;
        if (inside(a) !== inside(b)) {
          ymap[y + n * (x + s * z)] = vertexCount++;
        }
      }
    }
  }
  // z-edges
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const i = x + s * (y + s * z);
        const a = field[i] as number;
        const b = field[i + s * s] as number;
        if (inside(a) !== inside(b)) {
          zmap[z + n * (y + s * x)] = vertexCount++;
        }
      }
    }
  }
  let triTotal = 0;
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const co = CORNERS[c] as readonly [number, number, number];
          const v = field[x + co[0] + s * (y + co[1] + s * (z + co[2]))] as number;
          if (inside(v)) mask |= 1 << c;
        }
        triTotal += triCount[mask] as number;
      }
    }
  }

  /* ---- buffers ---- */
  let { positions, normals, indices } = opts.out ?? {
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
  };
  if (positions.length < vertexCount * 3) {
    positions = new Float32Array(vertexCount * 3);
    normals = new Float32Array(vertexCount * 3);
  }
  if (indices.length < triTotal * 3) {
    indices = new Uint32Array(triTotal * 3);
  }

  /* ---- pass 2: emit welded vertices ---- */
  const fn = opts.fieldFn ?? null;
  const eps = Math.max(h * 0.5, 1e-5);
  const emit = (
    vi: number,
    ax: number,
    ay: number,
    az: number, // grid coords of edge start
    axis: 0 | 1 | 2,
    t: number,
  ): void => {
    let wx = origin + ax * h;
    let wy = origin + ay * h;
    let wz = origin + az * h;
    if (axis === 0) wx += t * h;
    else if (axis === 1) wy += t * h;
    else wz += t * h;
    const o = vi * 3;
    positions[o] = wx;
    positions[o + 1] = wy;
    positions[o + 2] = wz;
    if (fn !== null) {
      // central differences of the analytic field — not face normals
      const gx = fn(wx + eps, wy, wz) - fn(wx - eps, wy, wz);
      const gy = fn(wx, wy + eps, wz) - fn(wx, wy - eps, wz);
      const gz = fn(wx, wy, wz + eps) - fn(wx, wy, wz - eps);
      // outward = direction of decreasing field
      const inv = -1 / (Math.hypot(gx, gy, gz) || 1);
      normals[o] = gx * inv;
      normals[o + 1] = gy * inv;
      normals[o + 2] = gz * inv;
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  };

  const interp = (a: number, b: number): number => {
    const d = b - a;
    if (Math.abs(d) < 1e-12) return 0.5;
    return Math.min(1, Math.max(0, (iso - a) / d));
  };

  // walk crossed edges again in the same order to recover the weld indices
  // x-edges
  for (let z = 0; z < s; z++) {
    for (let y = 0; y < s; y++) {
      const row = y * s + z * s * s;
      const slot = n * (y + s * z);
      for (let x = 0; x < n; x++) {
        const vi = xmap[slot + x] as number;
        if (vi < 0) continue;
        const a = field[row + x] as number;
        const b = field[row + x + 1] as number;
        emit(vi, x, y, z, 0, interp(a, b));
      }
    }
  }
  // y-edges
  for (let z = 0; z < s; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < s; x++) {
        const vi = ymap[y + n * (x + s * z)] as number;
        if (vi < 0) continue;
        const i = x + s * (y + s * z);
        emit(vi, x, y, z, 1, interp(field[i] as number, field[i + s] as number));
      }
    }
  }
  // z-edges
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const vi = zmap[z + n * (y + s * x)] as number;
        if (vi < 0) continue;
        const i = x + s * (y + s * z);
        emit(vi, x, y, z, 2, interp(field[i] as number, field[i + s * s] as number));
      }
    }
  }

  /* ---- pass 3: weld triangle corners through the edge maps ---- */
  const vertOf = (x: number, y: number, z: number, edge: number): number => {
    const [ca, cb] = EDGE_CORNERS[edge] as readonly [number, number];
    const oa = CORNERS[ca] as readonly [number, number, number];
    const ob = CORNERS[cb] as readonly [number, number, number];
    const lo = [
      x + Math.min(oa[0], ob[0]),
      y + Math.min(oa[1], ob[1]),
      z + Math.min(oa[2], ob[2]),
    ] as const;
    if (oa[0] !== ob[0]) return xmap[lo[0] + n * (lo[1] + s * lo[2])] as number;
    if (oa[1] !== ob[1]) return ymap[lo[1] + n * (lo[0] + s * lo[2])] as number;
    return zmap[lo[2] + n * (lo[1] + s * lo[0])] as number;
  };

  let ti = 0;
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const co = CORNERS[c] as readonly [number, number, number];
          const v = field[x + co[0] + s * (y + co[1] + s * (z + co[2]))] as number;
          if (inside(v)) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        const base = mask * TRI_TABLE_STRIDE;
        for (let k = 0; k < TRI_TABLE_STRIDE; k += 3) {
          const e0 = triTable[base + k] as number;
          if (e0 < 0) break;
          const e1 = triTable[base + k + 1] as number;
          const e2 = triTable[base + k + 2] as number;
          indices[ti++] = vertOf(x, y, z, e0);
          indices[ti++] = vertOf(x, y, z, e1);
          indices[ti++] = vertOf(x, y, z, e2);
        }
      }
    }
  }

  return { positions, normals, indices, vertexCount, triCount: triTotal };
}

/* --------------------------- field helper (shared) ----------------------- */

/**
 * The metaball field: f(p) = Σ sign(r_i) · r_i² / |p − c_i|².
 * `balls` packs (x, y, z, signedRadius) per ball; negative radii carve.
 */
export function makeMetaballField(
  balls: Float32Array,
): (x: number, y: number, z: number) => number {
  const count = balls.length / 4;
  return (x, y, z) => {
    let f = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      const dx = x - (balls[o] as number);
      const dy = y - (balls[o + 1] as number);
      const dz = z - (balls[o + 2] as number);
      const r = balls[o + 3] as number;
      const w = r < 0 ? -r * r : r * r;
      f += w / Math.max(dx * dx + dy * dy + dz * dz, 1e-12);
    }
    return f;
  };
}
