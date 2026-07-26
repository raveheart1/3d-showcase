/**
 * Greedy mesher with baked ambient occlusion — pure TypeScript, no three.js,
 * no DOM. Imported by the chunk worker AND the vitest suite.
 *
 * Six directional sweeps (±x, ±y, ±z). Per slice a 32×32 mask of visible
 * faces is built, then adjacent cells merge into the largest possible quads.
 *
 * AO per face vertex (the classic 0fps algorithm): sample the three blocks
 * touching that corner on the face's outward side — side1, side2, and the
 * diagonal corner. side1 && side2 => occlusion 0, else 3 − (s1+s2+corner).
 * Occlusion 0..3 maps to brightness 0.45 / 0.65 / 0.85 / 1.0 in the aAO
 * vertex attribute.
 *
 * The two details that make it look right:
 *  (a) quads merge ONLY when block id AND all four AO values match (plus
 *      emissive / water-lowering flags) — otherwise lighting seams appear;
 *  (b) when ao[0]+ao[2] > ao[1]+ao[3] the quad's triangulation diagonal is
 *      flipped — kills the diagonal interpolation seam on anisotropic AO.
 *
 * Water surface + side tops are lowered 0.1 so the sea reads as a surface.
 */
import { CHUNK, EMISSIVE, LIQUID, OPAQUE, faceTile, occludes } from './blocks';

export const PAD = CHUNK + 2; // 34 — one-voxel margin of neighbor data
export const padIndex = (x: number, y: number, z: number): number =>
  x + 1 + PAD * (y + 1 + PAD * (z + 1));

/** brightness per AO level 0..3, baked into the aAO attribute */
export const AO_CURVE: readonly number[] = [0.45, 0.65, 0.85, 1.0];

const S = CHUNK;
const WATER_DROP = 0.1;

export interface MeshBuffers {
  positions: Float32Array; // chunk-local, block units
  normals: Float32Array;
  uvs: Float32Array; // block units — shader fracts into the tile
  tiles: Float32Array; // atlas tile index per vertex
  aos: Float32Array; // AO brightness 0.45..1
  emissive: Float32Array; // 1 on ore faces
  indices: Uint32Array;
  quadCount: number;
}

export interface ChunkMesh {
  opaque: MeshBuffers | null;
  transparent: MeshBuffers | null;
}

/** one emitted quad, for the coverage-equality unit test */
export interface QuadRecord {
  pass: number; // 0 opaque, 1 transparent
  axis: number;
  dir: number;
  a: number; // face-plane coordinate along axis (integer)
  u: number;
  v: number;
  w: number;
  h: number;
}

export interface MeshOptions {
  /** false => emit every visible face as a 1×1 quad (naive mesher) */
  greedy?: boolean;
  /** when provided, every emitted quad is recorded here */
  quads?: QuadRecord[];
}

/* axis unit vectors: AXES[d][u|v] — u=(d+1)%3, v=(d+2)%3, so u×v = d */
const AX_U = [1, 2, 0] as const;
const AX_V = [2, 0, 1] as const;

class PassBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  tiles: number[] = [];
  aos: number[] = [];
  emissive: number[] = [];
  indices: number[] = [];
  quadCount = 0;

  finish(): MeshBuffers | null {
    if (this.quadCount === 0) return null;
    return {
      positions: Float32Array.from(this.positions),
      normals: Float32Array.from(this.normals),
      uvs: Float32Array.from(this.uvs),
      tiles: Float32Array.from(this.tiles),
      aos: Float32Array.from(this.aos),
      emissive: Float32Array.from(this.emissive),
      indices: Uint32Array.from(this.indices),
      quadCount: this.quadCount,
    };
  }
}

export function meshChunk(padded: Uint8Array, opts: MeshOptions = {}): ChunkMesh {
  const greedy = opts.greedy !== false;
  const quadLog = opts.quads;
  const opaque = new PassBuilder();
  const trans = new PassBuilder();

  // per-slice mask (reused across all sweeps)
  const mId = new Uint8Array(S * S);
  const mAO = new Uint8Array(S * S * 4);
  const mFlags = new Uint8Array(S * S); // bit0 emissive, bit1 water-lowered
  const mUsed = new Uint8Array(S * S);

  const pos = [0, 0, 0];
  const nb = [0, 0, 0];

  for (let d = 0; d < 3; d++) {
    const u = AX_U[d] as number;
    const v = AX_V[d] as number;
    for (let s = 0; s < 2; s++) {
      const n = s === 0 ? 1 : -1; // face normal sign along d
      for (let f = 0; f < S; f++) {
        /* ------------------------- build the mask ------------------------ */
        mId.fill(0);
        mUsed.fill(0);
        for (let iv = 0; iv < S; iv++) {
          for (let iu = 0; iu < S; iu++) {
            pos[d] = f;
            pos[u] = iu;
            pos[v] = iv;
            const a = padded[padIndex(pos[0] as number, pos[1] as number, pos[2] as number)] as number;
            if (a === 0) continue;
            nb[0] = pos[0] as number;
            nb[1] = pos[1] as number;
            nb[2] = pos[2] as number;
            nb[d] = (nb[d] as number) + n;
            const b = padded[padIndex(nb[0] as number, nb[1] as number, nb[2] as number)] as number;
            if (occludes(b, a)) continue;

            const cell = iu + S * iv;
            mId[cell] = a;
            let flags = (EMISSIVE[a] as number) & 1;
            if (LIQUID[a] === 1) {
              if (d === 1) {
                if (n > 0) flags |= 2; // sea surface sits 0.1 lower
              } else {
                const above =
                  padded[padIndex(pos[0] as number, (pos[1] as number) + 1, pos[2] as number)] as number;
                if (above !== a) flags |= 2; // side face: lower the top edge
              }
            }
            mFlags[cell] = flags;

            // AO at the four corners, vertex order (0,0)(1,0)(1,1)(0,1) in (u,v)
            const bx = nb[0] as number;
            const by = nb[1] as number;
            const bz = nb[2] as number;
            for (let corner = 0; corner < 4; corner++) {
              const cu = corner === 1 || corner === 2 ? 1 : -1;
              const cv = corner >= 2 ? 1 : -1;
              const s1x = bx + (u === 0 ? cu : 0);
              const s1y = by + (u === 1 ? cu : 0);
              const s1z = bz + (u === 2 ? cu : 0);
              const s2x = bx + (v === 0 ? cv : 0);
              const s2y = by + (v === 1 ? cv : 0);
              const s2z = bz + (v === 2 ? cv : 0);
              const side1 = OPAQUE[padded[padIndex(s1x, s1y, s1z)] as number] as number;
              const side2 = OPAQUE[padded[padIndex(s2x, s2y, s2z)] as number] as number;
              const corn = OPAQUE[
                padded[padIndex(s1x + (v === 0 ? cv : 0), s1y + (v === 1 ? cv : 0), s1z + (v === 2 ? cv : 0))] as number
              ] as number;
              mAO[cell * 4 + corner] = side1 === 1 && side2 === 1 ? 0 : 3 - (side1 + side2 + corn);
            }
          }
        }

        /* ------------------- greedy merge + quad emission ---------------- */
        const equal = (c1: number, c2: number): boolean =>
          mId[c1] === mId[c2] &&
          mFlags[c1] === mFlags[c2] &&
          mAO[c1 * 4] === mAO[c2 * 4] &&
          mAO[c1 * 4 + 1] === mAO[c2 * 4 + 1] &&
          mAO[c1 * 4 + 2] === mAO[c2 * 4 + 2] &&
          mAO[c1 * 4 + 3] === mAO[c2 * 4 + 3];

        for (let iv = 0; iv < S; iv++) {
          for (let iu = 0; iu < S; iu++) {
            const cell = iu + S * iv;
            const id = mId[cell] as number;
            if (id === 0 || mUsed[cell] === 1) continue;

            let w = 1;
            let h = 1;
            if (greedy) {
              while (iu + w < S) {
                const c2 = iu + w + S * iv;
                if (mUsed[c2] === 1 || mId[c2] === 0 || !equal(cell, c2)) break;
                w++;
              }
              outer: while (iv + h < S) {
                for (let k = 0; k < w; k++) {
                  const c2 = iu + k + S * (iv + h);
                  if (mUsed[c2] === 1 || mId[c2] === 0 || !equal(cell, c2)) break outer;
                }
                h++;
              }
            }
            for (let dv = 0; dv < h; dv++) {
              for (let du = 0; du < w; du++) mUsed[iu + du + S * (iv + dv)] = 1;
            }

            const pass = OPAQUE[id] === 1 ? opaque : trans;
            emitQuad(pass, id, d, n, f, iu, iv, w, h, cell, mAO, mFlags);
            quadLog?.push({ pass: OPAQUE[id] === 1 ? 0 : 1, axis: d, dir: n, a: f + (n > 0 ? 1 : 0), u: iu, v: iv, w, h });
          }
        }
      }
    }
  }

  return { opaque: opaque.finish(), transparent: trans.finish() };
}

function emitQuad(
  pass: PassBuilder,
  id: number,
  d: number,
  n: number,
  f: number,
  iu: number,
  iv: number,
  w: number,
  h: number,
  cell: number,
  mAO: Uint8Array,
  mFlags: Uint8Array,
): void {
  const u = AX_U[d] as number;
  const v = AX_V[d] as number;
  const low = ((mFlags[cell] as number) & 2) === 2;
  const emissive = (mFlags[cell] as number) & 1;
  const tile = faceTile(id, d, n);
  const face = f + (n > 0 ? 1 : 0);

  // corners in (u, v) space: v0(0,0) v1(1,0) v2(1,1) v3(0,1)
  const cu = [iu, iu + w, iu + w, iu];
  const cv = [iv, iv, iv + h, iv + h];
  const base = pass.positions.length / 3;

  for (let k = 0; k < 4; k++) {
    const p = [0, 0, 0];
    p[d] = face;
    p[u] = cu[k] as number;
    p[v] = cv[k] as number;
    if (low) {
      if (d === 1) {
        p[1] = (p[1] as number) - WATER_DROP; // sea surface
      } else if ((d === 0 && k >= 1 && k <= 2) || (d === 2 && k >= 2)) {
        p[1] = (p[1] as number) - WATER_DROP; // top edge of water side faces
      }
    }
    pass.positions.push(p[0] as number, p[1] as number, p[2] as number);
    pass.normals.push(d === 0 ? n : 0, d === 1 ? n : 0, d === 2 ? n : 0);
    // texture axes: x faces (s,t)=(z,y); y faces (s,t)=(x,z); z faces (s,t)=(x,y)
    const su = d === 2 ? (k === 1 || k === 2 ? w : 0) : (k >= 2 ? h : 0);
    const sv = d === 2 ? (k >= 2 ? h : 0) : (k === 1 || k === 2 ? w : 0);
    pass.uvs.push(su, sv);
    pass.tiles.push(tile);
    pass.aos.push(AO_CURVE[mAO[cell * 4 + k] as number] as number);
    pass.emissive.push(emissive);
  }

  const a0 = mAO[cell * 4] as number;
  const a1 = mAO[cell * 4 + 1] as number;
  const a2 = mAO[cell * 4 + 2] as number;
  const a3 = mAO[cell * 4 + 3] as number;
  const flip = a0 + a2 > a1 + a3;
  if (n > 0) {
    if (flip) pass.indices.push(base, base + 1, base + 3, base + 1, base + 2, base + 3);
    else pass.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  } else {
    if (flip) pass.indices.push(base, base + 3, base + 1, base + 1, base + 3, base + 2);
    else pass.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  pass.quadCount++;
}
