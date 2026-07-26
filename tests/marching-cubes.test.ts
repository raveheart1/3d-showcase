/**
 * Marching-cubes verification.
 *
 * - generated tables: 256 cases, ≤5 triangles each, -1 terminated, edges sane
 * - plane field: vertices land exactly on the plane (linear interpolation —
 *   midpoint placement would fail this)
 * - single sphere: closed 2-manifold (every edge shared by exactly two
 *   oppositely wound triangles), Euler χ = V − E + F = 2, signed volume ≈
 *   4/3 π r³, outward normals aligned with the analytic gradient
 * - two fused spheres and a negative-ball carve: still χ = 2 manifolds
 * - random smooth fields on several seeds: cross-cell consistent, closed
 */
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/rng';
import {
  generateMcTables,
  makeMetaballField,
  polygonizeField,
  TRI_TABLE_STRIDE,
  type McResult,
} from '../src/demos/metaballs/marching-cubes';

/* ------------------------------- helpers -------------------------------- */

function sampleField(
  n: number,
  origin: number,
  h: number,
  fn: (x: number, y: number, z: number) => number,
): Float32Array {
  const s = n + 1;
  const field = new Float32Array(s * s * s);
  for (let z = 0; z < s; z++) {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        field[x + s * (y + s * z)] = fn(origin + x * h, origin + y * h, origin + z * h);
      }
    }
  }
  return field;
}

/** every undirected edge: { count, winding } — manifold needs count 2, wind 0 */
function edgeStats(mesh: McResult): Map<number, { count: number; wind: number }> {
  const edges = new Map<number, { count: number; wind: number }>();
  const add = (a: number, b: number): void => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * 0x100000000 + hi;
    const e = edges.get(key) ?? { count: 0, wind: 0 };
    e.count++;
    e.wind += a < b ? 1 : -1;
    edges.set(key, e);
  };
  for (let t = 0; t < mesh.triCount; t++) {
    const a = mesh.indices[t * 3] as number;
    const b = mesh.indices[t * 3 + 1] as number;
    const c = mesh.indices[t * 3 + 2] as number;
    add(a, b);
    add(b, c);
    add(c, a);
  }
  return edges;
}

function expectClosedManifold(mesh: McResult): void {
  expect(mesh.triCount).toBeGreaterThan(0);
  const edges = edgeStats(mesh);
  expect(edges.size).toBeGreaterThan(0);
  for (const { count, wind } of edges.values()) {
    expect(count).toBe(2);
    expect(wind).toBe(0);
  }
}

function eulerCharacteristic(mesh: McResult): number {
  const edges = edgeStats(mesh);
  return mesh.vertexCount - edges.size + mesh.triCount;
}

/** Σ dot(v0, cross(v1, v2)) / 6 — positive when triangles wind outward */
function signedVolume(mesh: McResult): number {
  let vol = 0;
  const p = mesh.positions;
  for (let t = 0; t < mesh.triCount; t++) {
    const a = (mesh.indices[t * 3] as number) * 3;
    const b = (mesh.indices[t * 3 + 1] as number) * 3;
    const c = (mesh.indices[t * 3 + 2] as number) * 3;
    const ax = p[a] as number;
    const ay = p[a + 1] as number;
    const az = p[a + 2] as number;
    const bx = p[b] as number;
    const by = p[b + 1] as number;
    const bz = p[b + 2] as number;
    const cx = p[c] as number;
    const cy = p[c + 1] as number;
    const cz = p[c + 2] as number;
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return vol / 6;
}

/* -------------------------------- tables -------------------------------- */

describe('marching-cubes table generation', () => {
  const tables = generateMcTables();

  it('has a 256-entry edge table and 256×16 triangle table', () => {
    expect(tables.edgeTable.length).toBe(256);
    expect(tables.triTable.length).toBe(256 * TRI_TABLE_STRIDE);
    expect(tables.triCount.length).toBe(256);
  });

  it('stays within the classic 5-triangle budget for all 256 cases', () => {
    let maxTris = 0;
    for (let m = 0; m < 256; m++) {
      const tris = tables.triCount[m] as number;
      maxTris = Math.max(maxTris, tris);
      expect(tris).toBeLessThanOrEqual(5);
      // row is -1 terminated right after the last triangle
      const base = m * TRI_TABLE_STRIDE;
      if (tris * 3 < TRI_TABLE_STRIDE) {
        expect(tables.triTable[base + tris * 3]).toBe(-1);
      }
      for (let k = 0; k < tris * 3; k++) {
        const e = tables.triTable[base + k] as number;
        expect(e).toBeGreaterThanOrEqual(0);
        expect(e).toBeLessThan(12);
        // every referenced edge is actually crossed in this case
        expect(((tables.edgeTable[m] as number) >> e) & 1).toBe(1);
      }
    }
    expect(maxTris).toBeGreaterThan(0);
  });

  it('marks the right edges crossed for elementary cases', () => {
    expect(tables.edgeTable[0]).toBe(0);
    expect(tables.edgeTable[255]).toBe(0);
    expect(tables.triCount[0]).toBe(0);
    expect(tables.triCount[255]).toBe(0);
    // corner 0 inside: edges 0 (x), 4 (y), 8 (z) crossed, one triangle
    expect(tables.edgeTable[1]).toBe((1 << 0) | (1 << 4) | (1 << 8));
    expect(tables.triCount[1]).toBe(1);
    expect(tables.triCount[254]).toBe(1);
    // adjacent pair (corners 0+1): quad → 2 triangles
    expect(tables.triCount[0b00000011]).toBe(2);
  });
});

/* ---------------------------- polygonization ---------------------------- */

describe('polygonizeField', () => {
  it('places vertices exactly on a plane field (linear interpolation)', () => {
    // f is exactly linear along every edge: correct t lands on f == 0 to
    // within float rounding; midpoint placement would sit at (fa+fb)/2 ≠ 0.
    const n = 6;
    const origin = -1;
    const h = 2 / n;
    const fn = (x: number, y: number, z: number): number => x + 0.37 * y - 0.53 * z - 0.11;
    const field = sampleField(n, origin, h, fn);
    const mesh = polygonizeField({ n, origin, h, iso: 0, field });
    expect(mesh.vertexCount).toBeGreaterThan(0);
    expect(mesh.triCount).toBeGreaterThan(0);
    for (let i = 0; i < mesh.vertexCount; i++) {
      const x = mesh.positions[i * 3] as number;
      const y = mesh.positions[i * 3 + 1] as number;
      const z = mesh.positions[i * 3 + 2] as number;
      expect(Math.abs(fn(x, y, z))).toBeLessThan(1e-5);
    }
  });

  it('polygonizes a single sphere to a closed manifold with χ = 2', () => {
    const n = 24;
    const origin = -1.5;
    const h = 3 / n;
    const r = 1.0;
    const cx = 0.13;
    const cy = -0.07;
    const cz = 0.05;
    const fn = (x: number, y: number, z: number): number =>
      (r * r) / ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2);
    const field = sampleField(n, origin, h, fn);
    const mesh = polygonizeField({ n, origin, h, iso: 1, field, fieldFn: fn });

    expectClosedManifold(mesh);
    expect(eulerCharacteristic(mesh)).toBe(2);

    // discretized volume within 8% of the analytic sphere
    const vol = signedVolume(mesh);
    expect(vol).toBeGreaterThan(0); // outward winding
    expect(Math.abs(vol - (4 / 3) * Math.PI * r ** 3)).toBeLessThan(0.08 * (4 / 3) * Math.PI);

    // normals from the analytic gradient point radially outward
    for (let i = 0; i < mesh.vertexCount; i++) {
      const px = (mesh.positions[i * 3] as number) - cx;
      const py = (mesh.positions[i * 3 + 1] as number) - cy;
      const pz = (mesh.positions[i * 3 + 2] as number) - cz;
      const inv = 1 / Math.hypot(px, py, pz);
      const dot =
        (mesh.normals[i * 3] as number) * px * inv +
        (mesh.normals[i * 3 + 1] as number) * py * inv +
        (mesh.normals[i * 3 + 2] as number) * pz * inv;
      expect(dot).toBeGreaterThan(0.9);
    }
  });

  it('fuses two overlapping spheres into one χ = 2 blob', () => {
    const n = 28;
    const origin = -1.75;
    const h = 3.5 / n;
    const balls = new Float32Array([
      -0.55, 0, 0, 0.75,
      0.55, 0, 0, 0.75,
    ]);
    const fn = makeMetaballField(balls);
    const field = sampleField(n, origin, h, fn);
    const mesh = polygonizeField({ n, origin, h, iso: 1, field, fieldFn: fn });
    expectClosedManifold(mesh);
    // two disjoint spheres would give χ = 4; fused is one component
    expect(eulerCharacteristic(mesh)).toBe(2);
  });

  it('carves holes with a negative-radius ball without breaking the mesh', () => {
    const n = 28;
    const origin = -1.75;
    const h = 3.5 / n;
    const balls = new Float32Array([
      0, 0, 0, 1.1, // host blob
      0.95, 0, 0, -0.55, // breaking the surface → dimple, genus 0
    ]);
    const fn = makeMetaballField(balls);
    const field = sampleField(n, origin, h, fn);
    const mesh = polygonizeField({ n, origin, h, iso: 1, field, fieldFn: fn });
    expectClosedManifold(mesh);
    expect(eulerCharacteristic(mesh)).toBe(2);
  });

  it('keeps random smooth fields closed and consistent across cells', () => {
    for (const seed of [7, 42, 1337]) {
      const n = 8;
      const origin = -1.2;
      const h = 2.4 / n;
      const rng = mulberry32(seed);
      const s = n + 1;
      const field = new Float32Array(s * s * s);
      for (let z = 0; z < s; z++) {
        for (let y = 0; y < s; y++) {
          for (let x = 0; x < s; x++) {
            const wx = origin + x * h;
            const wy = origin + y * h;
            const wz = origin + z * h;
            const d2 = wx * wx + wy * wy + wz * wz;
            // radial falloff forces every boundary corner outside: the
            // surfaces close inside the domain
            field[x + s * (y + s * z)] = rng() * 2 - 1 - d2 * 1.4;
          }
        }
      }
      const mesh = polygonizeField({ n, origin, h, iso: 0.1, field });
      expectClosedManifold(mesh);
      // χ is even for closed orientable surfaces (2, 0, −2, …)
      expect(eulerCharacteristic(mesh) % 2).toBe(0);
    }
  });

  it('reuses caller buffers when capacity suffices', () => {
    const n = 12;
    const origin = -1.5;
    const h = 3 / n;
    const fn = (x: number, y: number, z: number): number => 1 / (x * x + y * y + z * z);
    const field = sampleField(n, origin, h, fn);
    const first = polygonizeField({ n, origin, h, iso: 1, field });
    const big = {
      positions: new Float32Array(first.positions.length + 300),
      normals: new Float32Array(first.normals.length + 300),
      indices: new Uint32Array(first.indices.length + 300),
    };
    const second = polygonizeField({ n, origin, h, iso: 1, field, out: big });
    expect(second.positions).toBe(big.positions);
    expect(second.indices).toBe(big.indices);
    expect(second.vertexCount).toBe(first.vertexCount);
    expect(second.triCount).toBe(first.triCount);
  });
});
