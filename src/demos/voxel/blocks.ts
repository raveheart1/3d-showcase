/**
 * Block registry — the 14 block types, their flags and per-face atlas tiles.
 * Pure data + tiny lookup tables; imported by worldgen, the mesher (worker)
 * and the main thread. Flag tables are flat Uint8Arrays indexed by block id
 * so the mesher's hot loops avoid property lookups.
 *
 * Face rule: grass/snow/wood have distinct top / side / bottom tiles; every
 * other block uses `side` everywhere.
 */
import { TILE } from './tiles';

export const CHUNK = 32;
/** chunks are stacked 4 high: world y spans [0, 128) */
export const WORLD_CHUNKS_Y = 4;
export const WORLD_HEIGHT = CHUNK * WORLD_CHUNKS_Y;
export const SEA_LEVEL = 38;

export const Block = {
  Air: 0,
  Grass: 1,
  Dirt: 2,
  Stone: 3,
  Sand: 4,
  Water: 5,
  Wood: 6,
  Leaves: 7,
  Glass: 8,
  CoalOre: 9,
  IronOre: 10,
  GoldOre: 11,
  Snow: 12,
  Planks: 13,
} as const;

export const BLOCK_COUNT = 14;

export interface BlockDef {
  readonly name: string;
  /** participates in player collision */
  readonly solid: boolean;
  /** fully occludes neighbors, casts baked AO, renders in the opaque pass */
  readonly opaque: boolean;
  /** liquid: no collision, replaced when placing, swim physics */
  readonly liquid: boolean;
  /** glows through the dark (ores) */
  readonly emissive: boolean;
  /** seconds of hold-to-break */
  readonly hardness: number;
  readonly tiles: { readonly top: number; readonly side: number; readonly bottom: number };
}

const D = (def: Partial<BlockDef> & Pick<BlockDef, 'name' | 'tiles'>): BlockDef => ({
  solid: true,
  opaque: true,
  liquid: false,
  emissive: false,
  hardness: 0.6,
  ...def,
});

export const BLOCKS: readonly BlockDef[] = [
  D({ name: 'air', solid: false, opaque: false, hardness: 0, tiles: { top: 0, side: 0, bottom: 0 } }),
  D({ name: 'grass', hardness: 0.35, tiles: { top: TILE.grassTop, side: TILE.grassSide, bottom: TILE.dirt } }),
  D({ name: 'dirt', hardness: 0.3, tiles: { top: TILE.dirt, side: TILE.dirt, bottom: TILE.dirt } }),
  D({ name: 'stone', hardness: 0.9, tiles: { top: TILE.stone, side: TILE.stone, bottom: TILE.stone } }),
  D({ name: 'sand', hardness: 0.3, tiles: { top: TILE.sand, side: TILE.sand, bottom: TILE.sand } }),
  D({
    name: 'water',
    solid: false,
    opaque: false,
    liquid: true,
    hardness: 0,
    tiles: { top: TILE.water, side: TILE.water, bottom: TILE.water },
  }),
  D({ name: 'wood', hardness: 0.6, tiles: { top: TILE.woodTop, side: TILE.bark, bottom: TILE.woodTop } }),
  D({ name: 'leaves', opaque: false, hardness: 0.15, tiles: { top: TILE.leaves, side: TILE.leaves, bottom: TILE.leaves } }),
  D({ name: 'glass', opaque: false, hardness: 0.25, tiles: { top: TILE.glass, side: TILE.glass, bottom: TILE.glass } }),
  D({ name: 'coal ore', emissive: true, hardness: 1.1, tiles: { top: TILE.coalOre, side: TILE.coalOre, bottom: TILE.coalOre } }),
  D({ name: 'iron ore', emissive: true, hardness: 1.2, tiles: { top: TILE.ironOre, side: TILE.ironOre, bottom: TILE.ironOre } }),
  D({ name: 'gold ore', emissive: true, hardness: 1.2, tiles: { top: TILE.goldOre, side: TILE.goldOre, bottom: TILE.goldOre } }),
  D({ name: 'snow', hardness: 0.25, tiles: { top: TILE.snowTop, side: TILE.snowSide, bottom: TILE.dirt } }),
  D({ name: 'planks', hardness: 0.5, tiles: { top: TILE.planks, side: TILE.planks, bottom: TILE.planks } }),
];

/* ------------------------- flat flag lookup tables ----------------------- */

function buildFlags(test: (d: BlockDef) => boolean): Uint8Array {
  const out = new Uint8Array(BLOCK_COUNT);
  for (let i = 0; i < BLOCK_COUNT; i++) out[i] = test(BLOCKS[i] as BlockDef) ? 1 : 0;
  return out;
}

export const SOLID = buildFlags((d) => d.solid);
export const OPAQUE = buildFlags((d) => d.opaque);
export const LIQUID = buildFlags((d) => d.liquid);
export const EMISSIVE = buildFlags((d) => d.emissive);
export const HARDNESS = new Float32Array(BLOCK_COUNT);
for (let i = 0; i < BLOCK_COUNT; i++) HARDNESS[i] = (BLOCKS[i] as BlockDef).hardness;

/**
 * Face-culling rule between block A (owner of the candidate face) and the
 * neighbor B on the face's side: opaque blocks occlude everything;
 * transparent blocks occlude only the same id (so water/glass/leaves have no
 * internal faces, but a water–glass boundary keeps both faces).
 */
export function occludes(neighbor: number, id: number): boolean {
  if (neighbor === id) return true;
  return OPAQUE[neighbor] === 1;
}

/** per-face tile for a block: axis 1 is y (top/bottom), everything else side */
export function faceTile(id: number, axis: number, sign: number): number {
  const t = (BLOCKS[id] as BlockDef).tiles;
  if (axis !== 1) return t.side;
  return sign > 0 ? t.top : t.bottom;
}

/** hotbar contents, in slot order */
export const HOTBAR: readonly number[] = [
  Block.Grass,
  Block.Dirt,
  Block.Stone,
  Block.Sand,
  Block.Wood,
  Block.Planks,
  Block.Glass,
  Block.Leaves,
  Block.Snow,
];
