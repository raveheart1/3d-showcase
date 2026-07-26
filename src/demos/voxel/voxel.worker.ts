/**
 * Voxel chunk worker — the only CPU-side world builder for DEMO 4. Runs in a
 * WorkerPool; two job kinds:
 *
 *   gen  { cx, cy, cz, seed, edits? } -> the chunk's 32³ Uint8Array of block
 *        ids (terrain from worldgen, then the persisted edit diff applied).
 *        Transferred, not copied.
 *   mesh { cx, cy, cz, padded } -> greedy-meshed geometry for the chunk, from
 *        a 34³ padded block snapshot the main thread assembled (one-voxel
 *        margin of neighbor data for culling + AO). Opaque and transparent
 *        passes come back as separate buffer sets, all transferred.
 *
 * The world generator is cached per seed so consecutive gen jobs in the same
 * worker reuse the noise closures.
 */
import { CHUNK } from './blocks';
import { meshChunk, type MeshBuffers } from './mesher';
import { createWorld, type WorldFields } from './worldgen';

export interface GenRequest {
  kind: 'gen';
  cx: number;
  cy: number;
  cz: number;
  seed: number;
  /** flattened [index, blockId, ...] persisted edits */
  edits?: number[];
}

export interface MeshRequest {
  kind: 'mesh';
  cx: number;
  cy: number;
  cz: number;
  /** 34³ Uint8Array (padIndex layout) transferred from the main thread */
  padded: ArrayBuffer;
}

export type VoxelRequest = GenRequest | MeshRequest;

export interface GenReply {
  ok: true;
  kind: 'gen';
  cx: number;
  cy: number;
  cz: number;
  blocks: ArrayBuffer;
}

export interface GeomData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  tiles: Float32Array;
  aos: Float32Array;
  emissive: Float32Array;
  indices: Uint32Array;
}

export interface MeshReply {
  ok: true;
  kind: 'mesh';
  cx: number;
  cy: number;
  cz: number;
  opaque: GeomData | null;
  transparent: GeomData | null;
}

export type VoxelReply = GenReply | MeshReply | { ok: false; error: string };

let cachedSeed = -1;
let cachedWorld: WorldFields | null = null;

function worldFor(seed: number): WorldFields {
  if (cachedWorld === null || cachedSeed !== seed) {
    cachedWorld = createWorld(seed);
    cachedSeed = seed;
  }
  return cachedWorld;
}

function doGen(req: GenRequest): GenReply {
  const world = worldFor(req.seed);
  const blocks = new Uint8Array(CHUNK * CHUNK * CHUNK);
  world.generate(req.cx, req.cy, req.cz, blocks);
  const edits = req.edits;
  if (edits !== undefined) {
    for (let i = 0; i + 1 < edits.length; i += 2) {
      blocks[edits[i] as number] = edits[i + 1] as number;
    }
  }
  return { ok: true, kind: 'gen', cx: req.cx, cy: req.cy, cz: req.cz, blocks: blocks.buffer };
}

function geomOf(m: MeshBuffers | null): GeomData | null {
  if (m === null) return null;
  return {
    positions: m.positions,
    normals: m.normals,
    uvs: m.uvs,
    tiles: m.tiles,
    aos: m.aos,
    emissive: m.emissive,
    indices: m.indices,
  };
}

function doMesh(req: MeshRequest): MeshReply {
  const padded = new Uint8Array(req.padded);
  const mesh = meshChunk(padded);
  return {
    ok: true,
    kind: 'mesh',
    cx: req.cx,
    cy: req.cy,
    cz: req.cz,
    opaque: geomOf(mesh.opaque),
    transparent: geomOf(mesh.transparent),
  };
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<VoxelRequest>) => void) | null;
  postMessage(message: VoxelReply, transfer: Transferable[]): void;
};

scope.onmessage = (e: MessageEvent<VoxelRequest>) => {
  try {
    const req = e.data;
    if (req.kind === 'gen') {
      const r = doGen(req);
      scope.postMessage(r, [r.blocks]);
    } else {
      const r = doMesh(req);
      const transfers: Transferable[] = [];
      for (const g of [r.opaque, r.transparent]) {
        if (g === null) continue;
        transfers.push(
          g.positions.buffer,
          g.normals.buffer,
          g.uvs.buffer,
          g.tiles.buffer,
          g.aos.buffer,
          g.emissive.buffer,
          g.indices.buffer,
        );
      }
      scope.postMessage(r, transfers);
    }
  } catch (err) {
    scope.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
