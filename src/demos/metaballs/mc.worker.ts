/**
 * Metaball polygonizer worker. Owns the marching-cubes tables and the field
 * grid; receives the ball list plus one transferable buffer set per request,
 * fills it, and transfers it back. The main thread ping-pongs two buffer
 * sets, so the worker always has one while the other is being rendered —
 * no frame ever waits on the polygonizer.
 *
 * Request:  { seq, n, origin, h, iso, balls: Float32Array(x,y,z,signedR …),
 *             positions, normals, indices (ArrayBuffers, transferred in) }
 * Reply:    { seq, vertexCount, triCount, ms,
 *             positions, normals, indices (transferred back) }
 * When the transferred capacity is too small the worker allocates bigger
 * buffers and returns those instead (the main thread adopts the new sizes).
 */
import {
  getMcTables,
  makeMetaballField,
  polygonizeField,
  type McBuffers,
} from './marching-cubes';

export interface McWorkerRequest {
  seq: number;
  n: number;
  origin: number;
  h: number;
  iso: number;
  balls: Float32Array;
  positions: ArrayBuffer;
  normals: ArrayBuffer;
  indices: ArrayBuffer;
}

export interface McWorkerReply {
  seq: number;
  vertexCount: number;
  triCount: number;
  ms: number;
  positions: ArrayBuffer;
  normals: ArrayBuffer;
  indices: ArrayBuffer;
}

const tables = getMcTables();

let gridN = -1;
let fieldGrid: Float32Array | null = null;

function fieldFor(n: number): Float32Array {
  if (gridN !== n || fieldGrid === null) {
    gridN = n;
    fieldGrid = new Float32Array((n + 1) ** 3);
  }
  return fieldGrid as Float32Array;
}

function handle(req: McWorkerRequest): McWorkerReply {
  const t0 = performance.now();
  const { n, origin, h, iso, balls } = req;
  const s = n + 1;
  const field = fieldFor(n);
  const fn = makeMetaballField(balls);
  for (let z = 0; z < s; z++) {
    const wz = origin + z * h;
    for (let y = 0; y < s; y++) {
      const wy = origin + y * h;
      const row = s * (y + s * z);
      for (let x = 0; x < s; x++) {
        field[row + x] = fn(origin + x * h, wy, wz);
      }
    }
  }

  const out: McBuffers = {
    positions: new Float32Array(req.positions),
    normals: new Float32Array(req.normals),
    indices: new Uint32Array(req.indices),
  };
  const mesh = polygonizeField({ n, origin, h, iso, field, tables, fieldFn: fn, out });
  const reply: McWorkerReply = {
    seq: req.seq,
    vertexCount: mesh.vertexCount,
    triCount: mesh.triCount,
    ms: performance.now() - t0,
    positions: mesh.positions.buffer as ArrayBuffer,
    normals: mesh.normals.buffer as ArrayBuffer,
    indices: mesh.indices.buffer as ArrayBuffer,
  };
  return reply;
}

self.onmessage = (e: MessageEvent<McWorkerRequest>) => {
  const reply = handle(e.data);
  (self as unknown as Worker).postMessage(reply, [
    reply.positions,
    reply.normals,
    reply.indices,
  ]);
};
