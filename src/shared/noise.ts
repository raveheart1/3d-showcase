/**
 * Simplex noise (2D & 3D) + FBM + ridged multifractal, in TypeScript for CPU
 * use (world gen). Written from the mathematical description of simplex
 * noise: skew the input space to find the simplex cell, evaluate a quartic
 * radial kernel times the gradient dot product at each corner, normalize.
 *
 * Deterministic given the seed. No Math.random anywhere.
 *
 * The GLSL twin of this file lives in src/shaders/lib/noise.glsl.
 */

/* Skew factors: F = (sqrt(d+1) - 1) / d, G = (1 - 1/sqrt(d+1)) / d */
const F2 = 0.36602540378443865; // (sqrt(3)-1)/2
const G2 = 0.21132486540518713; // (3-sqrt(3))/6
const F3 = 1 / 3;
const G3 = 1 / 6;

/** murmur-style integer avalanche — deterministic lattice hash */
function latticeHash(ix: number, iy: number, iz: number, seed: number): number {
  let h =
    Math.imul(ix, 0x27d4eb2d) ^
    Math.imul(iy, 0x165667b1) ^
    Math.imul(iz, 0x1b873593) ^
    Math.imul(seed | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 8 unit gradients at 45° intervals */
const GRAD2: readonly number[] = [
  1, 0, -1, 0, 0, 1, 0, -1, Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2,
  Math.SQRT1_2, -Math.SQRT1_2, -Math.SQRT1_2, -Math.SQRT1_2,
];

/** 12 cube-edge-midpoint gradients, normalized */
const INV_SQRT2 = Math.SQRT1_2;
const GRAD3: readonly number[] = [
  INV_SQRT2, INV_SQRT2, 0, -INV_SQRT2, INV_SQRT2, 0, INV_SQRT2, -INV_SQRT2, 0, -INV_SQRT2,
  -INV_SQRT2, 0, INV_SQRT2, 0, INV_SQRT2, -INV_SQRT2, 0, INV_SQRT2, INV_SQRT2, 0,
  -INV_SQRT2, -INV_SQRT2, 0, -INV_SQRT2, 0, INV_SQRT2, INV_SQRT2, 0, -INV_SQRT2,
  INV_SQRT2, 0, INV_SQRT2, -INV_SQRT2, 0, -INV_SQRT2, -INV_SQRT2,
];

export type NoiseFn2 = (x: number, y: number) => number;
export type NoiseFn3 = (x: number, y: number, z: number) => number;

/**
 * 2D simplex noise. Output scaled to ~[-1, 1] (peak excursion measured
 * ≈ ±0.87 with this normalization; see tests/noise.test.ts).
 */
export function simplex2(seed = 0): NoiseFn2 {
  const s = seed | 0;
  return (x: number, y: number): number => {
    const skew = (x + y) * F2;
    const i = Math.floor(x + skew);
    const j = Math.floor(y + skew);
    const unskew = (i + j) * G2;
    const x0 = x - (i - unskew);
    const y0 = y - (j - unskew);

    // which of the two triangles of the square cell: upper or lower simplex half
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = 1 - i1;

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    let n = 0;

    let t = 0.5 - x0 * x0 - y0 * y0;
    if (t > 0) {
      const g = (latticeHash(i, j, 0, s) & 7) * 2;
      const t2 = t * t;
      n += t2 * t2 * ((GRAD2[g] as number) * x0 + (GRAD2[g + 1] as number) * y0);
    }
    t = 0.5 - x1 * x1 - y1 * y1;
    if (t > 0) {
      const g = (latticeHash(i + i1, j + j1, 0, s) & 7) * 2;
      const t2 = t * t;
      n += t2 * t2 * ((GRAD2[g] as number) * x1 + (GRAD2[g + 1] as number) * y1);
    }
    t = 0.5 - x2 * x2 - y2 * y2;
    if (t > 0) {
      const g = (latticeHash(i + 1, j + 1, 0, s) & 7) * 2;
      const t2 = t * t;
      n += t2 * t2 * ((GRAD2[g] as number) * x2 + (GRAD2[g + 1] as number) * y2);
    }

    return 70 * n;
  };
}

/**
 * 3D simplex noise. Output scaled to ~[-1, 1] (peak excursion measured
 * ≈ ±0.99 with this normalization).
 */
export function simplex3(seed = 0): NoiseFn3 {
  const s = seed | 0;
  return (x: number, y: number, z: number): number => {
    const skew = (x + y + z) * F3;
    const i = Math.floor(x + skew);
    const j = Math.floor(y + skew);
    const k = Math.floor(z + skew);
    const unskew = (i + j + k) * G3;
    const x0 = x - (i - unskew);
    const y0 = y - (j - unskew);
    const z0 = z - (k - unskew);

    // rank the coordinates to walk the tetrahedron corners
    let i1: number, j1: number, k1: number, i2: number, j2: number, k2: number;
    if (x0 >= y0) {
      if (y0 >= z0) {
        i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0;
      } else if (x0 >= z0) {
        i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1;
      } else {
        i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1;
      }
    } else {
      if (y0 < z0) {
        i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1;
      } else if (x0 < z0) {
        i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1;
      } else {
        i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0;
      }
    }

    const x1 = x0 - i1 + G3;
    const y1 = y0 - j1 + G3;
    const z1 = z0 - k1 + G3;
    const x2 = x0 - i2 + 2 * G3;
    const y2 = y0 - j2 + 2 * G3;
    const z2 = z0 - k2 + 2 * G3;
    const x3 = x0 - 1 + 3 * G3;
    const y3 = y0 - 1 + 3 * G3;
    const z3 = z0 - 1 + 3 * G3;

    let n = 0;

    let t = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
    if (t > 0) {
      const g = (latticeHash(i, j, k, s) % 12) * 3;
      const t2 = t * t;
      n +=
        t2 * t2 *
        ((GRAD3[g] as number) * x0 + (GRAD3[g + 1] as number) * y0 + (GRAD3[g + 2] as number) * z0);
    }
    t = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
    if (t > 0) {
      const g = (latticeHash(i + i1, j + j1, k + k1, s) % 12) * 3;
      const t2 = t * t;
      n +=
        t2 * t2 *
        ((GRAD3[g] as number) * x1 + (GRAD3[g + 1] as number) * y1 + (GRAD3[g + 2] as number) * z1);
    }
    t = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
    if (t > 0) {
      const g = (latticeHash(i + i2, j + j2, k + k2, s) % 12) * 3;
      const t2 = t * t;
      n +=
        t2 * t2 *
        ((GRAD3[g] as number) * x2 + (GRAD3[g + 1] as number) * y2 + (GRAD3[g + 2] as number) * z2);
    }
    t = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
    if (t > 0) {
      const g = (latticeHash(i + 1, j + 1, k + 1, s) % 12) * 3;
      const t2 = t * t;
      n +=
        t2 * t2 *
        ((GRAD3[g] as number) * x3 + (GRAD3[g + 1] as number) * y3 + (GRAD3[g + 2] as number) * z3);
    }

    return 32 * n;
  };
}

/** Fractal Brownian motion over a 2D base noise, normalized to [-1, 1]. */
export function fbm2(
  noise: NoiseFn2,
  x: number,
  y: number,
  octaves: number,
  lacunarity = 2,
  gain = 0.5,
): number {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * freq + o * 19.19, y * freq - o * 7.7);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Fractal Brownian motion over a 3D base noise, normalized to [-1, 1]. */
export function fbm3(
  noise: NoiseFn3,
  x: number,
  y: number,
  z: number,
  octaves: number,
  lacunarity = 2,
  gain = 0.5,
): number {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * freq + o * 13.13, y * freq - o * 3.3, z * freq + o * 7.77);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Ridged multifractal (2D): sharp crests where the base noise crosses 0. Output [0, 1]. */
export function ridged2(
  noise: NoiseFn2,
  x: number,
  y: number,
  octaves: number,
  lacunarity = 2,
  gain = 0.5,
): number {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const r = 1 - Math.abs(noise(x * freq + o * 19.19, y * freq - o * 7.7));
    sum += amp * r * r;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Ridged multifractal (3D). Output [0, 1]. */
export function ridged3(
  noise: NoiseFn3,
  x: number,
  y: number,
  z: number,
  octaves: number,
  lacunarity = 2,
  gain = 0.5,
): number {
  let amp = 1;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const r = 1 - Math.abs(noise(x * freq + o * 13.13, y * freq - o * 3.3, z * freq + o * 7.77));
    sum += amp * r * r;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}
