/**
 * Render helpers for DEMO 6 scenes.
 *
 * SceneResources: every GPU resource a scene allocates goes through
 * ctx.tracker AND this list — scene switches dispose + release them early
 * (the tracker would otherwise hold them until demo dispose), and whatever
 * is left at demo dispose dies with the tracker. This is what keeps the
 * 5x mount/unmount leak check at +-0.
 *
 * InstancedSet: every repeated rigid body is one instance of an
 * InstancedMesh with a per-instance color; matrices are composed from the
 * sim's interpolated transforms each frame.
 */
import {
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  Vector3,
  type BufferGeometry as BufferGeometryT,
  type Object3D,
} from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { DemoContext } from '../../core/contract';
import type { Rng } from '../../core/rng';
import type { Disposable } from '../../core/tracker';
import type { PhysicsSim } from './sim';

export class SceneResources {
  private list: Disposable[] = [];
  private objs: Object3D[] = [];
  constructor(private ctx: DemoContext) {}

  geometry<T extends BufferGeometryT>(g: T): T {
    this.ctx.tracker.geometry(g);
    this.list.push(g);
    return g;
  }

  material<T extends Material>(m: T): T {
    this.ctx.tracker.material(m);
    this.list.push(m);
    return m;
  }

  texture<T extends Texture>(t: T): T {
    this.ctx.tracker.texture(t);
    this.list.push(t);
    return t;
  }

  /**
   * Add an Object3D to the scene, registered for removal on dispose. Every
   * mesh a scene adds MUST go through this: geometry/material disposal alone
   * does not stop rendering — three re-uploads buffers for a mesh that is
   * still attached, so unregistered meshes become ghosts of the old scene
   * after a scene switch.
   */
  object<T extends Object3D>(obj: T): T {
    this.ctx.scene.add(obj);
    this.objs.push(obj);
    return obj;
  }

  dispose(): void {
    for (const o of this.objs) this.ctx.scene.remove(o);
    this.objs.length = 0;
    for (const r of this.list) {
      this.ctx.tracker.release(r);
      r.dispose();
    }
    this.list.length = 0;
  }
}

/* ------------------------------- InstancedSet ----------------------------- */

export class InstancedSet {
  readonly mesh: InstancedMesh;
  private bodies: (RAPIER.RigidBody | null)[] = [];
  private scales = new Float32Array(0);
  private tmpP = new Vector3();
  private tmpQ = new Quaternion();
  private tmpM = new Matrix4();
  private tmpS = new Vector3();
  private zero = new Matrix4().makeScale(0, 0, 0);

  constructor(geo: BufferGeometryT, mat: Material, capacity: number) {
    this.mesh = new InstancedMesh(geo, mat, capacity);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.bodies = new Array<RAPIER.RigidBody | null>(capacity).fill(null);
    this.scales = new Float32Array(capacity * 3);
    // hidden until written
    for (let i = 0; i < capacity; i++) this.mesh.setMatrixAt(i, this.zero);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  get capacity(): number {
    return this.bodies.length;
  }

  get size(): number {
    return this.mesh.count;
  }

  /** append a body; returns its slot */
  add(body: RAPIER.RigidBody, sx: number, sy: number, sz: number, color: Color): number {
    const slot = this.mesh.count;
    this.set(slot, body, sx, sy, sz, color);
    this.mesh.count++;
    return slot;
  }

  /** (re)fill an existing slot; body=null parks the slot invisible */
  set(
    slot: number,
    body: RAPIER.RigidBody | null,
    sx: number, sy: number, sz: number,
    color?: Color,
  ): void {
    this.bodies[slot] = body;
    this.scales[slot * 3] = sx;
    this.scales[slot * 3 + 1] = sy;
    this.scales[slot * 3 + 2] = sz;
    if (color !== undefined) {
      this.mesh.setColorAt(slot, color);
      if (this.mesh.instanceColor !== null) this.mesh.instanceColor.needsUpdate = true;
    }
    if (body === null) {
      this.mesh.setMatrixAt(slot, this.zero);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  bodyAt(slot: number): RAPIER.RigidBody | null {
    return this.bodies[slot] ?? null;
  }

  /** park every slot invisible and reset the count (bodies removed by caller) */
  clear(): void {
    for (let i = 0; i < this.mesh.count; i++) {
      this.bodies[i] = null;
      this.mesh.setMatrixAt(i, this.zero);
    }
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Free the InstancedMesh's instanceMatrix / instanceColor GL buffers.
   * These attributes live on the MESH, not the geometry — geometry.dispose()
   * does not cover them, so scene teardown must call this.
   */
  dispose(): void {
    this.mesh.dispose();
  }

  /** write interpolated transforms for all live slots */
  sync(sim: PhysicsSim, alpha: number): void {
    const n = this.mesh.count;
    for (let i = 0; i < n; i++) {
      const body = this.bodies[i];
      if (body === null || body === undefined) continue;
      sim.lerp(body, alpha, this.tmpP, this.tmpQ);
      this.tmpS.set(
        this.scales[i * 3] ?? 1,
        this.scales[i * 3 + 1] ?? 1,
        this.scales[i * 3 + 2] ?? 1,
      );
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.mesh.setMatrixAt(i, this.tmpM);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/* --------------------------------- visuals -------------------------------- */

/** deterministic per-instance palette color */
export function bandColor(t: number, jitter: number, rng: Rng, out: Color): Color {
  out.setHSL(
    (0.52 + 0.38 * t + rng.range(-jitter, jitter) + 1) % 1,
    0.55 + rng.range(-0.08, 0.08),
    0.52 + rng.range(-0.07, 0.07),
  );
  return out;
}

/** shared body material — flat-ish, plays well with instance colors */
export function bodyMaterial(res: SceneResources): MeshStandardMaterial {
  return res.material(
    new MeshStandardMaterial({ roughness: 0.62, metalness: 0.05 }),
  );
}

/**
 * Ground: one fixed cuboid collider (big enough for every scene) plus a
 * disc mesh with a procedural grid texture (canvas-generated, no assets).
 */
export function makeGround(
  ctx: DemoContext,
  res: SceneResources,
  sim: PhysicsSim,
): Mesh {
  const api = sim.api;
  const groundBody = sim.world.createRigidBody(api.RigidBodyDesc.fixed().setTranslation(0, -0.25, 0));
  sim.world.createCollider(
    api.ColliderDesc.cuboid(24, 0.25, 24).setFriction(0.85).setRestitution(0.05),
    groundBody,
  );

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  if (g !== null) {
    g.fillStyle = '#15171b';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = 'rgba(255,255,255,0.055)';
    g.lineWidth = 1;
    for (let i = 0; i <= 256; i += 32) {
      g.beginPath();
      g.moveTo(i + 0.5, 0);
      g.lineTo(i + 0.5, 256);
      g.stroke();
      g.beginPath();
      g.moveTo(0, i + 0.5);
      g.lineTo(256, i + 0.5);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.11)';
    g.strokeRect(0.5, 0.5, 255, 255);
  }
  const tex = res.texture(new CanvasTexture(canvas));
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(14, 14);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;

  const mesh = new Mesh(
    res.geometry(new CircleGeometry(24, 64)),
    res.material(
      new MeshStandardMaterial({ map: tex, roughness: 0.94, metalness: 0 }),
    ),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.001;
  mesh.receiveShadow = true;
  res.object(mesh);
  return mesh;
}
