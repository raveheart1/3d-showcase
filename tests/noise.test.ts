import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/rng';
import { fbm2, fbm3, ridged2, simplex2, simplex3 } from '../src/shared/noise';

// Empirical reference points (10^6 samples, see Phase 1 notes):
//   max |snoise2| ~ 0.706, max |snoise3| ~ 0.690
//   max |df/dx|  ~ 4.97 (2D), ~29.5 (3D) per unit
// Test bounds carry >= 50% margin over the measured values.

describe('noise: simplex 2D/3D', () => {
  it('is deterministic for the same seed', () => {
    const a = simplex2(123);
    const b = simplex2(123);
    const c = simplex3(123);
    const d = simplex3(123);
    const rng = mulberry32(5);
    for (let i = 0; i < 10_000; i++) {
      const x = (rng() * 2 - 1) * 100;
      const y = (rng() * 2 - 1) * 100;
      const z = (rng() * 2 - 1) * 100;
      expect(a(x, y)).toBe(b(x, y));
      expect(c(x, y, z)).toBe(d(x, y, z));
    }
  });

  it('differs across seeds', () => {
    const a = simplex2(1);
    const b = simplex2(2);
    let diffs = 0;
    for (let i = 0; i < 100; i++) {
      if (a(i * 0.37, i * 0.11) !== b(i * 0.37, i * 0.11)) diffs++;
    }
    expect(diffs).toBeGreaterThan(90);
  });

  it('is bounded [-1, 1] and NaN-free over 10^6 random inputs', () => {
    const s2 = simplex2(7);
    const s3 = simplex3(7);
    const rng = mulberry32(1234);
    let max2 = 0;
    let max3 = 0;
    let nanCount = 0;
    for (let i = 0; i < 1_000_000; i++) {
      const x = (rng() * 2 - 1) * 100;
      const y = (rng() * 2 - 1) * 100;
      const z = (rng() * 2 - 1) * 100;
      const v2 = s2(x, y);
      const v3 = s3(x, y, z);
      if (!Number.isFinite(v2) || !Number.isFinite(v3)) nanCount++;
      if (Math.abs(v2) > max2) max2 = Math.abs(v2);
      if (Math.abs(v3) > max3) max3 = Math.abs(v3);
    }
    expect(nanCount).toBe(0);
    expect(max2).toBeLessThanOrEqual(1);
    expect(max3).toBeLessThanOrEqual(1);
  }, 20_000);

  it('is continuous: |f(p) - f(p+eps)| stays below a Lipschitz-style bound', () => {
    const s2 = simplex2(11);
    const s3 = simplex3(11);
    const rng = mulberry32(77);
    const EPS = 1e-4;
    const L2 = 8; // measured ~4.97
    const L3 = 45; // measured ~29.5
    let maxD2 = 0;
    let maxD3 = 0;
    for (let i = 0; i < 100_000; i++) {
      const x = (rng() * 2 - 1) * 50;
      const y = (rng() * 2 - 1) * 50;
      const z = (rng() * 2 - 1) * 50;
      const d2 = Math.max(
        Math.abs(s2(x + EPS, y) - s2(x, y)),
        Math.abs(s2(x, y + EPS) - s2(x, y)),
      );
      const d3 = Math.max(
        Math.abs(s3(x + EPS, y, z) - s3(x, y, z)),
        Math.abs(s3(x, y, z + EPS) - s3(x, y, z)),
      );
      if (d2 > maxD2) maxD2 = d2;
      if (d3 > maxD3) maxD3 = d3;
    }
    expect(maxD2).toBeLessThan(L2 * EPS);
    expect(maxD3).toBeLessThan(L3 * EPS);
  }, 20_000);

  it('has nonzero variance (not degenerate)', () => {
    const s2 = simplex2(3);
    let sum = 0;
    let sumSq = 0;
    const N = 50_000;
    const rng = mulberry32(9);
    for (let i = 0; i < N; i++) {
      const v = s2(rng() * 100, rng() * 100);
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / N;
    const variance = sumSq / N - mean * mean;
    expect(variance).toBeGreaterThan(0.005);
    expect(Math.abs(mean)).toBeLessThan(0.02);
  });
});

describe('noise: fbm + ridged', () => {
  it('fbm stays within [-1, 1]', () => {
    const s2 = simplex2(21);
    const s3 = simplex3(21);
    const rng = mulberry32(31);
    let maxF = 0;
    for (let i = 0; i < 100_000; i++) {
      const x = (rng() * 2 - 1) * 50;
      const y = (rng() * 2 - 1) * 50;
      const z = (rng() * 2 - 1) * 50;
      maxF = Math.max(maxF, Math.abs(fbm2(s2, x, y, 5)), Math.abs(fbm3(s3, x, y, z, 5)));
    }
    expect(maxF).toBeLessThanOrEqual(1);
  }, 20_000);

  it('ridged stays within [0, 1]', () => {
    const s2 = simplex2(33);
    const rng = mulberry32(41);
    let min = 1;
    let max = 0;
    for (let i = 0; i < 100_000; i++) {
      const x = (rng() * 2 - 1) * 50;
      const y = (rng() * 2 - 1) * 50;
      const v = ridged2(s2, x, y, 5);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(1);
  }, 20_000);
});
