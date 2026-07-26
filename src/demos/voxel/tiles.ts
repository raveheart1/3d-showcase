/**
 * Atlas tile registry — pure constants + UV math shared by the mesher
 * (worker-side) and the atlas painter (main-thread). No canvas code here so
 * the worker bundle stays DOM-free.
 *
 * The atlas is a 4×4 grid of 16×16 px tiles on a single 64×64 canvas.
 * Mesher emits UVs in block units (0..quadW); the fragment shader wraps them
 * with fract() and maps into the tile cell, so merged quads repeat the tile
 * instead of stretching it.
 */

export const TILE_PX = 16;
export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 4;
/** replicated border around each tile so mipmaps never bleed across tiles */
export const TILE_PAD = 8;
export const TILE_PITCH = TILE_PX + TILE_PAD * 2;
export const ATLAS_PX = ATLAS_COLS * TILE_PITCH;

export const TILE = {
  grassTop: 0,
  grassSide: 1,
  dirt: 2,
  stone: 3,
  sand: 4,
  water: 5,
  bark: 6,
  woodTop: 7,
  leaves: 8,
  glass: 9,
  coalOre: 10,
  ironOre: 11,
  goldOre: 12,
  snowTop: 13,
  snowSide: 14,
  planks: 15,
} as const;

export const TILE_COUNT = ATLAS_COLS * ATLAS_ROWS;

/** atlas cell (col, row) for a tile index */
export function tileCell(tile: number): [number, number] {
  return [tile % ATLAS_COLS, Math.floor(tile / ATLAS_COLS)];
}
