/**
 * DEMO 5 terrain worker — one job per tile. Displaces a res×res grid with
 * the shared height field (src/demos/flight/heightfield.ts — the same code
 * the main thread uses for collision), computes normals by central
 * differences of the FIELD (so shared tile edges agree exactly), bakes a
 * low-poly palette into vertex colors, and hangs a skirt of vertical walls
 * below the tile boundary to hide cracks between LOD rings.
 *
 * Transferables: position/normal/color/index buffers move, not copy.
 */
import { createHeightField, fieldNormal, smoothstep, WATER_LEVEL } from './heightfield';

export interface TileRequest {
  kind: 'tile';
  seed: number;
  tx: number; // tile coordinate within its ring grid
  tz: number;
  ring: number; // LOD ring (0 = finest)
  res: number; // vertices per tile edge
  size: number; // tile edge length, meters
  skirtDepth: number; // meters the boundary walls drop
}

export interface TileReply {
  ok: true;
  kind: 'tile';
  tx: number;
  tz: number;
  ring: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

export type TerrainReply = TileReply | { ok: false; error: string };

/* ------------------------------- palette -------------------------------- */
/* linear-space HDR-ish colors; flat shading + ACES do the rest */

const SAND = [0.6, 0.53, 0.36] as const;
const GRASS_DRY = [0.42, 0.4, 0.17] as const;
const GRASS_LUSH = [0.16, 0.34, 0.11] as const;
const FOREST_FLOOR = [0.1, 0.24, 0.08] as const;
const ROCK = [0.36, 0.34, 0.32] as const;
const ROCK_HIGH = [0.44, 0.42, 0.4] as const;
const SNOW = [0.82, 0.86, 0.9] as const;
const SEABED = [0.24, 0.3, 0.24] as const;
const DEEP = [0.08, 0.14, 0.16] as const;

function mix3(
  out: Float32Array,
  o: number,
  a: readonly number[],
  b: readonly number[],
  t: number,
): void {
  out[o] = (a[0] as number) + ((b[0] as number) - (a[0] as number)) * t;
  out[o + 1] = (a[1] as number) + ((b[1] as number) - (a[1] as number)) * t;
  out[o + 2] = (a[2] as number) + ((b[2] as number) - (a[2] as number)) * t;
}

function vertexColor(
  h: number,
  ny: number,
  moist: number,
  colors: Float32Array,
  o: number,
): void {
  if (h < WATER_LEVEL + 0.6) {
    // shoreline sand -> seabed with depth
    const d = smoothstep(WATER_LEVEL + 0.4, WATER_LEVEL - 14, h);
    mix3(colors, o, SAND, SEABED, d);
    if (h < WATER_LEVEL - 14) {
      mix3(colors, o, SEABED, DEEP, smoothstep(WATER_LEVEL - 14, WATER_LEVEL - 60, h));
    }
    return;
  }
  // grass blend by moisture, darkened on forest floor
  mix3(colors, o, GRASS_DRY, GRASS_LUSH, moist);
  const forest = smoothstep(0.55, 0.75, moist) * smoothstep(500, 250, h);
  mix3(colors, o, [colors[o] as number, colors[o + 1] as number, colors[o + 2] as number], FOREST_FLOOR, forest);
  // rock on steep slopes and high ground
  const steep = smoothstep(0.82, 0.62, ny); // ny falls as slope rises
  mix3(colors, o, [colors[o] as number, colors[o + 1] as number, colors[o + 2] as number], ROCK, steep);
  const high = smoothstep(650, 1000, h);
  mix3(colors, o, [colors[o] as number, colors[o + 1] as number, colors[o + 2] as number], ROCK_HIGH, high * 0.8);
  // snow on high, gentler ground
  const snow = smoothstep(950, 1250, h) * smoothstep(0.55, 0.8, ny);
  mix3(colors, o, [colors[o] as number, colors[o + 1] as number, colors[o + 2] as number], SNOW, snow);
  // beach band right at the waterline
  const beach = smoothstep(WATER_LEVEL + 5, WATER_LEVEL + 0.8, h);
  mix3(colors, o, [colors[o] as number, colors[o + 1] as number, colors[o + 2] as number], SAND, beach);
}

/* ------------------------------ tile build ------------------------------ */

function generateTile(req: TileRequest): TileReply {
  const { seed, tx, tz, ring, res, size, skirtDepth } = req;
  const hf = createHeightField(seed);
  const gridCount = res * res;
  const skirtCount = 4 * res;
  const total = gridCount + skirtCount;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  const x0 = tx * size;
  const z0 = tz * size;
  const spacing = size / (res - 1);
  const eps = Math.max(0.75, spacing);

  for (let j = 0; j < res; j++) {
    const wz = z0 + j * spacing;
    for (let i = 0; i < res; i++) {
      const wx = x0 + i * spacing;
      const v = j * res + i;
      const o = v * 3;
      const h = hf.height(wx, wz);
      positions[o] = wx;
      positions[o + 1] = h;
      positions[o + 2] = wz;
      const n = fieldNormal(hf, wx, wz, eps);
      normals[o] = n.nx;
      normals[o + 1] = n.ny;
      normals[o + 2] = n.nz;
      vertexColor(h, n.ny, hf.moisture(wx, wz), colors, o);
    }
  }

  // skirts: duplicate each boundary edge dropped straight down
  for (let side = 0; side < 4; side++) {
    for (let k = 0; k < res; k++) {
      let i = 0;
      let j = 0;
      if (side === 0) { i = k; j = 0; }
      else if (side === 1) { i = k; j = res - 1; }
      else if (side === 2) { i = 0; j = k; }
      else { i = res - 1; j = k; }
      const src = (j * res + i) * 3;
      const dst = (gridCount + side * res + k) * 3;
      positions[dst] = positions[src] as number;
      positions[dst + 1] = (positions[src + 1] as number) - skirtDepth;
      positions[dst + 2] = positions[src + 2] as number;
      normals[dst] = normals[src] as number;
      normals[dst + 1] = normals[src + 1] as number;
      normals[dst + 2] = normals[src + 2] as number;
      colors[dst] = colors[src] as number;
      colors[dst + 1] = colors[src + 1] as number;
      colors[dst + 2] = colors[src + 2] as number;
    }
  }

  const quads = (res - 1) * (res - 1);
  const indices = new Uint32Array(quads * 6 + 4 * (res - 1) * 6);
  let o = 0;
  for (let j = 0; j < res - 1; j++) {
    for (let i = 0; i < res - 1; i++) {
      const a = j * res + i;
      const b = a + 1;
      const c = a + res;
      const d = c + 1;
      // +y-up winding (verified against the cross product)
      indices[o++] = a; indices[o++] = c; indices[o++] = d;
      indices[o++] = a; indices[o++] = d; indices[o++] = b;
    }
  }
  const sk = (side: number, k: number) => gridCount + side * res + k;
  for (let i = 0; i < res - 1; i++) {
    // side 0 (j=0, faces -z)
    let a = i; let b = i + 1;
    indices[o++] = a; indices[o++] = b; indices[o++] = sk(0, i + 1);
    indices[o++] = a; indices[o++] = sk(0, i + 1); indices[o++] = sk(0, i);
    // side 1 (j=max, faces +z)
    a = (res - 1) * res + i; b = a + 1;
    indices[o++] = a; indices[o++] = sk(1, i); indices[o++] = sk(1, i + 1);
    indices[o++] = a; indices[o++] = sk(1, i + 1); indices[o++] = b;
    // side 2 (i=0, faces -x)
    a = i * res; let c = a + res;
    indices[o++] = a; indices[o++] = sk(2, i + 1); indices[o++] = c;
    indices[o++] = a; indices[o++] = sk(2, i); indices[o++] = sk(2, i + 1);
    // side 3 (i=max, faces +x)
    a = i * res + (res - 1); c = a + res;
    indices[o++] = a; indices[o++] = c; indices[o++] = sk(3, i + 1);
    indices[o++] = a; indices[o++] = sk(3, i + 1); indices[o++] = sk(3, i);
  }

  return { ok: true, kind: 'tile', tx, tz, ring, positions, normals, colors, indices };
}

/* ------------------------------ worker glue ----------------------------- */

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<TileRequest>) => void) | null;
  postMessage(message: TerrainReply, transfer: Transferable[]): void;
};

scope.onmessage = (e: MessageEvent<TileRequest>) => {
  try {
    const r = generateTile(e.data);
    scope.postMessage(
      r,
      [r.positions.buffer, r.normals.buffer, r.colors.buffer, r.indices.buffer],
    );
  } catch (err) {
    scope.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
