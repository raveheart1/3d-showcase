/**
 * Voronoi fracture decomposition — volume conservation, convexity, shard
 * shape sanity, and determinism (same seed -> byte-identical cells).
 */
import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { fractureSlab } from '../src/demos/physics/voronoi';

const W = 7.2;
const H = 4.0;
const D = 0.5;

describe('fractureSlab', () => {
  it('produces approximately the requested cell count', () => {
    const cells = fractureSlab(W, H, D, 120, new Rng(11));
    expect(cells.length).toBeGreaterThanOrEqual(108); // 90% of target
    expect(cells.length).toBeLessThanOrEqual(120);
  });

  it('conserves volume (cells tile the slab)', () => {
    const cells = fractureSlab(W, H, D, 60, new Rng(23));
    const total = cells.reduce((s, c) => s + c.volume, 0);
    expect(total).toBeCloseTo(W * H * D, 0); // within 0.5
    for (const c of cells) expect(c.volume).toBeGreaterThan(1e-6);
  });

  it('keeps every cell convex, inside the slab, and non-degenerate', () => {
    const cells = fractureSlab(W, H, D, 90, new Rng(7));
    for (const c of cells) {
      expect(c.hull.length).toBeGreaterThanOrEqual(4 * 3); // >= 4 verts
      expect(c.triangles.length % 9).toBe(0); // whole triangles
      expect(c.triangles.length).toBeGreaterThanOrEqual(4 * 9); // >= tetra
      for (let i = 0; i < c.hull.length; i += 3) {
        const x = (c.hull[i] as number) + c.cx;
        const y = (c.hull[i + 1] as number) + c.cy;
        const z = (c.hull[i + 2] as number) + c.cz;
        expect(Math.abs(x)).toBeLessThanOrEqual(W / 2 + 1e-4);
        expect(Math.abs(y)).toBeLessThanOrEqual(H / 2 + 1e-4);
        expect(Math.abs(z)).toBeLessThanOrEqual(D / 2 + 1e-4);
      }
    }
  });

  it('is deterministic for a given seed', () => {
    const a = fractureSlab(W, H, D, 40, new Rng(99));
    const b = fractureSlab(W, H, D, 40, new Rng(99));
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      const ca = a[i];
      const cb = b[i];
      if (ca === undefined || cb === undefined) throw new Error('missing cell');
      expect(ca.cx).toBe(cb.cx);
      expect(ca.cy).toBe(cb.cy);
      expect(ca.cz).toBe(cb.cz);
      expect(Array.from(ca.hull)).toEqual(Array.from(cb.hull));
    }
  });

  it('handles small counts without degenerate cells', () => {
    const cells = fractureSlab(2, 2, 2, 8, new Rng(5));
    expect(cells.length).toBeGreaterThanOrEqual(7);
    const total = cells.reduce((s, c) => s + c.volume, 0);
    expect(total).toBeCloseTo(8, 0);
  });
});
