/**
 * DEMO 5 height field — THE ONE height function. Imported by:
 *   - the terrain worker (displaces tile vertices on the CPU)
 *   - the demo main thread (crash detection + spawn planning)
 *   - the scatter generator (tree/rock placement)
 * There is deliberately NO GPU displacement path, so the collision surface
 * and the rendered surface cannot drift apart.
 *
 * Composition (all simplex fields from src/shared/noise.ts, seeded):
 *   continents  fbm, 14 km wavelength, shifted so ~35-40% lies under water
 *   hills       fbm, 1.8 km, amplitude grows with the continental field
 *   ranges      ridged multifractal, masked to high continents, squared for
 *               sharp crests, up to ~1.4 km
 *   detail      small fbm at 150 m for facet-scale relief
 * A separate low-frequency moisture field drives palette + forests.
 *
 * Deterministic given the seed. No Math.random anywhere.
 */
import { fbm2, ridged2, simplex2, type NoiseFn2 } from '../../shared/noise';

export const WATER_LEVEL = 0;

export interface HeightField {
  /** terrain height in meters above the water plane (negative = seabed) */
  height(x: number, z: number): number;
  /** 0..1 — drives grass/forest tint and tree density */
  moisture(x: number, z: number): number;
  /** approximate max terrain height near a point (coarse scan) */
  maxHeightNear(cx: number, cz: number, radius: number, step?: number): number;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function createHeightField(seed: number): HeightField {
  const nContinent: NoiseFn2 = simplex2((seed ^ 0x2f31e9a1) | 0);
  const nHills: NoiseFn2 = simplex2((seed ^ 0x76ac48d3) | 0);
  const nRidge: NoiseFn2 = simplex2((seed ^ 0x51ce7b29) | 0);
  const nDetail: NoiseFn2 = simplex2((seed ^ 0x1b9d3f57) | 0);
  const nMoist: NoiseFn2 = simplex2((seed ^ 0x68e24b11) | 0);

  const height = (x: number, z: number): number => {
    const c = fbm2(nContinent, x / 14000, z / 14000, 4) * 0.5 + 0.5; // 0..1
    const hills = fbm2(nHills, x / 1800, z / 1800, 4); // -1..1
    const mask = smoothstep(0.6, 0.8, c); // mountain ranges on high continents
    const ridge = ridged2(nRidge, x / 3400 + 7.7, z / 3400 - 3.1, 5); // 0..1
    let h = (c - 0.38) * 430; // base landmass: coast where c ~= 0.38
    h += hills * (18 + 40 * c);
    h += mask * ridge * ridge * 1500;
    h += fbm2(nDetail, x / 150, z / 150, 2) * (5 + 30 * mask);
    return h;
  };

  const moisture = (x: number, z: number): number => {
    return clamp01(fbm2(nMoist, x / 6000 + 11.3, z / 6000 - 7.9, 3) * 0.5 + 0.5);
  };

  const maxHeightNear = (cx: number, cz: number, radius: number, step = 250): number => {
    let m = -Infinity;
    for (let dz = -radius; dz <= radius; dz += step) {
      for (let dx = -radius; dx <= radius; dx += step) {
        const h = height(cx + dx, cz + dz);
        if (h > m) m = h;
      }
    }
    return m;
  };

  return { height, moisture, maxHeightNear };
}

/**
 * Central-difference normal of the height field. Used by the worker for tile
 * vertices (edges agree because the field — not the mesh — is sampled) and
 * would be identical on both sides of every tile boundary.
 */
export function fieldNormal(
  hf: HeightField,
  x: number,
  z: number,
  eps: number,
): { nx: number; ny: number; nz: number } {
  const hx = hf.height(x + eps, z) - hf.height(x - eps, z);
  const hz = hf.height(x, z + eps) - hf.height(x, z - eps);
  const inv = 1 / (2 * eps);
  const dx = hx * inv;
  const dz = hz * inv;
  const l = Math.hypot(dx, 1, dz);
  return { nx: -dx / l, ny: 1 / l, nz: -dz / l };
}
