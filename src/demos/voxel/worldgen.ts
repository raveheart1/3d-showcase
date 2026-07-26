/**
 * Voxel world generation — deterministic function of (seed, chunk coords).
 * No Math.random, no mutable global state; same seed => byte-identical world.
 *
 * Column-based: a 2D FBM heightmap (+ ridged mountains masked by a
 * low-frequency field) decides the surface height per column; a 3D simplex
 * field carves caves where it exceeds 0.6; water fills to sea level; ore
 * veins come from a third 3D noise with depth-banded thresholds; trees are
 * placed by hashing the column coords against a density threshold.
 *
 * Trees can overhang chunk borders by 2 blocks, so generate() considers tree
 * columns in an expanded 36×36 footprint and writes only cells inside the
 * requested chunk — every chunk stays independently generatable.
 */
import { fbm2, fbm3, ridged2, simplex2, simplex3, type NoiseFn2, type NoiseFn3 } from '../../shared/noise';
import { Block, CHUNK, SEA_LEVEL, WORLD_HEIGHT } from './blocks';

export const chunkIndex = (lx: number, ly: number, lz: number): number =>
  lx + CHUNK * (ly + CHUNK * lz);

/** murmur-style integer avalanche over (x, z, seed) — tree placement hash */
function columnHash(x: number, z: number, seed: number): number {
  let h =
    Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const SNOW_LINE = 62;
const CAVE_THRESHOLD = 0.6;
const TREE_DENSITY = 0.0075; // fraction of grass columns carrying a tree
const TREE_REACH = 2; // horizontal overhang of the leaf canopy
const TRUNK_MIN = 4;
const TRUNK_SPAN = 3;

export interface WorldFields {
  /** continuous surface height (blocks) at world column (x, z) */
  heightAt(x: number, z: number): number;
  /** floor(heightAt), clamped to the world vertical range */
  groundAt(x: number, z: number): number;
  /** fill `out` (32³, chunkIndex layout) with the chunk's generated blocks */
  generate(cx: number, cy: number, cz: number, out: Uint8Array): void;
}

export function createWorld(seed: number): WorldFields {
  const s = seed | 0;
  const nHeight: NoiseFn2 = simplex2(s ^ 0x1a2b3c4d);
  const nCave: NoiseFn3 = simplex3(s ^ 0x4d5e6f70);
  const nOre: NoiseFn3 = simplex3(s ^ 0x77889900);

  function heightAt(x: number, z: number): number {
    const base = fbm2(nHeight, x * 0.0055, z * 0.0055, 4);
    const ridge = ridged2(nHeight, x * 0.0021 + 31.7, z * 0.0021 - 17.3, 3);
    const mask = smoothstep(
      0.55,
      0.85,
      fbm2(nHeight, x * 0.0013 + 91.2, z * 0.0013 - 45.8, 2) * 0.5 + 0.5,
    );
    return 42 + base * 16 + ridge * ridge * 26 * mask;
  }

  function groundAt(x: number, z: number): number {
    return Math.min(WORLD_HEIGHT - 1, Math.max(0, Math.floor(heightAt(x, z))));
  }

  /** true if this column grows a tree (grass columns only, checked by caller) */
  function treeAt(x: number, z: number): number {
    const h = columnHash(x, z, s);
    return (h & 0xffff) / 65536 < TREE_DENSITY ? h : 0;
  }

  function generate(cx: number, cy: number, cz: number, out: Uint8Array): void {
    out.fill(Block.Air);
    const x0 = cx * CHUNK;
    const y0 = cy * CHUNK;
    const z0 = cz * CHUNK;

    /* ---- terrain columns: heightmap fill, ores, caves, water ---- */
    for (let lz = 0; lz < CHUNK; lz++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const wx = x0 + lx;
        const wz = z0 + lz;
        const gh = groundAt(wx, wz);
        const snowy = gh >= SNOW_LINE;
        const beach = gh <= SEA_LEVEL + 1;
        for (let ly = 0; ly < CHUNK; ly++) {
          const wy = y0 + ly;
          let id: number = Block.Air;
          if (wy <= gh) {
            const depth = gh - wy;
            if (depth === 0) {
              id = snowy ? Block.Snow : beach ? Block.Sand : Block.Grass;
            } else if (depth <= 3) {
              id = beach ? Block.Sand : Block.Dirt;
            } else {
              id = Block.Stone;
              // ore veins: depth-banded thresholds on a third 3D noise
              const ore = fbm3(nOre, wx * 0.09, wy * 0.09, wz * 0.09, 2);
              if (wy < 16 && ore > 0.66) id = Block.GoldOre;
              else if (wy < 36 && ore > 0.62) id = Block.IronOre;
              else if (wy < 64 && ore > 0.6) id = Block.CoalOre;
            }
            // caves: carve below the surface skin, never the bottom two layers
            if (id !== Block.Air && wy >= 2 && wy < gh - 1) {
              const cave = fbm3(nCave, wx * 0.045, wy * 0.062, wz * 0.045, 3);
              if (cave > CAVE_THRESHOLD) id = Block.Air;
            }
          } else if (wy <= SEA_LEVEL) {
            id = Block.Water;
          }
          if (id !== Block.Air) out[chunkIndex(lx, ly, lz)] = id;
        }
      }
    }

    /* ---- trees: expanded footprint so canopies cross chunk borders ---- */
    for (let tz = -TREE_REACH; tz < CHUNK + TREE_REACH; tz++) {
      for (let tx = -TREE_REACH; tx < CHUNK + TREE_REACH; tx++) {
        const wx = x0 + tx;
        const wz = z0 + tz;
        const gh = groundAt(wx, wz);
        // grass columns only (no beach/snow/ocean trees)
        if (gh <= SEA_LEVEL + 1 || gh >= SNOW_LINE) continue;
        const hash = treeAt(wx, wz);
        if (hash === 0) continue;
        const trunkH = TRUNK_MIN + ((hash >>> 16) % TRUNK_SPAN);
        const baseY = gh + 1;
        const topY = gh + trunkH;
        // skip trees entirely outside this chunk's vertical span
        if (topY + 1 < y0 || baseY - 2 >= y0 + CHUNK) continue;
        const leafRng = (dx: number, dy: number, dz: number): number =>
          ((columnHash(wx * 3 + dx * 7 + dy * 13, wz * 5 + dz * 11 + dy, s) >>> 8) & 0xff) / 255;

        for (let wy = baseY; wy <= topY; wy++) {
          const ly = wy - y0;
          if (ly < 0 || ly >= CHUNK) continue;
          if (tx >= 0 && tx < CHUNK && tz >= 0 && tz < CHUNK) {
            out[chunkIndex(tx, ly, tz)] = Block.Wood;
          }
        }
        // canopy: two wide layers under the tip, two narrow ones above
        for (let dy = trunkH - 2; dy <= trunkH + 1; dy++) {
          const wy = gh + dy;
          const ly = wy - y0;
          if (ly < 0 || ly >= CHUNK) continue;
          const wide = dy <= trunkH - 1;
          const r = wide ? 2 : 1;
          for (let dx = -r; dx <= r; dx++) {
            for (let dz = -r; dz <= r; dz++) {
              if (dx === 0 && dz === 0 && dy <= trunkH) continue; // trunk cell
              const lx = tx + dx;
              const lz = tz + dz;
              if (lx < 0 || lx >= CHUNK || lz < 0 || lz >= CHUNK) continue;
              // trim wide-layer corners for a rounder crown
              if (wide && Math.abs(dx) === 2 && Math.abs(dz) === 2 && leafRng(dx, dy, dz) < 0.7) {
                continue;
              }
              const i = chunkIndex(lx, ly, lz);
              if (out[i] === Block.Air) out[i] = Block.Leaves;
            }
          }
        }
      }
    }
  }

  return { heightAt, groundAt, generate };
}
