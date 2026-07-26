/**
 * DEMO 10 streets — the merged road-quad mesh, the merged ground mesh
 * (sidewalks / parks / empty lots / out-of-town base plane), and the planar
 * reflection pass they sample.
 *
 * Roads + leaf blocks are an exact partition of the city rectangle (see
 * layout.ts), so every quad is emitted once at its own height — no overlaps,
 * no z-fighting. Road vertices carry the centerline direction + half width
 * (aRoad) for procedural lane markings; ground vertices carry a color and a
 * per-patch wetness factor.
 *
 * PlanarReflection renders the scene into a half/quarter-res HDR target
 * with a camera mirrored about y=0 (M' = S·M·S, S = diag(1,-1,1) — a proper
 * rigid transform, so winding and culling stay correct) and an oblique
 * near-clip plane at the ground plane (Lengyel's trick), then exposes the
 * clip-space texture matrix the road/ground shaders sample projectively.
 * Resizing uses WebGLRenderTarget.setSize: the texture OBJECT identity is
 * preserved across resizes, so material uniforms never dangle.
 */
import {
  BufferAttribute,
  BufferGeometry,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Plane,
  ShaderMaterial,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import type { CityLayout } from './layout';
import type { SharedUniforms } from './atmosphere';
import roadVert from './shaders/road.vert.glsl';
import roadFrag from './shaders/road.frag.glsl';
import groundVert from './shaders/ground.vert.glsl';
import groundFrag from './shaders/ground.frag.glsl';

/* ------------------------------ street uniforms -------------------------- */

/** uniform entries shared by the road + ground materials AND owned across
 *  world rebuilds (the reflection pass binds tReflect once it exists). */
export interface StreetUniforms {
  tReflect: { value: Texture | null };
  uReflMatrix: { value: Matrix4 };
  uWet: { value: number };
  uRain: { value: number };
  uReflStrength: { value: number };
}

export function createStreetUniforms(): StreetUniforms {
  return {
    tReflect: { value: null },
    uReflMatrix: { value: new Matrix4() },
    uWet: { value: 0.9 },
    uRain: { value: 0.8 },
    uReflStrength: { value: 0.9 },
  };
}

/* --------------------------------- meshes -------------------------------- */

/** corners of an axis-aligned quad as two triangles, y-up */
const QUAD_TRIS: readonly [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
  [1, 1],
  [0, 1],
];

export class Streets {
  readonly road: Mesh;
  readonly ground: Mesh;

  constructor(
    tracker: ResourceTracker,
    layout: CityLayout,
    shared: SharedUniforms,
    street: StreetUniforms,
    puddle: Texture,
  ) {
    /* ---- roads: one quad per corridor, y=0 ---- */
    const roadPos: number[] = [];
    const roadAux: number[] = []; // per vertex: dirX, dirZ, halfWidth, level
    const roadOrigin: number[] = []; // per vertex: originX, originZ
    for (const r of layout.roads) {
      const dx = r.x1 - r.x0;
      const dz = r.z1 - r.z0;
      const len = Math.hypot(dx, dz);
      if (len < 1e-3) continue;
      const ux = dx / len;
      const uz = dz / len;
      const px = -uz; // centerline perpendicular
      const pz = ux;
      const hw = r.width / 2;
      // quad spans the corridor exactly: centerline ± perpendicular·halfWidth
      const cx = [r.x0 + px * hw, r.x0 - px * hw, r.x1 - px * hw, r.x1 + px * hw];
      const cz = [r.z0 + pz * hw, r.z0 - pz * hw, r.z1 - pz * hw, r.z1 + pz * hw];
      // corridors are axis-aligned, so the rectangle bounds are exact
      const x0 = Math.min(...cx);
      const x1 = Math.max(...cx);
      const z0 = Math.min(...cz);
      const z1 = Math.max(...cz);
      for (const [tx, tz] of QUAD_TRIS) {
        roadPos.push(tx === 0 ? x0 : x1, 0, tz === 0 ? z0 : z1);
        roadAux.push(ux, uz, hw, r.level);
        roadOrigin.push(r.x0, r.z0);
      }
    }
    const roadGeo = tracker.geometry(new BufferGeometry());
    roadGeo.setAttribute('position', new BufferAttribute(new Float32Array(roadPos), 3));
    roadGeo.setAttribute('aRoad', new BufferAttribute(new Float32Array(roadAux), 4));
    roadGeo.setAttribute('aOrigin', new BufferAttribute(new Float32Array(roadOrigin), 2));

    const roadMat = tracker.material(
      new ShaderMaterial({
        vertexShader: roadVert,
        fragmentShader: roadFrag,
        uniforms: { ...shared, ...street, tPuddle: { value: puddle } },
      }),
    );
    this.road = new Mesh(roadGeo, roadMat);
    this.road.frustumCulled = false;

    /* ---- ground: base plane + block sidewalks + park/empty lot patches ---- */
    const groundPos: number[] = [];
    const groundColor: number[] = [];
    const groundWet: number[] = [];
    const BASE = [0.006, 0.006, 0.009] as const;
    const SIDEWALK = [0.02, 0.021, 0.025] as const;
    const PARK = [0.007, 0.02, 0.011] as const;
    const EMPTY = [0.022, 0.017, 0.012] as const;
    const ground = (x0: number, z0: number, x1: number, z1: number, y: number, c: readonly number[], wet: number): void => {
      for (const [tx, tz] of QUAD_TRIS) {
        groundPos.push(tx === 0 ? x0 : x1, y, tz === 0 ? z0 : z1);
        groundColor.push(c[0] as number, c[1] as number, c[2] as number);
        groundWet.push(wet);
      }
    };
    ground(-2400, -2400, 2400, 2400, -0.08, BASE, 0);
    for (const b of layout.blocks) ground(b.x0, b.z0, b.x1, b.z1, 0, SIDEWALK, 0.4);
    for (const lot of layout.lots) {
      if (lot.kind === 'park') ground(lot.x0, lot.z0, lot.x1, lot.z1, 0.05, PARK, 0.12);
      else if (lot.kind === 'empty') ground(lot.x0, lot.z0, lot.x1, lot.z1, 0.05, EMPTY, 0.25);
    }
    const groundGeo = tracker.geometry(new BufferGeometry());
    groundGeo.setAttribute('position', new BufferAttribute(new Float32Array(groundPos), 3));
    groundGeo.setAttribute('aColor', new BufferAttribute(new Float32Array(groundColor), 3));
    groundGeo.setAttribute('aWet', new BufferAttribute(new Float32Array(groundWet), 1));

    const groundMat = tracker.material(
      new ShaderMaterial({
        vertexShader: groundVert,
        fragmentShader: groundFrag,
        uniforms: { ...shared, ...street, tPuddle: { value: puddle } },
      }),
    );
    this.ground = new Mesh(groundGeo, groundMat);
    this.ground.frustumCulled = false;
  }
}

/* ----------------------------- planar reflection -------------------------- */

export class PlanarReflection {
  /** {value} entries handed to the street materials; texEntry is bound the
   *  moment the RT exists and stays valid across setSize() resizes. */
  readonly texEntry: { value: Texture | null } = { value: null };
  readonly matrixEntry: { value: Matrix4 } = { value: new Matrix4() };

  private rt: WebGLRenderTarget | null = null;
  private readonly virt = new PerspectiveCamera();
  private readonly tracker: ResourceTracker;
  private w = 0;
  private h = 0;

  // scratch
  private readonly S = new Matrix4().makeScale(1, -1, 1);
  private readonly plane = new Plane(new Vector3(0, 1, 0), 0);
  private readonly clip = new Vector4();
  private readonly q = new Vector4();
  private readonly texMatrix = new Matrix4();

  constructor(tracker: ResourceTracker) {
    this.tracker = tracker;
    // we write matrixWorld ourselves; the renderer must not overwrite it
    this.virt.matrixAutoUpdate = false;
    this.virt.matrixWorldAutoUpdate = false;
  }

  get width(): number {
    return this.w;
  }

  get height(): number {
    return this.h;
  }

  setSize(w: number, h: number): void {
    w = Math.max(1, Math.floor(w));
    h = Math.max(1, Math.floor(h));
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    if (this.rt === null) {
      this.rt = this.tracker.renderTarget(
        new WebGLRenderTarget(w, h, {
          type: HalfFloatType,
          minFilter: LinearFilter,
          magFilter: LinearFilter,
          depthBuffer: true,
          stencilBuffer: false,
        }),
      );
      // bind once: setSize() below keeps the same texture object alive
      this.texEntry.value = this.rt.texture;
    } else {
      this.rt.setSize(w, h);
    }
  }

  /**
   * Mirrors the camera about y=0, clips everything below the plane with an
   * oblique near plane, and renders the scene into the RT. Callers hide the
   * ground/road meshes (and any overlay quads) around this call.
   */
  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    if (this.rt === null) return;
    const v = this.virt;

    // mirrored pose: M' = S·M·S (proper rotation — winding stays correct)
    v.matrixWorld.multiplyMatrices(this.S, camera.matrixWorld).multiply(this.S);
    v.matrixWorldInverse.copy(v.matrixWorld).invert();
    v.projectionMatrix.copy(camera.projectionMatrix);

    // oblique near-clip plane: clip everything below y=0 (Lengyel)
    this.plane.normal.set(0, 1, 0);
    this.plane.constant = 0;
    this.plane.applyMatrix4(v.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const pm = v.projectionMatrix.elements;
    this.q.set(
      (Math.sign(this.clip.x) + (pm[8] as number)) / (pm[0] as number),
      (Math.sign(this.clip.y) + (pm[9] as number)) / (pm[5] as number),
      -1,
      (1 + (pm[10] as number)) / (pm[14] as number),
    );
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    pm[2] = this.clip.x;
    pm[6] = this.clip.y;
    pm[10] = this.clip.z + 1;
    pm[14] = this.clip.w;

    // world -> reflection texture UV
    this.texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMatrix.multiply(v.projectionMatrix);
    this.texMatrix.multiply(v.matrixWorldInverse);
    this.matrixEntry.value.copy(this.texMatrix);

    renderer.setRenderTarget(this.rt);
    renderer.render(scene, v);
    renderer.setRenderTarget(null);
  }
}
