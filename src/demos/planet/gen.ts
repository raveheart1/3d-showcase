/**
 * Planet field math — the single source of truth for elevation, moisture and
 * biome coloring, shared by every terrain worker job (cube-sphere faces, city
 * lights, ocean depth map). Everything is a pure function of the world seed:
 * same seed => byte-identical planet. All noise is 3D simplex sampled on the
 * unit sphere (never 2D UV noise), so there are no seams or poles.
 *
 * Composition:
 *   continents — domain-warped FBM, 6 octaves
 *   mountains  — ridged multifractal (1-|n|, squared, 8 octaves), land-masked
 *   ocean floor— separate low-frequency FBM, only below sea level
 *   moisture   — third independent FBM field, 4 octaves
 *
 * Elevation units: sea level = 0; continents peak ~1.6. World displacement is
 * h * HEIGHT_SCALE (see index.ts) — the fields here are unitless.
 */
import { fbm3, ridged3, simplex3, type NoiseFn3 } from '../../shared/noise';

/** sea-level threshold on the continent field; tuned for ~35% land cover */
const SEA_LEVEL = 0.02;
const CONTINENT_FREQ = 1.35;
const MOUNTAIN_FREQ = 2.7;
const MOUNTAIN_AMP = 0.55;
const OCEAN_FREQ = 1.1;
const OCEAN_DEEPEN = 0.85;
const MOISTURE_FREQ = 2.3;
const WARP_FREQ = 1.6;
const WARP_AMP = 0.42;

/** elevation is clamped into [-ELEV_MIN, ELEV_MAX] for normalization */
export const ELEV_MAX = 1.6;
export const ELEV_MIN = -1.0;

export interface PlanetFields {
  /** unitless elevation, sea level = 0, land > 0 */
  elevation(px: number, py: number, pz: number): number;
  /** moisture in [0, 1] */
  moisture(px: number, py: number, pz: number): number;
}

export function createPlanetFields(seed: number): PlanetFields {
  // decorrelated sub-streams per field, all derived from the one world seed
  const nCont: NoiseFn3 = simplex3(seed ^ 0x1a2b3c4d);
  const nMtn: NoiseFn3 = simplex3(seed ^ 0x4d5e6f70);
  const nOcean: NoiseFn3 = simplex3(seed ^ 0x7a8b9c0d);
  const nMoist: NoiseFn3 = simplex3(seed ^ 0x0f1e2d3c);
  const nWarp: NoiseFn3 = simplex3(seed ^ 0x3c4d5e6f);

  function elevation(px: number, py: number, pz: number): number {
    // domain warp: three decorrelated low-octave FBM components
    const wx = fbm3(nWarp, px * WARP_FREQ, py * WARP_FREQ, pz * WARP_FREQ, 3);
    const wxq = px + WARP_AMP * wx;
    const wyq =
      py +
      WARP_AMP *
        fbm3(nWarp, px * WARP_FREQ + 31.4, py * WARP_FREQ + 17.7, pz * WARP_FREQ - 11.3, 3);
    const wzq =
      pz +
      WARP_AMP *
        fbm3(nWarp, px * WARP_FREQ - 13.1, py * WARP_FREQ + 41.9, pz * WARP_FREQ + 23.7, 3);

    // continents: warped FBM, 6 octaves
    const c = fbm3(nCont, wxq * CONTINENT_FREQ, wyq * CONTINENT_FREQ, wzq * CONTINENT_FREQ, 6);
    let h = c - SEA_LEVEL;

    if (h > 0) {
      // mountains: ridged multifractal, masked to established land
      const mask = smoothstep(0.02, 0.22, h);
      const m = ridged3(nMtn, px * MOUNTAIN_FREQ, py * MOUNTAIN_FREQ, pz * MOUNTAIN_FREQ, 8);
      h += mask * m * m * MOUNTAIN_AMP;
    } else {
      // ocean floor: deepen the continent bowl + low-frequency abyssal detail
      const o = fbm3(nOcean, px * OCEAN_FREQ, py * OCEAN_FREQ, pz * OCEAN_FREQ, 3);
      h = h * OCEAN_DEEPEN + o * 0.08;
    }
    return h;
  }

  function moisture(px: number, py: number, pz: number): number {
    const m = fbm3(
      nMoist,
      px * MOISTURE_FREQ + 7.3,
      py * MOISTURE_FREQ - 3.1,
      pz * MOISTURE_FREQ + 12.9,
      4,
    );
    return clamp01(m * 0.5 + 0.5);
  }

  return { elevation, moisture };
}

/* ------------------------------ biome colors ----------------------------- */

// biome albedos (linear working space — the shell tonemaps once at the end)
const C_DEEP_OCEAN: readonly [number, number, number] = [0.012, 0.055, 0.13];
const C_SHELF: readonly [number, number, number] = [0.03, 0.19, 0.31];
const C_BEACH: readonly [number, number, number] = [0.44, 0.39, 0.26];
const C_GRASSLAND: readonly [number, number, number] = [0.10, 0.23, 0.06];
const C_FOREST: readonly [number, number, number] = [0.028, 0.115, 0.032];
const C_SAVANNA: readonly [number, number, number] = [0.34, 0.3, 0.1];
const C_DESERT: readonly [number, number, number] = [0.5, 0.38, 0.17];
const C_ROCK: readonly [number, number, number] = [0.2, 0.175, 0.15];
const C_SNOW: readonly [number, number, number] = [0.72, 0.76, 0.82];

/**
 * Base biome color for a surface point. 2D lookup over (altitude, moisture),
 * temperature from latitude with an altitude lapse rate; every band transition
 * is a smoothstep — no hard cutoffs. Polar ice is NOT baked here (it is a
 * shader-side effect driven by axialTilt/season); high-altitude snow is.
 */
export function biomeColor(
  h: number,
  moist: number,
  latAbs: number,
  out: Float32Array,
  o: number,
): void {
  if (h <= 0) {
    // ocean: shelf -> deep by depth
    const t = smoothstep(-0.55, -0.02, h);
    out[o] = lerp(C_DEEP_OCEAN[0], C_SHELF[0], t);
    out[o + 1] = lerp(C_DEEP_OCEAN[1], C_SHELF[1], t);
    out[o + 2] = lerp(C_DEEP_OCEAN[2], C_SHELF[2], t);
    return;
  }

  // temperature: 1 at the equator, 0 at the poles, cooler with altitude
  const temp = clamp01(1 - latAbs) - Math.min(h, ELEV_MAX) * 0.3;

  // start from grassland, then layer biomes by (moisture, temperature)
  let r = C_GRASSLAND[0];
  let g = C_GRASSLAND[1];
  let b = C_GRASSLAND[2];

  // forest where wet
  const wForest = smoothstep(0.5, 0.72, moist);
  r = lerp(r, C_FOREST[0], wForest);
  g = lerp(g, C_FOREST[1], wForest);
  b = lerp(b, C_FOREST[2], wForest);

  // savanna where warm and semi-dry
  const wSavanna = smoothstep(0.3, 0.5, temp) * (1 - smoothstep(0.3, 0.55, moist)) *
    smoothstep(0.12, 0.3, moist);
  r = lerp(r, C_SAVANNA[0], wSavanna);
  g = lerp(g, C_SAVANNA[1], wSavanna);
  b = lerp(b, C_SAVANNA[2], wSavanna);

  // desert where hot and dry
  const wDesert = smoothstep(0.45, 0.62, temp) * (1 - smoothstep(0.18, 0.38, moist));
  r = lerp(r, C_DESERT[0], wDesert);
  g = lerp(g, C_DESERT[1], wDesert);
  b = lerp(b, C_DESERT[2], wDesert);

  // rock at altitude
  const wRock = smoothstep(0.3, 0.75, h);
  r = lerp(r, C_ROCK[0], wRock);
  g = lerp(g, C_ROCK[1], wRock);
  b = lerp(b, C_ROCK[2], wRock);

  // snow: high peaks, or anywhere genuinely cold
  const wSnow = Math.max(smoothstep(0.55, 1.0, h), smoothstep(0.28, 0.12, temp));
  r = lerp(r, C_SNOW[0], wSnow);
  g = lerp(g, C_SNOW[1], wSnow);
  b = lerp(b, C_SNOW[2], wSnow);

  // beach ring at the waterline, on top of everything
  const wBeach = (1 - smoothstep(0.004, 0.028, h)) * (1 - wSnow);
  r = lerp(r, C_BEACH[0], wBeach);
  g = lerp(g, C_BEACH[1], wBeach);
  b = lerp(b, C_BEACH[2], wBeach);

  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
}

/* -------------------------------- helpers -------------------------------- */

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
