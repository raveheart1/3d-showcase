/**
 * Procedural block atlas — every texture painted per-pixel into ONE canvas at
 * init (4×4 grid of 16×16 tiles at a 32px pitch with an 8px replicated
 * border, so trilinear mipmapping never bleeds across tiles; NearestFilter
 * magnification keeps the texel art crisp up close). Deterministic given the
 * demo seed (mulberry32 via ctx.rng fork); zero external assets. Also returns
 * the average color of each tile, used to tint block-break particles.
 */
import { CanvasTexture, LinearMipmapLinearFilter, NearestFilter, SRGBColorSpace } from 'three';
import type { Rng } from '../../core/rng';
import { ATLAS_COLS, ATLAS_PX, TILE, TILE_COUNT, TILE_PAD, TILE_PITCH, TILE_PX } from './tiles';

export interface AtlasResult {
  texture: CanvasTexture;
  /** RGB average per tile, 0..1 — particle tinting */
  tileAvg: Float32Array;
  /** the canvas itself (hotbar icons paint from it) */
  canvas: HTMLCanvasElement;
}

type Pixel = (x: number, y: number) => [number, number, number, number];

export function createAtlas(rng: Rng): AtlasResult {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_PX;
  canvas.height = ATLAS_PX;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('voxel: 2d context unavailable');
  const img = g.createImageData(canvas.width, canvas.height);
  const px = img.data;
  const tileAvg = new Float32Array(TILE_COUNT * 3);

  const put = (tile: number, fn: Pixel): void => {
    const ox = (tile % ATLAS_COLS) * TILE_PITCH + TILE_PAD;
    const oy = Math.floor(tile / ATLAS_COLS) * TILE_PITCH + TILE_PAD;
    let r = 0;
    let gg = 0;
    let b = 0;
    // paint the 16×16 content plus its 8px replicated border in one pass.
    // Content is painted upside-down: with flipY=false, canvas row 0 is
    // texture v=0, which the shader samples at the BOTTOM of a side face —
    // so the tile's own bottom (e.g. the dirt part of grass_side) goes first.
    for (let y = -TILE_PAD; y < TILE_PX + TILE_PAD; y++) {
      for (let x = -TILE_PAD; x < TILE_PX + TILE_PAD; x++) {
        const sx = Math.min(TILE_PX - 1, Math.max(0, x));
        const sy = Math.min(TILE_PX - 1, Math.max(0, y));
        const [pr, pg, pb, pa] = fn(sx, TILE_PX - 1 - sy);
        const o = ((oy + y) * canvas.width + ox + x) * 4;
        px[o] = pr;
        px[o + 1] = pg;
        px[o + 2] = pb;
        px[o + 3] = pa;
        if (x === sx && y === sy) {
          r += pr;
          gg += pg;
          b += pb;
        }
      }
    }
    const n = TILE_PX * TILE_PX * 255;
    tileAvg[tile * 3] = r / n;
    tileAvg[tile * 3 + 1] = gg / n;
    tileAvg[tile * 3 + 2] = b / n;
  };

  // small helpers — all randomness from the seeded stream
  const n8 = (amp: number) => (rng.next() - 0.5) * 2 * amp;
  const speckle = (p: number) => rng.next() < p;

  const grassGreen = (v: number): [number, number, number] => [74 + v, 138 + v * 1.4, 52 + v * 0.7];
  const dirtBrown = (v: number): [number, number, number] => [122 + v, 88 + v * 0.8, 60 + v * 0.6];
  const stoneGray = (v: number): [number, number, number] => [126 + v, 128 + v, 132 + v];

  put(TILE.grassTop, () => {
    const v = n8(14);
    const [r, gg, b] = grassGreen(v);
    return [r, gg, b, 255];
  });
  put(TILE.grassSide, (x, y) => {
    // ragged green cap over dirt
    const edge = 3 + Math.floor(2 * Math.sin(x * 1.7) + rng.next() * 2);
    const v = n8(13);
    const [r, gg, b] = y < edge ? grassGreen(v) : dirtBrown(v);
    return [r, gg, b, 255];
  });
  put(TILE.dirt, () => {
    const v = n8(14) + (speckle(0.08) ? -26 : 0);
    const [r, gg, b] = dirtBrown(v);
    return [r, gg, b, 255];
  });
  put(TILE.stone, () => {
    const v = n8(10) + (speckle(0.1) ? -22 : 0) + (speckle(0.05) ? 18 : 0);
    const [r, gg, b] = stoneGray(v);
    return [r, gg, b, 255];
  });
  put(TILE.sand, () => {
    const v = n8(10) + (speckle(0.06) ? -16 : 0);
    return [214 + v, 199 + v, 150 + v * 0.8, 255];
  });
  put(TILE.water, (x, y) => {
    // gentle horizontal swell banding; alpha baked < 1 for the transparent pass
    const band = Math.sin((y + Math.sin(x * 0.6) * 1.5) * 0.9) * 9;
    const v = n8(7) + band;
    return [34 + v * 0.4, 92 + v, 178 + v * 1.2, 198];
  });
  put(TILE.bark, (x) => {
    // vertical trunk stripes
    const stripe = Math.sin(x * 2.1) > 0.35 ? -18 : 0;
    const v = n8(11) + stripe;
    return [96 + v, 70 + v * 0.8, 46 + v * 0.6, 255];
  });
  put(TILE.woodTop, (x, y) => {
    // growth rings around the center
    const d = Math.hypot(x - 7.5, y - 7.5);
    const ring = Math.sin(d * 2.4) > 0 ? 10 : -12;
    const v = n8(8) + ring;
    return [168 + v, 128 + v * 0.85, 82 + v * 0.6, 255];
  });
  put(TILE.leaves, () => {
    const v = n8(20) + (speckle(0.12) ? -34 : 0);
    return [42 + v * 0.6, 96 + v, 38 + v * 0.5, 255];
  });
  put(TILE.glass, (x, y) => {
    const border = x === 0 || y === 0 || x === TILE_PX - 1 || y === TILE_PX - 1;
    const streak = x + 3 === y || x + 4 === y;
    if (border) return [210, 226, 235, 190];
    if (streak) return [220, 235, 245, 90];
    return [198, 218, 230, 26];
  });
  const ore = (cr: number, cg: number, cb: number): Pixel => {
    // deterministic cluster layout per tile, driven by the seeded stream
    const blobs: { x: number; y: number }[] = [];
    for (let i = 0; i < 5; i++) blobs.push({ x: 2 + rng.next() * 12, y: 2 + rng.next() * 12 });
    return (x, y) => {
      for (const bl of blobs) {
        if (Math.hypot(x - bl.x, y - bl.y) < 1.7) {
          const v = n8(12);
          return [cr + v, cg + v, cb + v, 255];
        }
      }
      const v = n8(10) + (speckle(0.1) ? -22 : 0);
      const [r, gg, b] = stoneGray(v);
      return [r, gg, b, 255];
    };
  };
  put(TILE.coalOre, ore(52, 52, 56));
  put(TILE.ironOre, ore(196, 138, 96));
  put(TILE.goldOre, ore(232, 196, 64));
  put(TILE.snowTop, () => {
    const v = n8(7);
    return [236 + v, 240 + v, 246 + v, 255];
  });
  put(TILE.snowSide, (x, y) => {
    const edge = 4 + Math.floor(Math.sin(x * 1.3) + rng.next() * 2);
    const v = n8(10);
    if (y < edge) return [236 + v, 240 + v, 246 + v, 255];
    const [r, gg, b] = dirtBrown(v);
    return [r, gg, b, 255];
  });
  put(TILE.planks, (x, y) => {
    // horizontal boards with dark seams and staggered joints
    const seam = y % 4 === 3;
    const joint = ((x + Math.floor(y / 4) * 7) % 8) === 7 && y % 4 === 1;
    const v = n8(9);
    if (seam || joint) return [96 + v * 0.4, 72 + v * 0.3, 46 + v * 0.3, 255];
    return [172 + v, 134 + v * 0.85, 88 + v * 0.6, 255];
  });

  g.putImageData(img, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.flipY = false; // shader v axis already runs along canvas rows
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter; // crisp texel art up close
  texture.minFilter = LinearMipmapLinearFilter; // averaged at distance, no aliasing
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return { texture, tileAvg, canvas };
}
