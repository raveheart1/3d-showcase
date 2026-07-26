/**
 * 3D Voronoi decomposition of a box slab — DEMO 6 fracture.
 *
 * Each cell starts as the full slab (a convex polyhedron) and is clipped by
 * the perpendicular-bisector half-space against every other seed: keep the
 * side `n·x <= d` where n = normalize(pj - pi), d = n·midpoint(pi, pj).
 * Clipping a convex polyhedron by a half-space keeps it convex, so every
 * cell is convex and gets a convex-hull collider. Cells are more robust
 * than breakable joints: nothing can separate until we say so, and the
 * geometry is watertight by construction.
 *
 * Pure TS (no three.js, no Rapier) so the unit tests exercise it directly.
 */
import type { Rng } from '../../core/rng';

export interface FractureCell {
  /** centroid in slab-local coordinates (slab centered on its own origin) */
  cx: number;
  cy: number;
  cz: number;
  volume: number;
  /** unique vertices relative to the centroid, flat xyz — hull collider input */
  hull: Float32Array;
  /** non-indexed triangle soup relative to the centroid, flat xyz */
  triangles: Float32Array;
}

interface Poly {
  verts: number[][]; // [x, y, z]
  faces: number[][]; // index loops, CCW seen from outside
}

const EPS = 1e-9;

function cross(a: number[], b: number[]): [number, number, number] {
  return [
    (a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
    (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
    (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
  ];
}

function dot(a: number[], b: number[]): number {
  return (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
}

function sub(a: number[], b: number[]): [number, number, number] {
  return [(a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0)];
}

function makeBox(hx: number, hy: number, hz: number): Poly {
  const verts = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  // winding is fixed up by orientOutward() below, so order here just needs
  // to pair the right vertices per face
  const faces = [
    [0, 1, 2, 3], // -z
    [5, 4, 7, 6], // +z
    [4, 0, 3, 7], // -x
    [1, 5, 6, 2], // +x
    [4, 5, 1, 0], // -y
    [3, 2, 6, 7], // +y
  ];
  const poly: Poly = { verts, faces };
  orientOutward(poly);
  return poly;
}

/** Newell normal of a face; flips loops whose normal points inward. */
function orientOutward(poly: Poly): void {
  // polyhedron center (average of vertices — exact for a convex poly)
  const c = [0, 0, 0];
  for (const v of poly.verts) {
    c[0] = (c[0] ?? 0) + (v[0] ?? 0);
    c[1] = (c[1] ?? 0) + (v[1] ?? 0);
    c[2] = (c[2] ?? 0) + (v[2] ?? 0);
  }
  c[0] = (c[0] ?? 0) / poly.verts.length;
  c[1] = (c[1] ?? 0) / poly.verts.length;
  c[2] = (c[2] ?? 0) / poly.verts.length;

  for (let f = 0; f < poly.faces.length; f++) {
    const face = poly.faces[f] as number[];
    const n = [0, 0, 0];
    for (let i = 0; i < face.length; i++) {
      const a = poly.verts[face[i] as number] as number[];
      const b = poly.verts[face[(i + 1) % face.length] as number] as number[];
      n[0] = (n[0] ?? 0) + ((a[1] ?? 0) - (b[1] ?? 0)) * ((a[2] ?? 0) + (b[2] ?? 0));
      n[1] = (n[1] ?? 0) + ((a[2] ?? 0) - (b[2] ?? 0)) * ((a[0] ?? 0) + (b[0] ?? 0));
      n[2] = (n[2] ?? 0) + ((a[0] ?? 0) - (b[0] ?? 0)) * ((a[1] ?? 0) + (b[1] ?? 0));
    }
    const fc = poly.verts[face[0] as number] as number[];
    if (dot(n, sub(fc, c)) < 0) face.reverse();
  }
}

/**
 * Clip a convex polyhedron by the half-space n·x <= d (n unit).
 * Returns null when the polyhedron lies entirely outside.
 */
function clipByPlane(poly: Poly, nx: number, ny: number, nz: number, d: number): Poly | null {
  const n = [nx, ny, nz];
  const verts = poly.verts;
  const outVerts: number[][] = [];
  const outFaces: number[][] = [];
  const capKeys = new Map<string, number>();
  const capIdx: number[] = [];

  const pushVert = (p: number[]): number => {
    outVerts.push(p);
    return outVerts.length - 1;
  };

  const capVert = (p: number[]): number => {
    const key =
      `${Math.round((p[0] ?? 0) * 1e5)},${Math.round((p[1] ?? 0) * 1e5)},` +
      `${Math.round((p[2] ?? 0) * 1e5)}`;
    const existing = capKeys.get(key);
    if (existing !== undefined) return existing;
    const idx = pushVert(p);
    capKeys.set(key, idx);
    capIdx.push(idx);
    return idx;
  };

  let anyInside = false;
  for (const face of poly.faces) {
    const out: number[] = [];
    const len = face.length;
    for (let i = 0; i < len; i++) {
      const a = verts[face[i] as number] as number[];
      const b = verts[face[(i + 1) % len] as number] as number[];
      const da = dot(n, a) - d;
      const db = dot(n, b) - d;
      const ina = da <= EPS;
      const inb = db <= EPS;
      if (ina) out.push(pushVert([(a[0] ?? 0), (a[1] ?? 0), (a[2] ?? 0)]));
      if (ina !== inb) {
        const t = da / (da - db);
        const p = [
          (a[0] ?? 0) + t * ((b[0] ?? 0) - (a[0] ?? 0)),
          (a[1] ?? 0) + t * ((b[1] ?? 0) - (a[1] ?? 0)),
          (a[2] ?? 0) + t * ((b[2] ?? 0) - (a[2] ?? 0)),
        ];
        out.push(capVert(p));
      }
    }
    if (out.length >= 3) {
      const loop = dedupeLoop(out);
      if (loop.length >= 3) outFaces.push(loop);
    }
    if (out.length > 0) anyInside = true;
  }

  if (!anyInside && outFaces.length === 0) return null;

  // cap: sort the crossing polygon CCW around +n
  if (capIdx.length >= 3) {
    const c = [0, 0, 0];
    for (const idx of capIdx) {
      const v = outVerts[idx] as number[];
      c[0] = (c[0] ?? 0) + (v[0] ?? 0);
      c[1] = (c[1] ?? 0) + (v[1] ?? 0);
      c[2] = (c[2] ?? 0) + (v[2] ?? 0);
    }
    c[0] = (c[0] ?? 0) / capIdx.length;
    c[1] = (c[1] ?? 0) / capIdx.length;
    c[2] = (c[2] ?? 0) / capIdx.length;
    // orthonormal basis (u, v) of the plane; u from the least-aligned axis
    const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u0 = cross(n, ax);
    const ul = Math.hypot(u0[0], u0[1], u0[2]) || 1;
    const u = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
    const v = cross(n, u);
    capIdx.sort((ia, ib) => {
      const pa = sub(outVerts[ia] as number[], c);
      const pb = sub(outVerts[ib] as number[], c);
      return Math.atan2(dot(pa, v), dot(pa, u)) - Math.atan2(dot(pb, v), dot(pb, u));
    });
    outFaces.push(capIdx);
  }

  const out: Poly = { verts: outVerts, faces: outFaces };
  return out;
}

/** Drop consecutive duplicates produced by corner-grazing clips. */
function dedupeLoop(loop: number[]): number[] {
  const out: number[] = [];
  for (const idx of loop) {
    if (out.length === 0 || out[out.length - 1] !== idx) out.push(idx);
  }
  if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
  return out;
}

/** Signed volume + centroid from outward-oriented faces (tetra fan at origin). */
function measure(poly: Poly): { volume: number; c: [number, number, number] } {
  let volume = 0;
  const c = [0, 0, 0];
  for (const face of poly.faces) {
    const a0 = poly.verts[face[0] as number] as number[];
    for (let i = 1; i + 1 < face.length; i++) {
      const b = poly.verts[face[i] as number] as number[];
      const d = poly.verts[face[i + 1] as number] as number[];
      const v = dot(a0, cross(b, d)) / 6;
      volume += v;
      c[0] = (c[0] ?? 0) + (v * ((a0[0] ?? 0) + (b[0] ?? 0) + (d[0] ?? 0))) / 4;
      c[1] = (c[1] ?? 0) + (v * ((a0[1] ?? 0) + (b[1] ?? 0) + (d[1] ?? 0))) / 4;
      c[2] = (c[2] ?? 0) + (v * ((a0[2] ?? 0) + (b[2] ?? 0) + (d[2] ?? 0))) / 4;
    }
  }
  if (Math.abs(volume) > EPS) {
    c[0] = (c[0] ?? 0) / volume;
    c[1] = (c[1] ?? 0) / volume;
    c[2] = (c[2] ?? 0) / volume;
  }
  return { volume, c: [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0] };
}

function finalize(poly: Poly): FractureCell | null {
  let m = measure(poly);
  if (m.volume < 0) {
    // winding slipped somewhere (cap orientation) — flip and re-measure
    for (const face of poly.faces) face.reverse();
    m = measure(poly);
  }
  if (m.volume < EPS) return null;
  const [cx, cy, cz] = m.c;

  // dedupe vertices for the hull
  const keys = new Map<string, number>();
  const hull: number[] = [];
  for (const v of poly.verts) {
    const key = `${Math.round((v[0] ?? 0) * 1e5)},${Math.round((v[1] ?? 0) * 1e5)},${Math.round((v[2] ?? 0) * 1e5)}`;
    if (keys.has(key)) continue;
    keys.set(key, hull.length / 3);
    hull.push((v[0] ?? 0) - cx, (v[1] ?? 0) - cy, (v[2] ?? 0) - cz);
  }
  if (keys.size < 4) return null;

  const tris: number[] = [];
  for (const face of poly.faces) {
    const a0 = poly.verts[face[0] as number] as number[];
    for (let i = 1; i + 1 < face.length; i++) {
      const b = poly.verts[face[i] as number] as number[];
      const d = poly.verts[face[i + 1] as number] as number[];
      for (const p of [a0, b, d]) {
        tris.push((p[0] ?? 0) - cx, (p[1] ?? 0) - cy, (p[2] ?? 0) - cz);
      }
    }
  }

  return {
    cx,
    cy,
    cz,
    volume: m.volume,
    hull: new Float32Array(hull),
    triangles: new Float32Array(tris),
  };
}

/**
 * Decompose a width×height×depth slab (centered on the origin) into
 * `count` Voronoi cells. `count` is a target: duplicate-seed degenerates
 * are dropped, so the result may be a few cells short.
 */
export function fractureSlab(
  width: number,
  height: number,
  depth: number,
  count: number,
  rng: Rng,
): FractureCell[] {
  const seeds: [number, number, number][] = [];
  const charSize = Math.cbrt((width * height * depth) / count);
  const inset = charSize * 0.35;
  for (let i = 0; i < count; i++) {
    seeds.push([
      rng.range(-width / 2 + inset, width / 2 - inset),
      rng.range(-height / 2 + inset, height / 2 - inset),
      rng.range(-depth / 2 + inset, depth / 2 - inset),
    ]);
  }

  const cells: FractureCell[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const pi = seeds[i] as [number, number, number];
    let poly: Poly | null = makeBox(width / 2, height / 2, depth / 2);
    for (let j = 0; j < seeds.length && poly !== null; j++) {
      if (j === i) continue;
      const pj = seeds[j] as [number, number, number];
      const n = sub(pj, pi);
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len < 1e-6) continue;
      const nx = n[0] / len;
      const ny = n[1] / len;
      const nz = n[2] / len;
      const mid: [number, number, number] = [
        (pi[0] + pj[0]) / 2,
        (pi[1] + pj[1]) / 2,
        (pi[2] + pj[2]) / 2,
      ];
      const d = nx * mid[0] + ny * mid[1] + nz * mid[2];
      poly = clipByPlane(poly, nx, ny, nz, d);
    }
    if (poly === null) continue;
    const cell = finalize(poly);
    if (cell !== null) cells.push(cell);
  }
  return cells;
}
