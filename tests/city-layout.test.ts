/**
 * DEMO 10 city-layout tests — the pure, seeded world generator:
 *   (a) same seed => byte-identical city; different seeds differ
 *   (b) road quads + leaf blocks form an EXACT partition of the root square
 *   (c) the road graph (centerlines split at every crossing) is one
 *       connected component — traffic and the camera spline rely on it
 *   (d) building stats: power-law heights (a few towers dominate), setbacks
 *       stack from the ground, four roof styles in play
 *   (e) the camera spline stays inside the city at street level
 */
import { describe, expect, it } from 'vitest';
import { generateCity, type CityLayout } from '../src/demos/city/layout';

function nodeKey(x: number, z: number): string {
  return `${Math.round(x * 100)},${Math.round(z * 100)}`;
}

function largestComponent(city: CityLayout): { size: number; total: number } {
  const adj = new Map<string, string[]>();
  for (const e of city.edges) {
    const a = nodeKey(e.ax, e.az);
    const b = nodeKey(e.bx, e.bz);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const seen = new Set<string>();
  let biggest = 0;
  for (const n of adj.keys()) {
    if (seen.has(n)) continue;
    const stack = [n];
    seen.add(n);
    let size = 0;
    while (stack.length > 0) {
      const k = stack.pop() as string;
      size++;
      for (const m of adj.get(k) ?? []) {
        if (!seen.has(m)) {
          seen.add(m);
          stack.push(m);
        }
      }
    }
    biggest = Math.max(biggest, size);
  }
  return { size: biggest, total: adj.size };
}

describe('city layout: determinism', () => {
  it('same seed produces a byte-identical city', () => {
    expect(JSON.stringify(generateCity(12345))).toBe(JSON.stringify(generateCity(12345)));
  });
  it('different seeds produce different cities', () => {
    expect(JSON.stringify(generateCity(1))).not.toBe(JSON.stringify(generateCity(2)));
  });
});

describe('city layout: partition', () => {
  it('roads + blocks exactly partition the root square (no gaps/overlaps)', () => {
    for (const seed of [11, 42, 1337, 90210]) {
      const c = generateCity(seed);
      let area = 0;
      for (const b of c.blocks) area += (b.x1 - b.x0) * (b.z1 - b.z0);
      for (const r of c.roads) area += (r.q1 - r.q0) * r.width;
      expect(Math.abs(area - c.size * c.size)).toBeLessThan(1e-4);
    }
  });
});

describe('city layout: road graph', () => {
  it('is a single connected component', () => {
    for (const seed of [11, 42, 1337]) {
      const c = generateCity(seed);
      const { size, total } = largestComponent(c);
      expect(total).toBeGreaterThan(40);
      expect(size).toBe(total);
    }
  });
  it('edges carry hierarchy levels and positive lengths', () => {
    const c = generateCity(7);
    expect(c.edges.some((e) => e.level === 0)).toBe(true);
    expect(c.edges.some((e) => e.level >= 2)).toBe(true);
    for (const e of c.edges) expect(e.length).toBeGreaterThan(0);
  });
});

describe('city layout: buildings', () => {
  const c = generateCity(11);
  it('generates a dense city with a power-law height tail', () => {
    expect(c.buildings.length).toBeGreaterThan(1500);
    const hs = c.buildings.map((b) => b.h).sort((a, b) => a - b);
    const median = hs[Math.floor(hs.length / 2)] as number;
    const tallest = hs[hs.length - 1] as number;
    expect(tallest).toBeGreaterThan(150);
    expect(tallest).toBeGreaterThan(median * 5); // a few towers dominate
  });
  it('setback segments stack from the ground to the full height', () => {
    for (const b of c.buildings) {
      expect(b.segments.length).toBeGreaterThanOrEqual(1);
      expect(b.segments[0]!.y0).toBe(0);
      expect(b.segments[b.segments.length - 1]!.y1).toBeCloseTo(b.h, 6);
      for (let i = 1; i < b.segments.length; i++) {
        expect(b.segments[i]!.y0).toBeCloseTo(b.segments[i - 1]!.y1, 6);
        expect(b.segments[i]!.w).toBeLessThanOrEqual(b.segments[i - 1]!.w + 1e-6);
      }
    }
  });
  it('uses all four roof styles and all four atlas variants', () => {
    const styles = new Set(c.buildings.map((b) => b.style));
    const variants = new Set(c.buildings.map((b) => b.variant));
    expect(styles.size).toBe(4);
    expect(variants.size).toBe(4);
    for (const b of c.buildings) {
      if (b.style === 3) expect(b.h).toBeGreaterThanOrEqual(85); // spires only on towers
    }
  });
  it('parks and empty lots exist', () => {
    expect(c.lots.some((l) => l.kind === 'park')).toBe(true);
    expect(c.lots.some((l) => l.kind === 'empty')).toBe(true);
  });
});

describe('city layout: camera spline', () => {
  it('is a closed street-level tour inside the city', () => {
    for (const seed of [11, 42, 1337]) {
      const c = generateCity(seed);
      expect(c.splinePoints.length).toBeGreaterThanOrEqual(8);
      const half = c.size / 2;
      for (const [x, y, z] of c.splinePoints) {
        expect(Math.abs(x)).toBeLessThanOrEqual(half);
        expect(Math.abs(z)).toBeLessThanOrEqual(half);
        expect(y).toBeGreaterThan(3);
        expect(y).toBeLessThan(40);
      }
    }
  });
});
