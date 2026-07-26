/**
 * DEMO 10 window atlas — the only texture the city needs, painted into a
 * canvas at init (zero external assets). A 1024² canvas holds 4 variants in
 * a 2×2 arrangement; each variant is a 16×16 grid of window cells. Building
 * shaders wrap a building-face cell coordinate (plus a per-instance offset)
 * into one variant, so adjacent towers never share a phase.
 *
 * RGB is the EMISSIVE channel only: lit windows carry warm/cool HDR-ish
 * colors on a near-black facade; bloom turns them into the whole look.
 * Cell brightness is authored in [0,1]; the shader scales it up.
 *
 * Variant personalities: 0 warm residential, 1 cool office, 2 mixed dense,
 * 3 sparse corporate (fewer, brighter cells).
 */
import { CanvasTexture, LinearMipmapLinearFilter, LinearFilter, SRGBColorSpace, RepeatWrapping } from 'three';
import type { Rng } from '../../core/rng';
import type { ResourceTracker } from '../../core/tracker';

export const ATLAS_SIZE = 2048;
export const ATLAS_VARIANTS = 4;
export const ATLAS_CELLS = 16; // cells per variant side
export const CELL_PX = ATLAS_SIZE / 2 / ATLAS_CELLS; // 64px per cell

interface VariantSpec {
  lit: number; // probability a window is lit
  warm: number; // probability a lit window is warm (else cool)
  bright: number; // probability of an extra-bright cell
  darkFloor: string; // facade gap color
}

const VARIANTS: readonly VariantSpec[] = [
  { lit: 0.68, warm: 0.78, bright: 0.07, darkFloor: '#0b0d12' },
  { lit: 0.6, warm: 0.22, bright: 0.11, darkFloor: '#090c11' },
  { lit: 0.78, warm: 0.5, bright: 0.09, darkFloor: '#0a0b10' },
  { lit: 0.42, warm: 0.45, bright: 0.18, darkFloor: '#080a0f' },
];

const WARM: readonly [number, number, number][] = [
  [255, 196, 130],
  [255, 186, 118],
  [255, 214, 160],
  [248, 178, 108],
];
const COOL: readonly [number, number, number][] = [
  [185, 210, 240],
  [170, 200, 240],
  [200, 222, 250],
  [175, 210, 235],
];

export function createWindowAtlas(tracker: ResourceTracker, rng: Rng): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_SIZE;
  canvas.height = ATLAS_SIZE;
  const g = canvas.getContext('2d');
  if (g === null) throw new Error('2d context unavailable');

  g.fillStyle = '#060709';
  g.fillRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);

  const cell = CELL_PX;
  for (let v = 0; v < ATLAS_VARIANTS; v++) {
    const spec = VARIANTS[v] as VariantSpec;
    const ox = (v % 2) * (ATLAS_SIZE / 2);
    const oy = Math.floor(v / 2) * (ATLAS_SIZE / 2);
    for (let i = 0; i < ATLAS_CELLS; i++) {
      for (let j = 0; j < ATLAS_CELLS; j++) {
        const x0 = ox + i * cell;
        const y0 = oy + j * cell;
        // facade gap between windows
        g.fillStyle = spec.darkFloor;
        g.fillRect(x0, y0, cell, cell);

        const lit = rng.next() < spec.lit;
        // window rect with a mullion cross
        const wx = x0 + cell * 0.22;
        const wy = y0 + cell * 0.26;
        const ww = cell * 0.56;
        const wh = cell * 0.48;
        if (lit) {
          const palette = rng.next() < spec.warm ? WARM : COOL;
          const c = palette[Math.floor(rng.next() * palette.length)] as [number, number, number];
          let k = 0.45 + rng.next() * 0.55;
          if (rng.next() < spec.bright) k *= 1.9;
          g.fillStyle = `rgb(${Math.min(255, c[0] * k) | 0},${Math.min(255, c[1] * k) | 0},${Math.min(255, c[2] * k) | 0})`;
          g.fillRect(wx, wy, ww, wh);
          // mullions: darker cross + occasional half-lit (blinds)
          g.fillStyle = 'rgba(6,7,9,0.85)';
          g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
          if (rng.next() < 0.3) {
            g.fillStyle = 'rgba(6,7,9,0.55)';
            g.fillRect(wx, wy, ww, wh * (0.25 + rng.next() * 0.4));
          }
        } else {
          // unlit: faint glass sheen, not pure black
          const s = 14 + rng.next() * 12;
          g.fillStyle = `rgb(${s * 0.8 | 0},${s * 0.9 | 0},${s * 1.15 | 0})`;
          g.fillRect(wx, wy, ww, wh);
        }
      }
    }
  }

  const tex = tracker.texture(new CanvasTexture(canvas));
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tileable RGBA noise/normal canvas used by the wet-street shaders:
 * RG encode a cheap "normal" perturbation, B is a mottling mask, A is the
 * puddle mask (high = standing water). Painted once at init from seeded
 * value noise (CPU), so the road shader only does two scrolling samples.
 */
export const PUDDLE_SIZE = 256;

export function createPuddleMap(tracker: ResourceTracker, rng: Rng): CanvasTexture {
  const N = PUDDLE_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = N;
  canvas.height = N;
  const g = canvas.getContext('2d');
  if (g === null) throw new Error('2d context unavailable');
  const img = g.createImageData(N, N);
  const data = img.data;

  // seeded value-noise lattice, bilinear + smoothstep, tileable by wrapping
  const L = 32; // lattice per side (low frequency)
  const lat = new Float32Array(L * L);
  for (let i = 0; i < lat.length; i++) lat[i] = rng.next();
  const L2 = 9; // second, finer octave
  const lat2 = new Float32Array(L2 * L2);
  for (let i = 0; i < lat2.length; i++) lat2[i] = rng.next();

  const sample = (lattice: Float32Array, side: number, u: number, v: number): number => {
    const x = u * side;
    const y = v * side;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const sx = xf * xf * (3 - 2 * xf);
    const sy = yf * yf * (3 - 2 * yf);
    const at = (ix: number, iy: number) => lattice[((iy % side + side) % side) * side + ((ix % side + side) % side)] as number;
    const a = at(xi, yi);
    const b = at(xi + 1, yi);
    const c = at(xi, yi + 1);
    const d = at(xi + 1, yi + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const base = sample(lat, L, u, v); // puddle blobs
      const fine = sample(lat2, L2, u, v); // surface mottling
      const puddle = Math.min(1, Math.max(0, (base - 0.52) * 3.2)); // smoothstep-ish
      const o = (y * N + x) * 4;
      data[o] = Math.round(base * 255); // R: low-freq height
      data[o + 1] = Math.round(fine * 255); // G: fine mottling
      data[o + 2] = Math.round((0.55 * base + 0.45 * fine) * 255); // B: combined
      data[o + 3] = Math.round(puddle * 255); // A: puddle mask
    }
  }
  g.putImageData(img, 0, 0);

  const tex = tracker.texture(new CanvasTexture(canvas));
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
