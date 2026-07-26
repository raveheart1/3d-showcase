/**
 * DEMO 5 terrain manager — infinite tiles around the aircraft in 4 LOD
 * rings (each ring 2× coarser), generated in a WorkerPool, LRU-cached, with
 * deterministic hashed scatter on the two finest rings.
 *
 * Layout: ring r has tiles of 512·2ʳ meters in a full (non-hollow) grid of
 * Nᵣ×Nᵣ centered on the aircraft's tile in that ring's grid. Coarser rings
 * run UNDER finer ones (dropped by ring·3.5 m) so boundary mismatches never
 * open holes; tile skirts hide the vertical seams; fog swallows the far pop.
 * New tiles sink in from below instead of popping.
 *
 * Cache: at most `capacity` tiles live; anything outside the needed set is
 * evicted least-recently-touched first (geometry released + disposed,
 * scatter slots freed). Stale worker replies (quality change) drop via gen.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh, type Material } from 'three';
import type { DemoContext } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { Rng } from '../../core/rng';
import { WorkerPool, defaultPoolSize } from '../../core/workers';
import { fieldNormal, WATER_LEVEL, smoothstep, type HeightField } from './heightfield';
import type { ScatterField, ScatterHandle } from './scatter';
import type { TileReply, TileRequest } from './terrain.worker';

export interface TerrainQualitySpec {
  /** grid side length (odd) per ring — ring coverage = grid · 512·2ʳ meters */
  ringGrids: readonly number[];
  /** vertex resolution per tile edge per ring */
  ringRes: readonly number[];
  /** linear fog far distance (m) — ring 3 coverage always exceeds it */
  fogFar: number;
  /** scatter candidates tried per fine-ring tile */
  scatterPerTile: number;
}

export const TERRAIN_QUALITY: Readonly<Record<QualityLevel, TerrainQualitySpec>> = {
  low: { ringGrids: [3, 5, 5, 5], ringRes: [33, 17, 17, 9], fogFar: 6000, scatterPerTile: 30 },
  medium: { ringGrids: [5, 5, 5, 5], ringRes: [49, 25, 17, 9], fogFar: 7500, scatterPerTile: 48 },
  high: { ringGrids: [5, 7, 7, 7], ringRes: [65, 33, 25, 13], fogFar: 9000, scatterPerTile: 70 },
  ultra: { ringGrids: [7, 7, 7, 7], ringRes: [97, 49, 25, 13], fogFar: 10000, scatterPerTile: 95 },
};

export const RING_COUNT = 4;
export const BASE_TILE_SIZE = 512; // meters, ring 0

export function ringTileSize(ring: number): number {
  return BASE_TILE_SIZE * (1 << ring);
}

/** coarser rings sink under finer ones to kill overlap z-fighting */
function ringDrop(ring: number): number {
  return ring * 3.5;
}

interface TileRecord {
  key: string;
  ring: number;
  tx: number;
  tz: number;
  ready: boolean;
  mesh: Mesh | null;
  scatter: ScatterHandle[];
  bornAt: number;
  touched: number;
}

function tileSeed(seed: number, ring: number, tx: number, tz: number): number {
  let h = seed | 0;
  h = Math.imul(h ^ Math.imul(tx, 0x27d4eb2d), 0x85ebca6b);
  h = Math.imul(h ^ Math.imul(tz, 0x165667b1), 0xc2b2ae35);
  h = Math.imul(h ^ Math.imul(ring + 1, 0x9e3779b1), 0x27d4eb2d);
  return (h ^ (h >>> 15)) >>> 0;
}

export class TerrainManager {
  readonly group = new Group();
  private tiles = new Map<string, TileRecord>();
  private gen = 0;
  private spec: TerrainQualitySpec;
  private frame = 0;
  private pool: WorkerPool;

  constructor(
    private ctx: DemoContext,
    private hf: HeightField,
    private scatter: ScatterField,
    private material: Material,
    private worldSeed: number,
  ) {
    this.spec = TERRAIN_QUALITY[ctx.quality];
    this.pool = new WorkerPool(
      () => new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' }),
      Math.min(8, defaultPoolSize()),
    );
    ctx.signal.addEventListener('abort', () => this.pool.terminate(), { once: true });
  }

  get loaded(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (t.ready) n++;
    return n;
  }

  get pending(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (!t.ready) n++;
    return n;
  }

  /** tiles alive (capacity bound for the LRU) */
  private get capacity(): number {
    let c = 0;
    for (const g of this.spec.ringGrids) c += g * g;
    return c + 8; // small margin for in-flight replacements
  }

  /** ring grid side length per ring, exposed for the debug hook */
  get ringGrids(): readonly number[] {
    return this.spec.ringGrids;
  }

  /** warm the tiles immediately around a point; resolves when the innermost
   *  3×3 of ring 0 is ready (fast) — everything else streams in */
  async warmup(cx: number, cz: number): Promise<void> {
    this.ensureAround(cx, cz);
    const gen = this.gen;
    const needed: string[] = [];
    const size = ringTileSize(0);
    const ttx = Math.floor(cx / size);
    const ttz = Math.floor(cz / size);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) needed.push(`0:${ttx + dx}:${ttz + dz}`);
    }
    while (!this.ctx.signal.aborted && gen === this.gen) {
      let done = 0;
      for (const key of needed) {
        const t = this.tiles.get(key);
        if (t?.ready) done++;
      }
      if (done === needed.length) return;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  setQuality(level: QualityLevel): void {
    this.spec = TERRAIN_QUALITY[level];
    this.gen++; // stale worker replies die
    for (const tile of this.tiles.values()) this.destroyTile(tile);
    this.tiles.clear();
  }

  /** per-frame: keep the 4 rings centered on (cx, cz), stream, evict, sink */
  update(cx: number, cz: number, elapsed: number): void {
    this.frame++;
    this.ensureAround(cx, cz);
    // sink-in animation
    for (const tile of this.tiles.values()) {
      if (!tile.ready || tile.mesh === null) continue;
      const k = (elapsed - tile.bornAt) / 0.6;
      if (k >= 1) {
        const y = -ringDrop(tile.ring);
        if (tile.mesh.position.y !== y) tile.mesh.position.y = y;
      } else {
        const depth = 8 + tile.ring * 6;
        tile.mesh.position.y = -ringDrop(tile.ring) - (1 - k) * depth;
      }
    }
  }

  private ensureAround(cx: number, cz: number): void {
    const gen = this.gen;
    const needed = new Set<string>();
    const queue: { key: string; ring: number; tx: number; tz: number; d2: number }[] = [];

    for (let ring = 0; ring < RING_COUNT; ring++) {
      const size = ringTileSize(ring);
      const half = (this.spec.ringGrids[ring] as number) >> 1;
      const ctx0 = Math.floor(cx / size);
      const ctz0 = Math.floor(cz / size);
      for (let dz = -half; dz <= half; dz++) {
        for (let dx = -half; dx <= half; dx++) {
          const tx = ctx0 + dx;
          const tz = ctz0 + dz;
          const key = `${ring}:${tx}:${tz}`;
          needed.add(key);
          const existing = this.tiles.get(key);
          if (existing !== undefined) {
            existing.touched = this.frame;
            continue;
          }
          queue.push({ key, ring, tx, tz, d2: dx * dx + dz * dz });
        }
      }
    }

    // nearest-first, finest-first streaming
    queue.sort((a, b) => a.ring - b.ring || a.d2 - b.d2);
    const inFlightBudget = this.pool.size * 3 - this.pending;
    for (let i = 0; i < queue.length && i < inFlightBudget; i++) {
      const q = queue[i] as { key: string; ring: number; tx: number; tz: number; d2: number };
      const rec: TileRecord = {
        key: q.key,
        ring: q.ring,
        tx: q.tx,
        tz: q.tz,
        ready: false,
        mesh: null,
        scatter: [],
        bornAt: 0,
        touched: this.frame,
      };
      this.tiles.set(q.key, rec);
      const req: TileRequest = {
        kind: 'tile',
        seed: this.worldSeed,
        tx: q.tx,
        tz: q.tz,
        ring: q.ring,
        res: this.spec.ringRes[q.ring] as number,
        size: ringTileSize(q.ring),
        skirtDepth: Math.max(6, ringTileSize(q.ring) / 48),
      };
      this.pool
        .exec<TileReply>(req)
        .then((reply) => this.onTile(reply, gen))
        .catch(() => {
          // terminated pool (dispose) or worker failure — drop the record so
          // a later update can retry
          if (this.gen === gen) this.tiles.delete(q.key);
        });
    }

    // LRU eviction beyond capacity
    if (this.tiles.size > this.capacity) {
      const evictable: TileRecord[] = [];
      for (const tile of this.tiles.values()) {
        if (!needed.has(tile.key)) evictable.push(tile);
      }
      evictable.sort((a, b) => a.touched - b.touched);
      for (const tile of evictable) {
        if (this.tiles.size <= this.capacity) break;
        this.tiles.delete(tile.key);
        this.destroyTile(tile);
      }
    }
  }

  private onTile(reply: TileReply, gen: number): void {
    if (gen !== this.gen || this.ctx.signal.aborted) return;
    const key = `${reply.ring}:${reply.tx}:${reply.tz}`;
    const tile = this.tiles.get(key);
    if (tile === undefined || tile.ready) return;

    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(reply.positions, 3));
    geo.setAttribute('normal', new BufferAttribute(reply.normals, 3));
    geo.setAttribute('color', new BufferAttribute(reply.colors, 3));
    geo.setIndex(new BufferAttribute(reply.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new Mesh(geo, this.material);
    mesh.position.y = -ringDrop(tile.ring) - (8 + tile.ring * 6);
    this.group.add(mesh);
    tile.mesh = mesh;
    tile.ready = true;
    tile.bornAt = this.elapsedNow();

    // deterministic hashed scatter on the two fine rings
    if (tile.ring <= 1) this.populateScatter(tile);
  }

  /** overwritten by the demo so sink-in timestamps share the sim clock */
  elapsedNow(): number {
    return performance.now() / 1000;
  }

  private populateScatter(tile: TileRecord): void {
    const size = ringTileSize(tile.ring);
    const x0 = tile.tx * size;
    const z0 = tile.tz * size;
    const rng = new Rng(tileSeed(this.worldSeed, tile.ring, tile.tx, tile.tz));
    const candidates = this.spec.scatterPerTile;
    for (let n = 0; n < candidates; n++) {
      const x = x0 + rng.next() * size;
      const z = z0 + rng.next() * size;
      const h = this.hf.height(x, z);
      if (h < WATER_LEVEL + 2 || h > 850) continue;
      const normal = fieldNormal(this.hf, x, z, 2.5);
      const moist = this.hf.moisture(x, z);
      const r = rng.next();
      const flatEnough = normal.ny > 0.8;
      const treeScore = moist * (flatEnough ? 1 : 0) * smoothstep(650, 250, h);
      if (treeScore > 0.22 && r < treeScore) {
        const s = rng.range(1.3, 2.8);
        const g = rng.range(0.75, 1.15);
        const handle = this.scatter.addTree(
          x, h - 0.1, z,
          rng.next() * Math.PI * 2,
          s,
          [0.13 * g + 0.06, 0.38 * g, 0.11 * g + 0.03],
        );
        if (handle !== null) tile.scatter.push(handle);
      } else if (normal.ny < 0.93 || h > 480) {
        if (r < 0.5) {
          const g = rng.range(0.75, 1.05);
          const handle = this.scatter.addRock(
            x, h - 0.15, z,
            rng.next() * Math.PI * 2,
            rng.range(0.5, 2.4), rng.range(0.4, 1.0), rng.range(0.5, 2.4),
            [0.42 * g, 0.4 * g, 0.38 * g],
          );
          if (handle !== null) tile.scatter.push(handle);
        }
      }
    }
  }

  private destroyTile(tile: TileRecord): void {
    for (const h of tile.scatter) this.scatter.remove(h);
    tile.scatter = [];
    if (tile.mesh !== null) {
      this.group.remove(tile.mesh);
      const geo = tile.mesh.geometry;
      this.ctx.tracker.release(geo);
      geo.dispose();
      tile.mesh = null;
    }
  }
}
