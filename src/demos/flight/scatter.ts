/**
 * DEMO 5 scatter — instanced low-poly trees and rocks. Two InstancedMesh
 * pools with free-list slot allocation (tiles own handles and hand them back
 * on eviction), per-instance alpha fade-in (aFade), and per-instance tint
 * (aTint) that recolors only the foliage/rock body — trunks keep their baked
 * brown via a green-channel gate in the fragment shader.
 *
 * Placement itself (hashed per tile, same seed => same forest) lives in
 * TerrainManager; this class is only the GPU-side slot pool.
 */
import {
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Quaternion,
  ShaderMaterial,
  UniformsLib,
  Vector3,
  type Color,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import scatterVert from './shaders/scatter.vert.glsl';
import scatterFrag from './shaders/scatter.frag.glsl';

export interface ScatterHandle {
  kind: 'tree' | 'rock';
  slot: number;
}

const UP = new Vector3(0, 1, 0);
const FADE_SECONDS = 0.8;

/** merge simple non-indexed geometries with a baked vertex color each */
function mergeColored(parts: { geo: BufferGeometry; color: [number, number, number] }[]): BufferGeometry {
  const geos = parts.map((p) => p.geo.toNonIndexed());
  let vertCount = 0;
  for (const g of geos) vertCount += (g.getAttribute('position') as BufferAttribute).count;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  let o = 0;
  for (let i = 0; i < geos.length; i++) {
    const pos = geos[i]!.getAttribute('position') as BufferAttribute;
    positions.set(pos.array as Float32Array, o * 3);
    const c = parts[i]!.color;
    for (let v = 0; v < pos.count; v++) {
      colors[(o + v) * 3] = c[0];
      colors[(o + v) * 3 + 1] = c[1];
      colors[(o + v) * 3 + 2] = c[2];
    }
    o += pos.count;
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(positions, 3));
  out.setAttribute('color', new BufferAttribute(colors, 3));
  return out;
}

function buildTreeGeometry(): BufferGeometry {
  const trunk = new CylinderGeometry(0.09, 0.14, 0.9, 5);
  trunk.translate(0, 0.45, 0);
  const cone1 = new ConeGeometry(0.85, 1.7, 6);
  cone1.translate(0, 1.55, 0);
  const cone2 = new ConeGeometry(0.55, 1.2, 6);
  cone2.translate(0, 2.45, 0);
  return mergeColored([
    { geo: trunk, color: [0.28, 0.19, 0.11] },
    { geo: cone1, color: [1, 1, 1] },
    { geo: cone2, color: [0.92, 0.98, 0.9] },
  ]);
}

function buildRockGeometry(): BufferGeometry {
  const rock = new IcosahedronGeometry(0.7, 0);
  rock.translate(0, 0.28, 0);
  return mergeColored([{ geo: rock, color: [1, 1, 1] }]);
}

interface Pool {
  mesh: InstancedMesh;
  fade: Float32Array;
  fadeAttr: BufferAttribute;
  free: number[];
  used: boolean[];
  hiWater: number;
  animating: Map<number, number>;
}

export class ScatterField {
  readonly trees: InstancedMesh;
  readonly rocks: InstancedMesh;
  private treePool: Pool;
  private rockPool: Pool;
  private tmpM = new Matrix4();
  private tmpQ = new Quaternion();
  private tmpP = new Vector3();
  private tmpS = new Vector3();

  constructor(
    tracker: ResourceTracker,
    opts: {
      treeCapacity: number;
      rockCapacity: number;
      sunDir: Vector3;
      sunColor: Color;
      skyColor: Color;
      groundColor: Color;
    },
  ) {
    const makeMaterial = () =>
      tracker.material(
        new ShaderMaterial({
          vertexShader: scatterVert,
          fragmentShader: scatterFrag,
          vertexColors: true,
          transparent: true,
          depthWrite: true,
          fog: true,
          uniforms: {
            ...UniformsLib.fog,
            uSunDir: { value: opts.sunDir },
            uSunColor: { value: opts.sunColor },
            uSkyColor: { value: opts.skyColor },
            uGroundColor: { value: opts.groundColor },
          },
        }),
      );

    const makePool = (geo: BufferGeometry, capacity: number): Pool => {
      const geometry = tracker.geometry(geo);
      const fade = new Float32Array(capacity);
      const fadeAttr = new BufferAttribute(fade, 1);
      fadeAttr.setUsage(DynamicDrawUsage);
      geometry.setAttribute('aFade', fadeAttr);
      const tint = new Float32Array(capacity * 3);
      geometry.setAttribute('aTint', new BufferAttribute(tint, 3));
      const mesh = new InstancedMesh(geometry, makeMaterial(), capacity);
      mesh.frustumCulled = false;
      mesh.count = 0;
      const free: number[] = [];
      for (let i = capacity - 1; i >= 0; i--) free.push(i);
      const used = new Array<boolean>(capacity).fill(false);
      return { mesh, fade, fadeAttr, free, used, hiWater: 0, animating: new Map() };
    };

    this.treePool = makePool(buildTreeGeometry(), opts.treeCapacity);
    this.rockPool = makePool(buildRockGeometry(), opts.rockCapacity);
    this.trees = this.treePool.mesh;
    this.rocks = this.rockPool.mesh;
  }

  get counts(): { trees: number; rocks: number } {
    const treeCap = this.treePool.fade.length;
    const rockCap = this.rockPool.fade.length;
    return {
      trees: treeCap - this.treePool.free.length,
      rocks: rockCap - this.rockPool.free.length,
    };
  }

  private alloc(
    pool: Pool,
    x: number,
    y: number,
    z: number,
    yaw: number,
    sx: number,
    sy: number,
    sz: number,
    tint: readonly [number, number, number],
  ): number | null {
    const slot = pool.free.pop();
    if (slot === undefined) return null;
    this.tmpP.set(x, y, z);
    this.tmpQ.setFromAxisAngle(UP, yaw);
    this.tmpS.set(sx, sy, sz);
    this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
    pool.mesh.setMatrixAt(slot, this.tmpM);
    pool.mesh.instanceMatrix.needsUpdate = true;
    const tintAttr = pool.mesh.geometry.getAttribute('aTint') as BufferAttribute;
    tintAttr.setXYZ(slot, tint[0], tint[1], tint[2]);
    tintAttr.needsUpdate = true;
    pool.fade[slot] = 0;
    pool.fadeAttr.needsUpdate = true;
    pool.animating.set(slot, 0);
    pool.used[slot] = true;
    if (slot + 1 > pool.hiWater) pool.hiWater = slot + 1;
    pool.mesh.count = pool.hiWater;
    return slot;
  }

  addTree(
    x: number, y: number, z: number,
    yaw: number, scale: number,
    tint: readonly [number, number, number],
  ): ScatterHandle | null {
    const slot = this.alloc(this.treePool, x, y, z, yaw, scale, scale, scale, tint);
    return slot === null ? null : { kind: 'tree', slot };
  }

  addRock(
    x: number, y: number, z: number,
    yaw: number, sx: number, sy: number, sz: number,
    tint: readonly [number, number, number],
  ): ScatterHandle | null {
    const slot = this.alloc(this.rockPool, x, y, z, yaw, sx, sy, sz, tint);
    return slot === null ? null : { kind: 'rock', slot };
  }

  remove(handle: ScatterHandle): void {
    const pool = handle.kind === 'tree' ? this.treePool : this.rockPool;
    pool.fade[handle.slot] = 0;
    pool.fadeAttr.needsUpdate = true;
    pool.animating.delete(handle.slot);
    pool.used[handle.slot] = false;
    pool.free.push(handle.slot);
    // shrink the active window while the top slots are unused
    while (pool.hiWater > 0 && !pool.used[pool.hiWater - 1]) pool.hiWater--;
    pool.mesh.count = pool.hiWater;
  }

  /** advance fade-in animations (per-instance alpha) */
  update(dt: number): void {
    for (const pool of [this.treePool, this.rockPool]) {
      if (pool.animating.size === 0) continue;
      for (const [slot, t] of pool.animating) {
        const nt = t + dt / FADE_SECONDS;
        if (nt >= 1) {
          pool.fade[slot] = 1;
          pool.animating.delete(slot);
        } else {
          pool.fade[slot] = nt;
          pool.animating.set(slot, nt);
        }
      }
      pool.fadeAttr.needsUpdate = true;
    }
  }
}
