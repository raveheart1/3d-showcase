/**
 * Planet terrain worker — the only CPU-side geometry source for DEMO 3.
 * Runs inside a WorkerPool; one job per cube-sphere face (six jobs per
 * planet), plus a city-lights job and an equirect elevation map for the
 * ocean's depth ramp.
 *
 * Cube-sphere: each face is an N×N grid on the cube, mapped to the sphere
 * with the tangent-adjusted mapping  x' = x*sqrt(1 - y²/2 - z²/3 + y²z²/3)
 * (per axis, NOT raw normalization) — near-uniform cell areas, no pole pinch.
 *
 * Normals are recomputed analytically: the same elevation field is evaluated
 * at ±ε along two tangent vectors (a deterministic function of the sphere
 * position, so shared edges agree across faces) and the displaced offsets are
 * crossed. Sphere normals are never reused; computeVertexNormals is never
 * called.
 *
 * Transferables: position/normal/color/biome buffers move, not copy.
 */
import { Rng } from '../../core/rng';
import { biomeColor, clamp01, createPlanetFields, smoothstep, ELEV_MAX } from './gen';

export interface FaceRequest {
  kind: 'face';
  face: number; // 0..5
  n: number; // vertices per face edge
  seed: number;
  eps: number; // tangent offset for analytic normals
  heightScale: number; // world displacement per unit elevation
}

export interface LightsRequest {
  kind: 'lights';
  seed: number;
  count: number;
  heightScale: number;
}

export interface ElevMapRequest {
  kind: 'elevmap';
  seed: number;
  width: number;
  height: number;
}

export type PlanetRequest = FaceRequest | LightsRequest | ElevMapRequest;

export interface FaceReply {
  ok: true;
  kind: 'face';
  face: number;
  n: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  biome: Float32Array; // (elevNorm, moisture, landMask) per vertex
}

export interface LightsReply {
  ok: true;
  kind: 'lights';
  positions: Float32Array;
  colors: Float32Array;
  count: number; // accepted points (<= requested)
}

export interface ElevMapReply {
  ok: true;
  kind: 'elevmap';
  data: Float32Array;
  width: number;
  height: number;
}

export type PlanetReply = FaceReply | LightsReply | ElevMapReply | { ok: false; error: string };

/* ------------------------------ cube-sphere ------------------------------ */

// face local frames: normal n, tangent U, tangent V; every U×V = n, so one
// winding order fits all faces (verified by construction)
const FACE_N = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;
const FACE_U = [
  [0, 0, -1],
  [0, 0, 1],
  [1, 0, 0],
  [1, 0, 0],
  [1, 0, 0],
  [-1, 0, 0],
] as const;
const FACE_V = [
  [0, 1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
  [0, 1, 0],
  [0, 1, 0],
] as const;

/**
 * Tangent-adjusted cube->sphere mapping (component-wise, NOT raw
 * normalization): the warp equalizes cell areas across the face, then the
 * final projection to unit length makes it an exact sphere — the warp alone
 * leaves face corners at r=1.22 (visibly cubic silhouette). Edge points map
 * identically on both neighboring faces, so seams stay closed.
 */
function cubeToSphere(x: number, y: number, z: number): [number, number, number] {
  const x2 = x * x;
  const y2 = y * y;
  const z2 = z * z;
  const sx = x * Math.sqrt(1 - y2 / 2 - z2 / 3 + (y2 * z2) / 3);
  const sy = y * Math.sqrt(1 - z2 / 2 - x2 / 3 + (z2 * x2) / 3);
  const sz = z * Math.sqrt(1 - x2 / 2 - y2 / 3 + (x2 * y2) / 3);
  const l = Math.hypot(sx, sy, sz) || 1;
  return [sx / l, sy / l, sz / l];
}

/**
 * Deterministic tangent basis at a unit-sphere point (function of p only, so
 * vertices shared by two faces get identical normals).
 */
function tangentBasis(p: [number, number, number]): {
  t1: [number, number, number];
  t2: [number, number, number];
} {
  // cross with the axis least aligned to p
  const ax = Math.abs(p[0]) < 0.9 ? 1 : 0;
  const ux = ax === 1 ? 1 : 0;
  const uy = ax === 1 ? 0 : 1;
  // t1 = normalize(p × u)
  let tx = p[1] * 0 - p[2] * uy;
  let ty = p[2] * ux - p[0] * 0;
  let tz = p[0] * uy - p[1] * ux;
  const tl = Math.hypot(tx, ty, tz) || 1;
  tx /= tl;
  ty /= tl;
  tz /= tl;
  // t2 = p × t1
  const t2: [number, number, number] = [
    p[1] * tz - p[2] * ty,
    p[2] * tx - p[0] * tz,
    p[0] * ty - p[1] * tx,
  ];
  return { t1: [tx, ty, tz], t2 };
}

function generateFace(req: FaceRequest): FaceReply {
  const { face, n, seed, eps, heightScale } = req;
  const fields = createPlanetFields(seed);
  const fn = (FACE_N[face] ?? FACE_N[0]) as readonly number[];
  const fu = (FACE_U[face] ?? FACE_U[0]) as readonly number[];
  const fv = (FACE_V[face] ?? FACE_V[0]) as readonly number[];

  const count = n * n;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const biome = new Float32Array(count * 3);

  for (let j = 0; j < n; j++) {
    const v = (j / (n - 1)) * 2 - 1;
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1)) * 2 - 1;
      const cx = (fn[0] as number) + u * (fu[0] as number) + v * (fv[0] as number);
      const cy = (fn[1] as number) + u * (fu[1] as number) + v * (fv[1] as number);
      const cz = (fn[2] as number) + u * (fu[2] as number) + v * (fv[2] as number);
      const p = cubeToSphere(cx, cy, cz);
      const idx = (j * n + i) * 3;

      const h = fields.elevation(p[0], p[1], p[2]);
      const r = 1 + h * heightScale;
      positions[idx] = p[0] * r;
      positions[idx + 1] = p[1] * r;
      positions[idx + 2] = p[2] * r;

      // analytic normal: displaced offsets along two tangents, crossed
      const { t1, t2 } = tangentBasis(p);
      const p1a = unit(p[0] + eps * t1[0], p[1] + eps * t1[1], p[2] + eps * t1[2]);
      const p1b = unit(p[0] - eps * t1[0], p[1] - eps * t1[1], p[2] - eps * t1[2]);
      const p2a = unit(p[0] + eps * t2[0], p[1] + eps * t2[1], p[2] + eps * t2[2]);
      const p2b = unit(p[0] - eps * t2[0], p[1] - eps * t2[1], p[2] - eps * t2[2]);
      const h1a = fields.elevation(p1a[0], p1a[1], p1a[2]);
      const h1b = fields.elevation(p1b[0], p1b[1], p1b[2]);
      const h2a = fields.elevation(p2a[0], p2a[1], p2a[2]);
      const h2b = fields.elevation(p2b[0], p2b[1], p2b[2]);
      const d1 = scaled(p1a, 1 + h1a * heightScale, p1b, 1 + h1b * heightScale);
      const d2 = scaled(p2a, 1 + h2a * heightScale, p2b, 1 + h2b * heightScale);
      let nx = d1[1] * d2[2] - d1[2] * d2[1];
      let ny = d1[2] * d2[0] - d1[0] * d2[2];
      let nz = d1[0] * d2[1] - d1[1] * d2[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      if (nx * p[0] + ny * p[1] + nz * p[2] < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      normals[idx] = nx;
      normals[idx + 1] = ny;
      normals[idx + 2] = nz;

      const m = fields.moisture(p[0], p[1], p[2]);
      biomeColor(h, m, Math.abs(p[1]), colors, idx);
      biome[idx] = Math.max(-1, Math.min(1, h / ELEV_MAX));
      biome[idx + 1] = m;
      biome[idx + 2] = smoothstep(0.0, 0.006, h); // land mask
    }
  }

  return { ok: true, kind: 'face', face, n, positions, normals, colors, biome };
}

function unit(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** difference of two radially-scaled unit vectors */
function scaled(
  a: [number, number, number],
  ra: number,
  b: [number, number, number],
  rb: number,
): [number, number, number] {
  return [a[0] * ra - b[0] * rb, a[1] * ra - b[1] * rb, a[2] * ra - b[2] * rb];
}

/* ------------------------------- city lights ----------------------------- */

function generateLights(req: LightsRequest): LightsReply {
  const fields = createPlanetFields(req.seed);
  const rng = new Rng((req.seed ^ 0x51ed27b1) >>> 0);
  const positions = new Float32Array(req.count * 3);
  const colors = new Float32Array(req.count * 3);
  const eps = 0.004;
  let accepted = 0;
  let attempts = 0;
  const maxAttempts = req.count * 60;

  while (accepted < req.count && attempts < maxAttempts) {
    attempts++;
    // uniform direction on the sphere
    const z = rng.signed();
    const a = rng.next() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    const px = s * Math.cos(a);
    const py = z;
    const pz = s * Math.sin(a);

    const h = fields.elevation(px, py, pz);
    if (h < 0.002 || h > 0.14) continue; // low-altitude land only

    // coastline bias: sample the elevation gradient along two tangents
    const { t1, t2 } = tangentBasis([px, py, pz]);
    const gx =
      (fields.elevation(px + eps * t1[0], py + eps * t1[1], pz + eps * t1[2]) -
        fields.elevation(px - eps * t1[0], py - eps * t1[1], pz - eps * t1[2])) /
      (2 * eps);
    const gz =
      (fields.elevation(px + eps * t2[0], py + eps * t2[1], pz + eps * t2[2]) -
        fields.elevation(px - eps * t2[0], py - eps * t2[1], pz - eps * t2[2])) /
      (2 * eps);
    const grad = Math.hypot(gx, gz);
    const coastal = smoothstep(0.5, 6, grad); // steep shorelines attract people

    // population clusters: mid-frequency FBM field on the sphere
    const pop = clamp01(
      0.5 +
        0.5 *
          (fields.moisture(px * 1.7 + 3.1, py * 1.7 - 5.7, pz * 1.7 + 9.4) * 2 - 1),
    );
    const density = pop * (0.25 + 0.75 * coastal) * (1 - smoothstep(0.06, 0.14, h));
    if (rng.next() > density * density) continue;

    const o = accepted * 3;
    const r = 1 + h * req.heightScale + 0.0016;
    positions[o] = px * r;
    positions[o + 1] = py * r;
    positions[o + 2] = pz * r;
    // amber with a drift toward white for the biggest cities; brighter = bigger
    const big = pop * pop;
    const lum = 0.35 + 0.65 * pop;
    colors[o] = 1.0 * lum;
    colors[o + 1] = (0.55 + 0.35 * big) * lum;
    colors[o + 2] = (0.25 + 0.55 * big) * lum;
    accepted++;
  }

  return {
    ok: true,
    kind: 'lights',
    positions: positions.slice(0, accepted * 3),
    colors: colors.slice(0, accepted * 3),
    count: accepted,
  };
}

/* ------------------------------ elevation map ---------------------------- */

function generateElevMap(req: ElevMapRequest): ElevMapReply {
  const fields = createPlanetFields(req.seed);
  const { width, height } = req;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const lat = (y / (height - 1)) * Math.PI - Math.PI / 2; // -90..90
    const clat = Math.cos(lat);
    const slat = Math.sin(lat);
    for (let x = 0; x < width; x++) {
      const lon = (x / width) * Math.PI * 2 - Math.PI; // -180..180
      const px = clat * Math.cos(lon);
      const py = slat;
      const pz = clat * Math.sin(lon);
      data[y * width + x] = fields.elevation(px, py, pz);
    }
  }
  return { ok: true, kind: 'elevmap', data, width, height };
}

/* ------------------------------ worker glue ------------------------------ */

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<PlanetRequest>) => void) | null;
  postMessage(message: PlanetReply, transfer: Transferable[]): void;
};

scope.onmessage = (e: MessageEvent<PlanetRequest>) => {
  try {
    const req = e.data;
    if (req.kind === 'face') {
      const r = generateFace(req);
      scope.postMessage(
        r,
        [r.positions.buffer, r.normals.buffer, r.colors.buffer, r.biome.buffer],
      );
    } else if (req.kind === 'lights') {
      const r = generateLights(req);
      scope.postMessage(r, [r.positions.buffer, r.colors.buffer]);
    } else {
      const r = generateElevMap(req);
      scope.postMessage(r, [r.data.buffer]);
    }
  } catch (err) {
    scope.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
