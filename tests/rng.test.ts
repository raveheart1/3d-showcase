import { describe, expect, it } from 'vitest';
import { mulberry32, Rng } from '../src/core/rng';

describe('rng: mulberry32', () => {
  it('same seed -> identical sequence', () => {
    const a = mulberry32(0xc0ffee);
    const b = mulberry32(0xc0ffee);
    for (let i = 0; i < 1000; i++) {
      expect(a()).toBe(b());
    }
  });

  it('different seeds -> different sequences', () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    let same = 0;
    for (let i = 0; i < 100; i++) if (a() === b()) same++;
    expect(same).toBe(0);
  });

  it('stays in [0, 1)', () => {
    const r = mulberry32(42);
    for (let i = 0; i < 100_000; i++) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('passes chi-square uniformity over 10^6 samples (100 bins)', () => {
    const r = mulberry32(1337);
    const BINS = 100;
    const N = 1_000_000;
    const counts = new Array<number>(BINS).fill(0);
    for (let i = 0; i < N; i++) {
      counts[Math.floor(r() * BINS)]!++;
    }
    const expected = N / BINS;
    let chi2 = 0;
    for (const c of counts) {
      chi2 += ((c - expected) * (c - expected)) / expected;
    }
    // df = 99; critical value at p = 0.001 is ~138.6. A working PRNG lands ~99.
    expect(chi2).toBeLessThan(138.6);
  });

  it('Rng helpers are deterministic and in range', () => {
    const rng = new Rng(99);
    const rng2 = new Rng(99);
    for (let i = 0; i < 1000; i++) {
      const v = rng.int(-5, 5);
      expect(v).toBe(rng2.int(-5, 5));
      expect(v).toBeGreaterThanOrEqual(-5);
      expect(v).toBeLessThanOrEqual(5);
    }
    const a = new Rng(7);
    expect(a.fork(1).next()).toBe(new Rng(7).fork(1).next());
  });
});
