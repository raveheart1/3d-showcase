/**
 * DEMO 6 — Physics Playground. Rapier3D (WASM, bundled locally via the
 * compat build, no CDN) behind six switchable playground scenes:
 *
 *   stack · chain · ragdoll · slingshot · fracture · marbles
 *
 * Stepping: fixed 60 Hz with an accumulator (max 5 substeps/frame, backlog
 * discarded) and render interpolation between the previous and current
 * physics states — see sim.ts. Repeated bodies render as InstancedMesh with
 * per-instance colors; fracture shards are unique convex geometry, so each
 * gets its own mesh with a baked vertex color.
 *
 * Interaction: pointer raycasts into the world; a hit body is grabbed with
 * a kinematic anchor + critically damped spring (impulses at the grab point,
 * so it torques naturally; picking wakes sleepers) and released with the
 * smoothed pointer velocity. The slingshot overrides the release velocity
 * with its own stretch law. Debug view: collider wireframes from Rapier's
 * debug buffers plus contact points colored by impulse magnitude.
 *
 * The Rapier module loads once per page (dynamic import + async WASM init)
 * and is reused across mounts; each mount creates exactly one World, freed
 * on dispose. window.__physicsWorlds mirrors the live world count for the
 * e2e leak check.
 */
import {
  BufferGeometry,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Fog,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Points,
  PointsMaterial,
  Vector3,
} from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { OrbitCamera } from '../../core/controls';
import {
  DragController,
  PhysicsSim,
  liveWorlds,
  type ContactEventInfo,
  type RapierApi,
} from './sim';
import { StackScene } from './scenes/stack';
import { ChainScene } from './scenes/chain';
import { RagdollScene } from './scenes/ragdoll';
import { SlingshotScene } from './scenes/slingshot';
import { FractureScene } from './scenes/fracture';
import { MarblesScene } from './scenes/marbles';
import type { PhysicsScene } from './scenes/types';

const ACCENT = '#6ae4c8';
const DEBUG_CAP = 600_000; // floats reserved for collider-wireframe positions/colors

/* ------------------------------ rapier loading ---------------------------- */

let rapierPromise: Promise<RapierApi> | null = null;

/** dynamic-import the compat build + init its WASM once per page */
function loadRapier(): Promise<RapierApi> {
  rapierPromise ??= import('@dimforge/rapier3d-compat').then(async (m) => {
    await m.default.init();
    return m.default;
  });
  return rapierPromise;
}

/* --------------------------------- scenes --------------------------------- */

interface SceneEntry {
  /** rng fork salt: rebuilding a scene always starts from the same stream */
  salt: number;
  create(): PhysicsScene;
}

const SCENES: Readonly<Record<string, SceneEntry>> = {
  stack: { salt: 0x51ac, create: () => new StackScene() },
  chain: { salt: 0x5ca1, create: () => new ChainScene() },
  ragdoll: { salt: 0x5a9d, create: () => new RagdollScene() },
  slingshot: { salt: 0x5116, create: () => new SlingshotScene() },
  fracture: { salt: 0xfac7, create: () => new FractureScene() },
  marbles: { salt: 0xabb1, create: () => new MarblesScene() },
};

/* ------------------------------- debug hook ------------------------------- */

export interface PhysicsDebug {
  /** the scene's signature action (fire projectile, drop ragdoll, …) */
  launch(): void;
  /** grab a tagged body and hold it at grab-point + offset (spring drag) */
  dragBody(tag: string, ox: number, oy: number, oz: number): boolean;
  releaseDrag(): void;
  bodyPos(tag: string): [number, number, number] | null;
  sceneInfo(): Record<string, number | string>;
}

declare global {
  interface Window {
    __physics?: PhysicsDebug;
    __physicsWorlds?: number;
    /** set when the WASM loading overlay is shown (e2e observes it race-free) */
    __physicsLoadingShown?: boolean;
  }
}

/* ---------------------------------- demo ---------------------------------- */

export class PhysicsDemo implements Demo {
  readonly id = 'physics';
  readonly title = 'Physics';
  readonly blurb =
    'Six rigid-body playgrounds on Rapier3D WASM — a box wall, chain, ragdoll, slingshot, Voronoi fracture and 800 marbles.';
  readonly tags = ['physics', 'rapier', 'wasm', 'rigid-bodies', 'simulation'] as const;
  readonly requires = ['webgl2', 'wasm'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'Rapier3D rigid-body dynamics compiled to WASM and stepped at a fixed 60 Hz behind an ' +
      'accumulator (max 5 substeps, backlog discarded); render transforms are interpolated ' +
      'between the previous and current physics states with the accumulator remainder, so ' +
      'motion stays smooth at any display rate. Pointer drags attach a kinematic anchor to ' +
      'the grabbed point with a critically damped spring applied as impulses (bodies torque ' +
      'naturally and wake on pick), releasing with the smoothed pointer velocity. The ' +
      'fracture wall is a slab pre-split into ~120 convex cells by 3D Voronoi decomposition ' +
      '(half-space clipping of a box against perpendicular bisectors); shards stay FIXED ' +
      'until a contact impulse above the threshold flips them to dynamic and the break ' +
      'propagates through a centroid-distance graph with geometric decay.',
    source: 'src/demos/physics/sim.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      {
        kind: 'select', key: 'scene', label: 'scene',
        options: [
          { value: 'stack', label: 'stack' },
          { value: 'chain', label: 'chain' },
          { value: 'ragdoll', label: 'ragdoll' },
          { value: 'slingshot', label: 'slingshot' },
          { value: 'fracture', label: 'fracture' },
          { value: 'marbles', label: 'marbles' },
        ],
        default: 'stack',
      },
      { kind: 'slider', key: 'projectileMass', label: 'projectile mass', min: 1, max: 40, step: 0.5, default: 14, unit: 'kg' },
      { kind: 'slider', key: 'projectileSpeed', label: 'projectile speed', min: 5, max: 60, step: 1, default: 38, unit: 'm/s' },
      { kind: 'slider', key: 'fractureThreshold', label: 'fracture threshold', min: 10, max: 400, step: 5, default: 60, unit: 'N·s' },
      { kind: 'slider', key: 'fractureRadius', label: 'fracture radius', min: 0.3, max: 2, step: 0.05, default: 0.9, unit: 'm' },
      { kind: 'toggle', key: 'gravity', label: 'gravity', default: true },
      { kind: 'slider', key: 'gravityScale', label: 'gravity scale', min: 0.1, max: 2, step: 0.05, default: 1, unit: '×' },
      { kind: 'toggle', key: 'debugView', label: 'debug view', default: false },
      { kind: 'button', key: 'launch', label: 'launch / action' },
      { kind: 'button', key: 'reset', label: 'reset scene' },
    ],
    presets: [
      {
        name: 'wrecking ball',
        values: { scene: 'stack', projectileMass: 30, projectileSpeed: 50 },
      },
      {
        name: 'demolition',
        values: { scene: 'fracture', projectileMass: 24, projectileSpeed: 45, fractureThreshold: 40, fractureRadius: 1.2 },
      },
      { name: 'moon', values: { gravityScale: 0.16 } },
    ],
  };

  private ctx!: DemoContext;
  private sim: PhysicsSim | null = null;
  private drag: DragController | null = null;
  private orbit: OrbitCamera | null = null;
  private scene: PhysicsScene | null = null;
  private sceneName = 'stack';
  private debugOn = false;
  private loadingEl: HTMLElement | null = null;
  private sun: DirectionalLight | null = null;

  // pointer-drag state
  private draggingPointer = false;
  private dragDist = 0;

  // debug view (demo-lifetime GPU resources, survive scene switches)
  private wire!: LineSegments;
  private marks!: Points;
  private wirePos = new Float32Array(DEBUG_CAP);
  private wireCol = new Float32Array(DEBUG_CAP);
  private markPos: Float32Array = new Float32Array(0);
  private markCol: Float32Array = new Float32Array(0);

  // scratch
  private tmpDir = new Vector3();
  private tmpAnchor = new Vector3();

  /* --------------------------------- init --------------------------------- */

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    this.showLoading('loading physics engine…');
    const api = await loadRapier();
    if (ctx.signal.aborted) return; // overlay removed by dispose()
    this.hideLoading();

    ctx.scene.background = new Color(0x0c0e11);
    ctx.scene.fog = new Fog(0x0c0e11, 18, 46);

    const sun = new DirectionalLight(0xfff2e0, 2.6);
    sun.position.set(6, 12, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -14;
    sun.shadow.camera.right = 14;
    sun.shadow.camera.top = 14;
    sun.shadow.camera.bottom = -14;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 40;
    sun.shadow.bias = -0.0005;
    ctx.scene.add(sun);
    ctx.scene.add(sun.target);
    ctx.scene.add(new HemisphereLight(0x9db4d0, 0x1a1611, 0.75));
    this.sun = sun;

    this.sim = new PhysicsSim(api, this.gravityY());
    window.__physicsWorlds = liveWorlds;
    this.drag = new DragController(this.sim);

    // debug view: collider wireframe (Rapier debug buffers) + contact marks
    const wireGeo = ctx.tracker.geometry(new BufferGeometry());
    wireGeo.setAttribute('position', new Float32BufferAttribute(this.wirePos, 3));
    wireGeo.setAttribute('color', new Float32BufferAttribute(this.wireCol, 3));
    wireGeo.setDrawRange(0, 0);
    this.wire = new LineSegments(
      wireGeo,
      ctx.tracker.material(
        new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8 }),
      ),
    );
    this.wire.frustumCulled = false;
    this.wire.visible = false;
    ctx.scene.add(this.wire);

    this.markPos = new Float32Array(this.sim.marks.length);
    this.markCol = new Float32Array(this.sim.marks.length);
    const markGeo = ctx.tracker.geometry(new BufferGeometry());
    markGeo.setAttribute('position', new Float32BufferAttribute(this.markPos, 3));
    markGeo.setAttribute('color', new Float32BufferAttribute(this.markCol, 3));
    markGeo.setDrawRange(0, 0);
    this.marks = new Points(
      markGeo,
      ctx.tracker.material(
        new PointsMaterial({
          size: 6,
          sizeAttenuation: false,
          vertexColors: true,
          depthTest: false,
          transparent: true,
          opacity: 0.95,
        }),
      ),
    );
    this.marks.frustumCulled = false;
    this.marks.visible = false;
    ctx.scene.add(this.marks);

    // pointer input BEFORE the orbit camera is constructed: a successful
    // pick swallows the event (stopImmediatePropagation), so left-drag only
    // orbits when nothing was grabbed
    const dom = ctx.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown, { signal: ctx.signal });
    window.addEventListener('pointermove', this.onPointerMove, { signal: ctx.signal });
    window.addEventListener('pointerup', this.onPointerUp, { signal: ctx.signal });
    this.orbit = new OrbitCamera(ctx.camera, dom, { signal: ctx.signal, radius: 12 });

    window.__physics = {
      launch: () => {
        this.drag?.detach();
        this.scene?.launch?.();
      },
      dragBody: (tag, ox, oy, oz) => this.debugDrag(tag, ox, oy, oz),
      releaseDrag: () => this.drag?.release(),
      bodyPos: (tag) => {
        const sim = this.sim;
        if (sim === null) return null;
        const idx = sim.taggedIndices()[tag];
        const body = idx !== undefined ? sim.trackedAt(idx) : null;
        if (body === null) return null;
        const p = body.translation();
        return [p.x, p.y, p.z];
      },
      sceneInfo: () => {
        const sim = this.sim;
        const st = this.scene?.stats() ?? { bodies: 0 };
        return {
          scene: this.scene?.name ?? 'none',
          bodies: st.bodies,
          active: sim?.activeCount ?? 0,
          physicsMs: sim?.physicsMs ?? 0,
          alpha: sim?.alpha ?? 0,
          worlds: liveWorlds,
          debug: this.debugOn ? 1 : 0,
          ...(st.extra ?? {}),
        };
      },
    };

    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /* ------------------------------- loading -------------------------------- */

  private showLoading(text: string): void {
    const app = this.ctx.renderer.domElement.parentElement;
    if (app === null || this.loadingEl !== null) return;
    window.__physicsLoadingShown = true;
    const el = document.createElement('div');
    el.className = 'chrome';
    el.style.cssText =
      'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:240px;' +
      'padding:12px 14px;background:rgba(14,14,18,0.72);border:1px solid rgba(255,255,255,0.09);' +
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);z-index:20;' +
      'font-size:11px;color:#7a7a82;letter-spacing:0.08em;text-align:center;';
    const style = document.createElement('style');
    style.textContent =
      '@keyframes physics-load{from{transform:translateX(-110%)}to{transform:translateX(260%)}}';
    const label = document.createElement('div');
    label.textContent = text;
    const bar = document.createElement('div');
    bar.style.cssText = 'height:2px;margin-top:10px;background:rgba(255,255,255,0.14);overflow:hidden;';
    const fill = document.createElement('div');
    fill.style.cssText =
      'height:100%;width:40%;background:var(--accent);animation:physics-load 1.1s ease-in-out infinite alternate;';
    bar.append(fill);
    el.append(style, label, bar);
    app.append(el);
    this.loadingEl = el;
  }

  private hideLoading(): void {
    this.loadingEl?.remove();
    this.loadingEl = null;
  }

  /* ------------------------------ scene mgmt ------------------------------ */

  private gravityY(): number {
    const on = Boolean(this.ctx.params['gravity'] ?? true);
    const scale = Number(this.ctx.params['gravityScale'] ?? 1);
    return on ? -9.81 * scale : 0;
  }

  private setScene(name: string): void {
    const sim = this.sim;
    const orbit = this.orbit;
    const drag = this.drag;
    if (sim === null || orbit === null || drag === null) return;
    const entry = SCENES[name] ?? (SCENES['stack'] as SceneEntry);
    drag.detach();
    this.scene?.dispose();
    this.scene = null;
    sim.resetWorld(this.gravityY());
    const scene = entry.create();
    this.scene = scene;
    this.sceneName = scene.name;
    scene.build({
      ctx: this.ctx,
      sim,
      rng: this.ctx.rng.fork(entry.salt),
      quality: this.ctx.quality,
      params: this.ctx.params,
    });
    const h = scene.cameraHint;
    orbit.snapTo(new Vector3(h.target[0], h.target[1], h.target[2]), h.radius, h.theta, h.phi);
    window.__physicsWorlds = liveWorlds;
  }

  private applyGravity(): void {
    const sim = this.sim;
    if (sim === null) return;
    sim.world.gravity.x = 0;
    sim.world.gravity.y = this.gravityY();
    sim.world.gravity.z = 0;
    sim.wakeAll();
  }

  /* --------------------------------- frame -------------------------------- */

  update(dt: number): void {
    const sim = this.sim;
    const scene = this.scene;
    const orbit = this.orbit;
    const drag = this.drag;
    if (sim === null || scene === null || orbit === null || drag === null) return;

    orbit.update(dt);
    drag.updateFrame(dt);
    sim.step(dt, {
      preStep: (h) => {
        drag.applySpring(h);
        scene.preStep?.(h);
      },
      onContacts:
        scene.onContacts !== undefined
          ? (events: ContactEventInfo[]) => scene.onContacts?.(events)
          : undefined,
      wantMarks: this.debugOn,
    });
    scene.sync(sim.alpha);
    if (this.debugOn) this.updateDebugView();
  }

  /** collider wireframes from Rapier's debug buffers + impulse-colored marks */
  private updateDebugView(): void {
    const sim = this.sim;
    if (sim === null) return;
    const buffers = sim.world.debugRender();
    const verts = buffers.vertices;
    const cols = buffers.colors;
    const vertCount = Math.min(verts.length / 3, DEBUG_CAP / 3, cols.length / 4);
    this.wirePos.set(verts.subarray(0, vertCount * 3));
    for (let i = 0; i < vertCount; i++) {
      this.wireCol[i * 3] = cols[i * 4] ?? 0;
      this.wireCol[i * 3 + 1] = cols[i * 4 + 1] ?? 0;
      this.wireCol[i * 3 + 2] = cols[i * 4 + 2] ?? 0;
    }
    const wireGeo = this.wire.geometry;
    (wireGeo.getAttribute('position') as Float32BufferAttribute).needsUpdate = true;
    (wireGeo.getAttribute('color') as Float32BufferAttribute).needsUpdate = true;
    wireGeo.setDrawRange(0, vertCount);

    const n = Math.min(sim.markCount, sim.marks.length / 3);
    this.markPos.set(sim.marks.subarray(0, n * 3));
    for (let i = 0; i < n; i++) {
      const t = Math.min(1, (sim.markMags[i] ?? 0) / 150);
      this.markCol[i * 3] = 1.0;
      this.markCol[i * 3 + 1] = 0.84 - 0.55 * t;
      this.markCol[i * 3 + 2] = 0.42 - 0.18 * t;
    }
    const markGeo = this.marks.geometry;
    (markGeo.getAttribute('position') as Float32BufferAttribute).needsUpdate = true;
    (markGeo.getAttribute('color') as Float32BufferAttribute).needsUpdate = true;
    markGeo.setDrawRange(0, n);
  }

  resize(): void {
    // camera aspect + post size are owned by the runtime; nothing per-demo
  }

  /* -------------------------------- params -------------------------------- */

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'scene':
        this.setScene(String(value));
        break;
      case 'gravity':
      case 'gravityScale':
        this.applyGravity();
        break;
      case 'debugView':
        this.debugOn = Boolean(value);
        if (this.wire !== undefined) this.wire.visible = this.debugOn;
        if (this.marks !== undefined) this.marks.visible = this.debugOn;
        break;
      case 'reset':
        this.setScene(this.sceneName);
        break;
      case 'launch':
        this.drag?.detach();
        this.scene?.launch?.();
        break;
      default:
        // sliders are read live from ctx.params by the scenes
        break;
    }
  }

  onQualityChange(_level: QualityLevel): void {
    // body counts depend on the level (stack cube, shards, marbles): rebuild
    this.setScene(this.sceneName);
  }

  /* -------------------------------- pointer ------------------------------- */

  private ndcRay(e: PointerEvent, outDir: Vector3): boolean {
    const dom = this.ctx.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    outDir
      .set(nx, ny, 0.5)
      .unproject(this.ctx.camera)
      .sub(this.ctx.camera.position)
      .normalize();
    return true;
  }

  private attachDrag(body: RAPIER.RigidBody, x: number, y: number, z: number): void {
    this.drag?.attach(body, x, y, z, {
      onUpdate: (ax, ay, az) => {
        this.tmpAnchor.set(ax, ay, az);
        this.scene?.onDragUpdate?.(body, this.tmpAnchor);
      },
      onRelease: () => this.scene?.onDragEnd?.(body, this.tmpAnchor) ?? null,
    });
  }

  private onPointerDown = (e: PointerEvent): void => {
    const sim = this.sim;
    const scene = this.scene;
    if (e.button !== 0 || sim === null || scene === null) return;
    if (!this.ndcRay(e, this.tmpDir)) return;
    const o = this.ctx.camera.position;
    const pick = sim.castPick(o.x, o.y, o.z, this.tmpDir.x, this.tmpDir.y, this.tmpDir.z);
    if (pick === null) return;
    if (scene.onDragStart?.(pick.body) === false) return;
    this.attachDrag(pick.body, pick.x, pick.y, pick.z);
    this.dragDist = Math.hypot(pick.x - o.x, pick.y - o.y, pick.z - o.z);
    this.draggingPointer = true;
    e.stopImmediatePropagation();
    e.preventDefault();
    this.ctx.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.draggingPointer || this.drag === null || !this.drag.active) return;
    if (!this.ndcRay(e, this.tmpDir)) return;
    const o = this.ctx.camera.position;
    this.drag.setTarget(
      o.x + this.tmpDir.x * this.dragDist,
      o.y + this.tmpDir.y * this.dragDist,
      o.z + this.tmpDir.z * this.dragDist,
    );
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.draggingPointer || e.button !== 0) return;
    this.draggingPointer = false;
    this.drag?.release();
  };

  /** debug-hook drag: grab a tagged body, hold it at grab-point + offset */
  private debugDrag(tag: string, ox: number, oy: number, oz: number): boolean {
    const sim = this.sim;
    const scene = this.scene;
    if (sim === null || scene === null) return false;
    const idx = sim.taggedIndices()[tag];
    const body = idx !== undefined ? sim.trackedAt(idx) : null;
    if (body === null) return false;
    if (scene.onDragStart?.(body) === false) return false;
    const p = body.translation();
    this.attachDrag(body, p.x, p.y, p.z);
    this.drag?.setTarget(p.x + ox, p.y + oy, p.z + oz);
    return true;
  }

  /* --------------------------------- misc --------------------------------- */

  hudLines(): string[] {
    const sim = this.sim;
    const scene = this.scene;
    if (sim === null || scene === null) return ['loading physics engine…'];
    const st = scene.stats();
    const extra = Object.entries(st.extra ?? {})
      .map(([k, v]) => ` · ${k} ${v}`)
      .join('');
    return [
      `${scene.name} · bodies ${st.bodies} · awake ${sim.activeCount}${extra}`,
      `physics ${sim.physicsMs.toFixed(2)} ms · steps ${sim.stepsLastFrame} · α ${sim.alpha.toFixed(2)}`,
    ];
  }

  dispose(): void {
    this.hideLoading();
    this.scene?.dispose();
    this.scene = null;
    this.drag?.detach();
    this.sim?.free();
    this.sim = null;
    // the light's shadow-map render target is renderer-owned and NOT covered
    // by ctx.tracker — free it explicitly or every mount leaks one texture
    this.sun?.shadow.dispose();
    this.sun = null;
    if (window.__physics !== undefined) delete window.__physics;
    window.__physicsWorlds = liveWorlds;
    // listeners die with ctx.signal; GPU resources die with ctx.tracker
  }
}

export const physicsDemo = new PhysicsDemo();
