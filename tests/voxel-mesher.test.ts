/**
 * Greedy mesher verification.
 *
 * - on a pseudo-random test chunk the greedy mesher emits STRICTLY FEWER
 *   quads than the naive (1×1 per face) mesher, while producing an identical
 *   set of visible unit faces (coverage equality, quad count not required
 *   to match)
 * - a full solid chunk collapses to exactly 6 quads vs 6144 naive
 * - baked AO: an occluder next to a face darkens exactly the two adjacent
 *   corners (3 − (side1+side2+corner) mapping through AO_CURVE)
 */
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/rng';
import { Block, CHUNK } from '../src/demos/voxel/blocks';
import { AO_CURVE, meshChunk, PAD, padIndex, type QuadRecord } from '../src/demos/voxel/mesher';

/* ------------------------------- helpers -------------------------------- */

function emptyPadded(): Uint8Array {
  return new Uint8Array(PAD * PAD * PAD);
}

/** random stone/air interior (margin stays air) */
function randomPadded(seed: number, fill = 0.45): Uint8Array {
  const rng = mulberry32(seed);
  const p = emptyPadded();
  for (let z = 0; z < CHUNK; z++) {
    for (let y = 0; y < CHUNK; y++) {
      for (let x = 0; x < CHUNK; x++) {
        p[padIndex(x, y, z)] = rng() < fill ? Block.Stone : Block.Air;
      }
    }
  }
  return p;
}

/** expand emitted quads into the set of unit visible faces they cover */
function coverage(quads: readonly QuadRecord[]): Set<string> {
  const out = new Set<string>();
  for (const q of quads) {
    for (let dv = 0; dv < q.h; dv++) {
      for (let du = 0; du < q.w; du++) {
        out.add(`${q.pass}:${q.axis}:${q.dir}:${q.a}:${q.u + du}:${q.v + dv}`);
      }
    }
  }
  return out;
}

/* --------------------------------- tests -------------------------------- */

describe('greedy mesher', () => {
  it('emits strictly fewer quads than naive with identical face coverage', () => {
    for (const seed of [3, 19, 271]) {
      const padded = randomPadded(seed);
      const greedyQuads: QuadRecord[] = [];
      const naiveQuads: QuadRecord[] = [];
      meshChunk(padded, { quads: greedyQuads });
      meshChunk(padded, { greedy: false, quads: naiveQuads });

      expect(greedyQuads.length).toBeGreaterThan(0);
      expect(greedyQuads.length).toBeLessThan(naiveQuads.length);

      const covGreedy = coverage(greedyQuads);
      const covNaive = coverage(naiveQuads);
      // every naive face is covered greedily, and greedy adds nothing extra
      expect(covGreedy.size).toBe(covNaive.size);
      for (const key of covNaive) expect(covGreedy.has(key)).toBe(true);
    }
  });

  it('collapses a full solid chunk to 6 quads (naive: 6144)', () => {
    const padded = emptyPadded();
    for (let z = 0; z < CHUNK; z++) {
      for (let y = 0; y < CHUNK; y++) {
        for (let x = 0; x < CHUNK; x++) {
          padded[padIndex(x, y, z)] = Block.Stone;
        }
      }
    }
    const greedyQuads: QuadRecord[] = [];
    const naiveQuads: QuadRecord[] = [];
    const mesh = meshChunk(padded, { quads: greedyQuads });
    meshChunk(padded, { greedy: false, quads: naiveQuads });

    expect(greedyQuads.length).toBe(6);
    expect(naiveQuads.length).toBe(6 * CHUNK * CHUNK);
    expect(coverage(greedyQuads)).toEqual(coverage(naiveQuads));
    expect(mesh.opaque).not.toBeNull();
    expect(mesh.opaque?.positions.length).toBe(6 * 4 * 3);
  });

  it('produces no faces for an all-air chunk', () => {
    const mesh = meshChunk(emptyPadded());
    expect(mesh.opaque).toBeNull();
    expect(mesh.transparent).toBeNull();
  });
});

describe('baked ambient occlusion', () => {
  /** aos of every vertex whose normal is (0,1,0) at height y=1 */
  function topFaceAOs(padded: Uint8Array): number[] {
    const mesh = meshChunk(padded);
    const m = mesh.opaque;
    expect(m).not.toBeNull();
    const out: number[] = [];
    const n = m!.normals;
    const p = m!.positions;
    for (let i = 0; i < m!.aos.length; i++) {
      if (n[i * 3 + 1] === 1 && p[i * 3 + 1] === 1) out.push(m!.aos[i] as number);
    }
    return out;
  }

  /** sorted float comparison tolerant of Float32 quantization */
  function expectAos(actual: number[], expected: readonly (number | undefined)[]): void {
    const a = [...actual].sort((x, y) => x - y);
    const e = [...expected].sort((x, y) => (x ?? 0) - (y ?? 0));
    expect(a.length).toBe(e.length);
    a.forEach((v, i) => expect(v).toBeCloseTo(e[i] ?? 0, 5));
  }

  it('gives an isolated block full light on every face vertex', () => {
    const padded = emptyPadded();
    padded[padIndex(0, 0, 0)] = Block.Stone;
    const mesh = meshChunk(padded);
    for (const ao of mesh.opaque!.aos) expect(ao).toBe(AO_CURVE[3]);
  });

  it('darkens exactly the two corners adjacent to one side occluder', () => {
    const padded = emptyPadded();
    padded[padIndex(0, 0, 0)] = Block.Stone;
    padded[padIndex(1, 1, 0)] = Block.Stone; // beside the +y face, +x side
    expectAos(topFaceAOs(padded), [AO_CURVE[2], AO_CURVE[2], AO_CURVE[3], AO_CURVE[3]]);
  });

  it('drops a corner to full occlusion when boxed in (side1 && side2)', () => {
    const padded = emptyPadded();
    padded[padIndex(0, 0, 0)] = Block.Stone;
    padded[padIndex(1, 1, 0)] = Block.Stone; // side1
    padded[padIndex(0, 1, 1)] = Block.Stone; // side2
    padded[padIndex(1, 1, 1)] = Block.Stone; // corner
    // one corner fully occluded (0.45), two corners single-sided (0.85), one free
    expectAos(topFaceAOs(padded), [AO_CURVE[0], AO_CURVE[2], AO_CURVE[2], AO_CURVE[3]]);
  });
});

/* --------------------- triangle emission sanity (cv[3] regression) ------ */

describe('triangle emission', () => {
  it('every emitted triangle is non-degenerate and axis-planar', () => {
    const padded = randomPadded(424242);
    const mesh = meshChunk(padded);
    let total = 0;
    for (const g of [mesh.opaque, mesh.transparent]) {
      if (g === null) continue;
      const pa = g.positions;
      const ia = g.indices;
      for (let t = 0; t + 2 < ia.length; t += 3) {
        total++;
        const a = (ia[t] as number) * 3;
        const b = (ia[t + 1] as number) * 3;
        const c = (ia[t + 2] as number) * 3;
        const span = [0, 1, 2].map(
          (k) =>
            Math.max(pa[a + k] as number, pa[b + k] as number, pa[c + k] as number) -
            Math.min(pa[a + k] as number, pa[b + k] as number, pa[c + k] as number),
        );
        const flat = span.filter((s) => s === 0).length;
        expect(flat).toBe(1); // exactly one zero-span axis; 2+ => degenerate
      }
    }
    expect(total).toBeGreaterThan(0);
  });
});
