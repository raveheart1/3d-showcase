/**
 * mulberry32 — small fast seeded PRNG (public-domain design by Tommy Ettinger,
 * 32-bit state, period 2^32). This is the ONLY random source allowed in world
 * generation / simulation setup. Same seed => byte-identical sequence.
 */

export type RngFn = () => number;

/** Raw mulberry32: returns a function producing floats in [0, 1). */
export function mulberry32(seed: number): RngFn {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Convenience wrapper with the common shapes demos need. */
export class Rng {
  private next01: RngFn;
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.next01 = mulberry32(this.seed);
  }

  /** float in [0, 1) */
  next(): number {
    return this.next01();
  }

  /** float in [min, max) */
  range(min: number, max: number): number {
    return min + (max - min) * this.next01();
  }

  /** integer in [min, max] inclusive */
  int(min: number, max: number): number {
    return min + Math.floor(this.next01() * (max - min + 1));
  }

  /** float in [-1, 1) */
  signed(): number {
    return this.next01() * 2 - 1;
  }

  pick<T>(items: readonly T[]): T {
    const i = Math.floor(this.next01() * items.length);
    return items[Math.min(i, items.length - 1)] as T;
  }

  /** Fork a decorrelated stream (e.g. per-chunk generation). */
  fork(salt: number): Rng {
    return new Rng((this.seed ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0);
  }
}

/** Fresh non-deterministic seed (user-initiated reseeds only, never world gen). */
export function randomSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] as number;
}
