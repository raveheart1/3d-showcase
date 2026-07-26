/**
 * Particle target-shape generator — the only CPU-side geometry source for the
 * GPGPU particles demo, run inside a WorkerPool worker. Produces `count` 3D
 * points packed as (x, y, z, 1) into a transferable Float32Array, uploaded
 * into an RGBA32F target texture by the main thread.
 *
 * Shapes:
 *   sphere    — lat-long mesh, area-weighted surface sampling
 *   torusKnot — p=3 q=7 tube mesh (parallel-transport frames), same sampling
 *   cube      — 12-triangle shell, same sampling
 *   lorenz    — RK4 trajectory of the σ=10 ρ=28 β=8/3 attractor
 *   helix     — double helix, uniform along the curve + small tube jitter
 *   text      — glyphs rasterized via OffscreenCanvas 2D, filled pixels
 *               sampled and extruded into a shallow slab
 *
 * Mesh sampling is area-weighted: a cumulative triangle-area table is binary
 * searched with a uniform random, then the triangle is barycentrically
 * sampled — small triangles get exactly their share of points. Everything is
 * deterministic per (shape, count, seed, text): mulberry32 via Rng only.
 * Output is recentered to its bounding-box center and scaled so the largest
 * half-extent is FIT_RADIUS, so morphs stay composed.
 */
import { Rng } from '../../core/rng';

export type ShapeKind = 'sphere' | 'torusKnot' | 'cube' | 'lorenz' | 'helix' | 'text';

export interface ShapeRequest {
  shape: ShapeKind;
  count: number;
  seed: number;
  text: string;
}

export type ShapeReply =
  | { ok: true; data: Float32Array }
  | { ok: false; error: string };

const FIT_RADIUS = 1.15;

interface Mesh {
  pos: Float32Array; // xyz per vertex
  idx: Uint32Array; // triangle indices
}

/* ------------------------------ mesh builders ---------------------------- */

function uvSphere(cols: number, rows: number, radius: number): Mesh {
  const verts: number[] = [];
  const idx: number[] = [];
  for (let y = 0; y <= rows; y++) {
    const v = y / rows;
    const phi = v * Math.PI;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    for (let x = 0; x <= cols; x++) {
      const u = x / cols;
      const theta = u * Math.PI * 2;
      verts.push(radius * sp * Math.cos(theta), radius * cp, radius * sp * Math.sin(theta));
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const a = y * (cols + 1) + x;
      const b = a + cols + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { pos: new Float32Array(verts), idx: new Uint32Array(idx) };
}

function cubeShell(half: number): Mesh {
  const h = half;
  // 8 corners, 12 triangles (outward winding is irrelevant for sampling)
  const pos = new Float32Array([
    -h, -h, -h, h, -h, -h, h, h, -h, -h, h, -h,
    -h, -h, h, h, -h, h, h, h, h, -h, h, h,
  ]);
  const idx = new Uint32Array([
    0, 2, 1, 0, 3, 2, // back
    4, 5, 6, 4, 6, 7, // front
    0, 1, 5, 0, 5, 4, // bottom
    2, 3, 7, 2, 7, 6, // top
    0, 4, 7, 0, 7, 3, // left
    1, 2, 6, 1, 6, 5, // right
  ]);
  return { pos, idx };
}

/** Torus knot (p, q) as a tube mesh with parallel-transport frames. */
function torusKnotMesh(
  p: number,
  q: number,
  segs: number,
  sides: number,
  tubeR: number,
  scale: number,
): Mesh {
  const curve = (t: number): [number, number, number] => {
    const r = 2 + Math.cos(q * t);
    return [scale * r * Math.cos(p * t), scale * r * Math.sin(p * t), scale * Math.sin(q * t)];
  };

  const centers: [number, number, number][] = [];
  for (let i = 0; i < segs; i++) centers.push(curve((i / segs) * Math.PI * 2));

  const tangents: [number, number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const prev = centers[(i - 1 + segs) % segs] as [number, number, number];
    const next = centers[(i + 1) % segs] as [number, number, number];
    const t: [number, number, number] = [next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]];
    const len = Math.hypot(t[0], t[1], t[2]) || 1;
    tangents.push([t[0] / len, t[1] / len, t[2] / len]);
  }

  // initial normal: any perpendicular of T_0
  const t0 = tangents[0] as [number, number, number];
  let n: [number, number, number] = [-t0[1], t0[0], 0];
  if (Math.hypot(n[0], n[1], n[2]) < 1e-6) n = [1, 0, 0];

  const verts: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < segs; i++) {
    const t = tangents[i] as [number, number, number];
    // parallel transport: strip the tangential component, renormalize
    const d = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
    n = [n[0] - t[0] * d, n[1] - t[1] * d, n[2] - t[2] * d];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    n = [n[0] / nl, n[1] / nl, n[2] / nl];
    const b: [number, number, number] = [
      t[1] * n[2] - t[2] * n[1],
      t[2] * n[0] - t[0] * n[2],
      t[0] * n[1] - t[1] * n[0],
    ];
    const c = centers[i] as [number, number, number];
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      verts.push(
        c[0] + tubeR * (ca * n[0] + sa * b[0]),
        c[1] + tubeR * (ca * n[1] + sa * b[1]),
        c[2] + tubeR * (ca * n[2] + sa * b[2]),
      );
    }
  }
  for (let i = 0; i < segs; i++) {
    const i2 = (i + 1) % segs;
    for (let j = 0; j < sides; j++) {
      const j2 = (j + 1) % sides;
      const a = i * sides + j;
      const b2 = i2 * sides + j;
      idx.push(a, b2, i * sides + j2, i * sides + j2, b2, i2 * sides + j2);
    }
  }
  return { pos: new Float32Array(verts), idx: new Uint32Array(idx) };
}

/** Area-weighted mesh surface sampling: cumulative area table + binary
 *  search on a uniform random, then barycentric sampling in the triangle. */
function sampleMesh(mesh: Mesh, count: number, rng: Rng, out: Float32Array): void {
  const { pos, idx } = mesh;
  const triCount = idx.length / 3;
  const cum = new Float64Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const a = (idx[t * 3] as number) * 3;
    const b = (idx[t * 3 + 1] as number) * 3;
    const c = (idx[t * 3 + 2] as number) * 3;
    const abx = (pos[b] as number) - (pos[a] as number);
    const aby = (pos[b + 1] as number) - (pos[a + 1] as number);
    const abz = (pos[b + 2] as number) - (pos[a + 2] as number);
    const acx = (pos[c] as number) - (pos[a] as number);
    const acy = (pos[c + 1] as number) - (pos[a + 1] as number);
    const acz = (pos[c + 2] as number) - (pos[a + 2] as number);
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    total += 0.5 * Math.hypot(cx, cy, cz);
    cum[t] = total;
  }

  for (let i = 0; i < count; i++) {
    const r = rng.next() * total;
    // first cumulative entry >= r
    let lo = 0;
    let hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((cum[mid] as number) < r) lo = mid + 1;
      else hi = mid;
    }
    const a = (idx[lo * 3] as number) * 3;
    const b = (idx[lo * 3 + 1] as number) * 3;
    const c = (idx[lo * 3 + 2] as number) * 3;
    let u = rng.next();
    let v = rng.next();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const ax = pos[a] as number;
    const ay = pos[a + 1] as number;
    const az = pos[a + 2] as number;
    const o = i * 4;
    out[o] = ax + u * ((pos[b] as number) - ax) + v * ((pos[c] as number) - ax);
    out[o + 1] = ay + u * ((pos[b + 1] as number) - ay) + v * ((pos[c + 1] as number) - ay);
    out[o + 2] = az + u * ((pos[b + 2] as number) - az) + v * ((pos[c + 2] as number) - az);
    out[o + 3] = 1;
  }
}

/* --------------------------------- curves -------------------------------- */

function lorenz(count: number, rng: Rng, out: Float32Array): void {
  const SIGMA = 10;
  const RHO = 28;
  const BETA = 8 / 3;
  const DT = 0.004;
  const WARMUP = 1500;

  const deriv = (x: number, y: number, z: number): [number, number, number] => [
    SIGMA * (y - x),
    x * (RHO - z) - y,
    x * y - BETA * z,
  ];

  let x = 0.4 + rng.signed() * 0.2;
  let y = 0.2;
  let z = 20;
  for (let i = 0; i < WARMUP + count; i++) {
    // classical RK4 — stays tight on the attractor for point sampling
    const [k1x, k1y, k1z] = deriv(x, y, z);
    const [k2x, k2y, k2z] = deriv(
      x + (DT / 2) * k1x,
      y + (DT / 2) * k1y,
      z + (DT / 2) * k1z,
    );
    const [k3x, k3y, k3z] = deriv(
      x + (DT / 2) * k2x,
      y + (DT / 2) * k2y,
      z + (DT / 2) * k2z,
    );
    const [k4x, k4y, k4z] = deriv(x + DT * k3x, y + DT * k3y, z + DT * k3z);
    x += (DT / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    y += (DT / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
    z += (DT / 6) * (k1z + 2 * k2z + 2 * k3z + k4z);
    if (i >= WARMUP) {
      const o = (i - WARMUP) * 4;
      // rotated so the iconic butterfly face (canonical x-z plane) faces the
      // default camera: old z (canonical up) -> +y, old y (view axis) -> -z.
      // slight per-point jitter so the attractor reads as wings, not a hairline
      const jx = rng.signed() * 0.5;
      const jy = rng.signed() * 0.5;
      const jz = rng.signed() * 0.5;
      out[o] = x + jx;
      out[o + 1] = z + jz;
      out[o + 2] = -y + jy;
      out[o + 3] = 1;
    }
  }
}

function helix(count: number, rng: Rng, out: Float32Array): void {
  const TURNS = 4.5;
  const RADIUS = 0.85;
  const HALF_HEIGHT = 1.05;
  for (let i = 0; i < count; i++) {
    const t = rng.next();
    const strand = rng.next() < 0.5 ? 0 : Math.PI;
    const angle = t * TURNS * Math.PI * 2 + strand;
    // triangular-distribution tube jitter, ~N(0, 0.03²)
    const jx = (rng.signed() + rng.signed()) * 0.03;
    const jy = (rng.signed() + rng.signed()) * 0.03;
    const jz = (rng.signed() + rng.signed()) * 0.03;
    const o = i * 4;
    out[o] = RADIUS * Math.cos(angle) + jx;
    out[o + 1] = -HALF_HEIGHT + 2 * HALF_HEIGHT * t + jy;
    out[o + 2] = RADIUS * Math.sin(angle) + jz;
    out[o + 3] = 1;
  }
}

/* ---------------------------------- text --------------------------------- */

/** Rasterize glyphs with OffscreenCanvas 2D and sample the filled pixels. */
function textShape(text: string, count: number, rng: Rng, out: Float32Array): void {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error('text shape: empty string');

  const W = 1024;
  const H = 384;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('text shape: no 2d context in worker');

  const family = "system-ui, 'Segoe UI', Arial, sans-serif";
  ctx.font = `800 100px ${family}`;
  const w100 = Math.max(1, ctx.measureText(trimmed).width);
  const px = Math.min(H * 0.74, ((W * 0.9) / w100) * 100);
  ctx.font = `800 ${px}px ${family}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(trimmed, W / 2, H / 2);

  const img = ctx.getImageData(0, 0, W, H).data;
  const filled: number[] = [];
  for (let p = 0; p < W * H; p++) {
    if ((img[p * 4 + 3] as number) > 110) filled.push(p);
  }
  if (filled.length === 0) throw new Error(`text shape: no filled pixels for "${trimmed}"`);

  const depth = (px / W) * 0.16; // shallow slab, proportional to glyph size
  for (let i = 0; i < count; i++) {
    const p = filled[Math.floor(rng.next() * filled.length)] as number;
    const gx = p % W;
    const gy = Math.floor(p / W);
    const o = i * 4;
    out[o] = ((gx + rng.next()) / W) * 2 - 1;
    out[o + 1] = 1 - ((gy + rng.next()) / H) * 2;
    out[o + 2] = rng.signed() * depth;
    out[o + 3] = 1;
  }
}

/* -------------------------------- generate ------------------------------- */

/** Recenter to the bounding-box center; scale the largest half-extent to FIT_RADIUS. */
function fit(out: Float32Array, count: number): void {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const x = out[o] as number;
    const y = out[o + 1] as number;
    const z = out[o + 2] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const half = Math.max(maxX - minX, maxY - minY, maxZ - minZ) / 2;
  const s = half > 1e-9 ? FIT_RADIUS / half : 1;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    out[o] = ((out[o] as number) - cx) * s;
    out[o + 1] = ((out[o + 1] as number) - cy) * s;
    out[o + 2] = ((out[o + 2] as number) - cz) * s;
  }
}

function generate(req: ShapeRequest): Float32Array {
  const count = Math.max(1, req.count | 0);
  const rng = new Rng(req.seed >>> 0);
  const out = new Float32Array(count * 4);
  switch (req.shape) {
    case 'sphere':
      sampleMesh(uvSphere(56, 40, 1), count, rng, out);
      break;
    case 'torusKnot':
      sampleMesh(torusKnotMesh(3, 7, 420, 10, 0.5, 0.38), count, rng, out);
      break;
    case 'cube':
      sampleMesh(cubeShell(0.92), count, rng, out);
      break;
    case 'lorenz':
      lorenz(count, rng, out);
      break;
    case 'helix':
      helix(count, rng, out);
      break;
    case 'text':
      textShape(req.text, count, rng, out);
      break;
  }
  fit(out, count);
  return out;
}

/* ------------------------------ worker glue ------------------------------ */

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ShapeRequest>) => void) | null;
  postMessage(message: ShapeReply, transfer: Transferable[]): void;
};

scope.onmessage = (e: MessageEvent<ShapeRequest>) => {
  try {
    const data = generate(e.data);
    scope.postMessage({ ok: true, data }, [data.buffer]);
  } catch (err) {
    scope.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
