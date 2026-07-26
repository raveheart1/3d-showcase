/**
 * DEMO 10 buildings — every stacked building segment becomes one instance
 * in one of four InstancedMesh pools (by roof style: flat / parapet /
 * crown / spire). Per-instance attributes carry the box dims (for the
 * procedural window grid), the window-atlas offset + variant + emissive
 * boost, the facade tint and the accent trim color.
 *
 * The style geometry is a unit box (base at y=0) with UV conventions the
 * shader understands: walls keep 0..1 face UVs, roof faces get uv=(-1,-1),
 * emissive accent trim gets uv=(-2,-2).
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type Texture,
} from 'three';
import type { ResourceTracker, Disposable } from '../../core/tracker';
import type { BuildingSpec, CityLayout } from './layout';
import type { SharedUniforms } from './atmosphere';
import buildingVert from './shaders/building.vert.glsl';
import buildingFrag from './shaders/building.frag.glsl';

const IDENTITY_Q = new Quaternion();

/** unit box part with UV flags: 'wall' -> roofs flagged, 'trim' -> sides emissive */
function boxPart(
  sx: number,
  sy: number,
  sz: number,
  tx: number,
  ty: number,
  tz: number,
  mode: 'wall' | 'trim',
): BufferGeometry {
  const g = new BoxGeometry(sx, sy, sz).toNonIndexed();
  g.translate(tx, ty + sy / 2, tz);
  const normal = g.getAttribute('normal') as BufferAttribute;
  const uv = g.getAttribute('uv') as BufferAttribute;
  for (let i = 0; i < normal.count; i++) {
    const ny = normal.getY(i);
    if (Math.abs(ny) > 0.5) {
      uv.setXY(i, -1, -1); // roof / underside
    } else if (mode === 'trim') {
      uv.setXY(i, -2, -2); // emissive accent trim
    }
  }
  return g;
}

function mergeParts(parts: BufferGeometry[]): BufferGeometry {
  let vertCount = 0;
  for (const p of parts) vertCount += (p.getAttribute('position') as BufferAttribute).count;
  const pos = new Float32Array(vertCount * 3);
  const nrm = new Float32Array(vertCount * 3);
  const uv = new Float32Array(vertCount * 2);
  let o = 0;
  for (const p of parts) {
    const pa = p.getAttribute('position') as BufferAttribute;
    const na = p.getAttribute('normal') as BufferAttribute;
    const ua = p.getAttribute('uv') as BufferAttribute;
    pos.set(pa.array as Float32Array, o * 3);
    nrm.set(na.array as Float32Array, o * 3);
    uv.set(ua.array as Float32Array, o * 2);
    o += pa.count;
    p.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  out.setAttribute('uv', new BufferAttribute(uv, 2));
  return out;
}

function styleGeometry(style: number): BufferGeometry {
  switch (style) {
    case 1: // parapet rim
      return mergeParts([
        boxPart(1, 1, 1, 0, 0, 0, 'wall'),
        boxPart(1.05, 0.022, 1.05, 0, 1.0, 0, 'trim'),
      ]);
    case 2: // crown band
      return mergeParts([
        boxPart(1, 1, 1, 0, 0, 0, 'wall'),
        boxPart(0.76, 0.05, 0.76, 0, 1.0, 0, 'trim'),
        boxPart(0.8, 0.014, 0.8, 0, 1.05, 0, 'trim'),
      ]);
    case 3: // spire + beacon tip
      return mergeParts([
        boxPart(1, 1, 1, 0, 0, 0, 'wall'),
        boxPart(0.018, 0.14, 0.018, 0, 1.0, 0, 'trim'),
        boxPart(0.05, 0.02, 0.05, 0, 1.14, 0, 'trim'),
      ]);
    default: // flat
      return mergeParts([boxPart(1, 1, 1, 0, 0, 0, 'wall')]);
  }
}

interface Placement {
  b: BuildingSpec;
  y0: number;
  y1: number;
  w: number;
  d: number;
}

export class CityBuildings {
  readonly meshes: InstancedMesh[] = [];
  readonly resources: Disposable[] = [];
  readonly totalInstances: number;

  constructor(
    tracker: ResourceTracker,
    layout: CityLayout,
    atlas: Texture,
    shared: SharedUniforms,
    winIntensity: number,
  ) {
    const material = tracker.material(
      new ShaderMaterial({
        vertexShader: buildingVert,
        fragmentShader: buildingFrag,
        uniforms: {
          tAtlas: { value: atlas },
          uTime: shared.uTime,
          uCamPos: shared.uCamPos,
          uFogLow: shared.uFogLow,
          uFogHigh: shared.uFogHigh,
          uFogDensity: shared.uFogDensity,
          uFogFalloff: shared.uFogFalloff,
          uSkyAmbient: shared.uSkyAmbient,
          uGlowColor: shared.uGlowColor,
          uWinIntensity: { value: winIntensity },
        },
      }),
    );
    this.resources.push(material);

    // group every stacked segment by roof style
    const byStyle: Placement[][] = [[], [], [], []];
    for (const b of layout.buildings) {
      const pool = byStyle[b.style] as Placement[];
      for (const seg of b.segments) {
        pool.push({ b, y0: seg.y0, y1: seg.y1, w: seg.w, d: seg.d });
      }
    }

    const m = new Matrix4();
    const p = new Vector3();
    const s = new Vector3();
    let total = 0;

    for (let style = 0; style < 4; style++) {
      const placements = byStyle[style] as Placement[];
      if (placements.length === 0) continue;
      const n = placements.length;
      total += n;

      const geometry = tracker.geometry(styleGeometry(style));
      this.resources.push(geometry);
      const dims = new Float32Array(n * 3);
      const win = new Float32Array(n * 4);
      const tint = new Float32Array(n * 3);
      const accent = new Float32Array(n * 3);

      const mesh = new InstancedMesh(geometry, material, n);
      mesh.frustumCulled = false;
      for (let i = 0; i < n; i++) {
        const pl = placements[i] as Placement;
        const h = pl.y1 - pl.y0;
        p.set(pl.b.x, pl.y0, pl.b.z);
        s.set(pl.w, h, pl.d);
        m.compose(p, IDENTITY_Q, s);
        mesh.setMatrixAt(i, m);
        dims[i * 3] = pl.w;
        dims[i * 3 + 1] = h;
        dims[i * 3 + 2] = pl.d;
        win[i * 4] = pl.b.uvOffX;
        win[i * 4 + 1] = pl.b.uvOffY;
        win[i * 4 + 2] = pl.b.variant;
        win[i * 4 + 3] = pl.b.emissive;
        tint[i * 3] = pl.b.tint[0];
        tint[i * 3 + 1] = pl.b.tint[1];
        tint[i * 3 + 2] = pl.b.tint[2];
        // spires always get a red aviation beacon; other trims use the accent
        const a = pl.b.style === 3 ? ([1.0, 0.12, 0.08] as const) : pl.b.accent;
        accent[i * 3] = a[0];
        accent[i * 3 + 1] = a[1];
        accent[i * 3 + 2] = a[2];
      }
      mesh.instanceMatrix.needsUpdate = true;
      geometry.setAttribute('aDims', new InstancedBufferAttribute(dims, 3));
      geometry.setAttribute('aWin', new InstancedBufferAttribute(win, 4));
      geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
      geometry.setAttribute('aAccent', new InstancedBufferAttribute(accent, 3));
      this.meshes.push(mesh);
    }
    this.totalInstances = total;
  }
}
