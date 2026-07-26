/**
 * DEMO 4 — Voxel World. An infinite, editable, greedy-meshed voxel terrain
 * with baked ambient occlusion.
 *
 * World: 32³ chunks of Uint8Array block ids, generated column-wise in a
 * worker pool (2D FBM heightmap + ridged mountains, 3D-noise caves, water to
 * sea level, depth-banded ore veins, hash-placed trees). Same seed =>
 * byte-identical world; player edits persist as sparse per-chunk diffs in
 * IndexedDB keyed `seed:cx,cy,cz` and are re-applied on regeneration.
 *
 * Meshing: greedy six-direction sweeps with per-vertex AO (side1/side2/corner
 * => 0..3 => 0.45/0.65/0.85/1.0), merging only when id AND all four AO values
 * match, flipping the triangulation diagonal when ao0+ao2 > ao1+ao3. Two
 * geometry sets per chunk — opaque, then transparent (water/glass/leaves)
 * sorted back-to-front by chunk center. Mesh uploads are budgeted at 2/frame.
 *
 * Player: pointer-lock FPS — WASD, space jump, shift sneak, double-tap space
 * fly; axis-at-a-time swept AABB collision with one-block step-up and 100 ms
 * coyote time. Amanatides & Woo DDA targets blocks to break (hold, with
 * particles) and place (hotbar 1-9 / wheel).
 */
import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  Sphere,
  SphereGeometry,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { WorkerPool, defaultPoolSize } from '../../core/workers';
import {
  Block,
  BLOCKS,
  CHUNK,
  HARDNESS,
  HOTBAR,
  LIQUID,
  SEA_LEVEL,
  SOLID,
  WORLD_CHUNKS_Y,
  WORLD_HEIGHT,
} from './blocks';
import { createAtlas, type AtlasResult } from './atlas';
import { loadEditDiffs, putEditDiff } from './edits';
import { PAD, meshChunk, padIndex } from './mesher';
import { Player } from './player';
import { raycastVoxels, type RayHit } from './raycast';
import { chunkIndex, createWorld, type WorldFields } from './worldgen';
import type { GeomData, VoxelReply } from './voxel.worker';
import chunkVert from './shaders/chunk.vert.glsl';
import chunkFrag from './shaders/chunk.frag.glsl';
import skyVert from './shaders/sky.vert.glsl';
import skyFrag from './shaders/sky.frag.glsl';
import particlesVert from './shaders/particles.vert.glsl';
import particlesFrag from './shaders/particles.frag.glsl';

const ACCENT = '#7dd069';

/* ------------------------------ quality tables --------------------------- */

const RENDER_DISTANCE: Readonly<Record<QualityLevel, number>> = {
  low: 4,
  medium: 6,
  high: 10,
  ultra: 14,
};
const BURST_COUNT: Readonly<Record<QualityLevel, number>> = {
  low: 14,
  medium: 20,
  high: 26,
  ultra: 32,
};

/* -------------------------------- constants ------------------------------ */

const MESH_UPLOADS_PER_FRAME = 2;
const REACH = 8;
const PARTICLE_LIFE = 0.65;
const DEG = Math.PI / 180;

/** debug/e2e hook hung on window (pointer lock is unavailable headless) */
export interface VoxelDebug {
  teleport(x: number, y: number, z: number): void;
  look(yaw: number, pitch: number): void;
  lookAt(x: number, y: number, z: number): void;
  pos(): [number, number, number];
  setFly(on: boolean): void;
  breakAt(x: number, y: number, z: number): boolean;
  placeAt(x: number, y: number, z: number, id: number): boolean;
  burstAt(x: number, y: number, z: number, id: number): void;
  getBlock(x: number, y: number, z: number): number;
  findCave(): [number, number, number] | null;
  /** scene introspection for artifact bisection */
  probe(): {
    meshes: number;
    opaqueMeshes: number;
    transMeshes: number;
    dupMeshKeys: string[];
  };
  /** hide/show all transparent-pass chunk meshes */
  showTransparent(visible: boolean): void;
  /** hide/show all opaque-pass chunk meshes */
  showOpaque(visible: boolean): void;
  /** show only one chunk's meshes (artifact isolation) */
  showOnly(cx: number, cy: number, cz: number): void;
  /** remesh one chunk on the main thread (worker-transfer bisect) */
  meshLocal(cx: number, cy: number, cz: number): string;
  /** spawn a known-attribute test mesh with the chunk material */
  attrRepro(): void;
  /** attribute sanity of the first installed chunk mesh */
  attrDump(): Record<string, number> | null;
  /** per-mesh tile/index audit across all installed chunk meshes */
  tileAudit(): { checked: number; bad: string[] };
  /** raw geometry sanity: NaN, out-of-range verts/indices, non-axis tris */
  geometryAudit(): {
    meshes: number;
    nanVerts: number;
    outOfRange: number;
    outOfBoundsIdx: number;
    nonAxisTris: number;
    maxTriSpan: number;
  };
  stats(): {
    loaded: number;
    meshed: number;
    queued: number;
    tris: number;
    renderDistance: number;
    meshesInstalled: number;
    remeshQueued: number;
    persisted: number;
    editsStored: number;
    fly: boolean;
  };
}

declare global {
  interface Window {
    __voxel?: VoxelDebug;
  }
}

interface ChunkEntry {
  cx: number;
  cy: number;
  cz: number;
  blocks: Uint8Array | null;
  genInFlight: boolean;
  meshInFlight: boolean;
  meshed: boolean;
  dirty: boolean;
  wantedFrame: number;
  opaqueMesh: Mesh | null;
  transMesh: Mesh | null;
  tris: number;
}

interface Burst {
  points: Points;
  geo: BufferGeometry;
  t0: number;
}

interface SkyState {
  sunDir: Vector3;
  sunCol: Color;
  sunI: number;
  hemiSky: Color;
  hemiGround: Color;
  zenith: Color;
  horizon: Color;
}

const keyOf = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

function smooth01(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export class VoxelDemo implements Demo {
  readonly id = 'voxel';
  readonly title = 'Voxel World';
  readonly blurb = 'Infinite editable voxel terrain — greedy meshed, with baked ambient occlusion.';
  readonly tags = ['voxel', 'greedy-meshing', 'ambient-occlusion', 'worker', 'editable'] as const;
  readonly requires = ['webgl2'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'A chunked voxel world (32³ Uint8 chunks) generated in a worker pool: 2D FBM heightmap ' +
      'with ridged mountains, 3D-noise caves, depth-banded ores, hash-placed trees. Chunks are ' +
      'greedy meshed — six directional sweeps merge coplanar faces into maximal quads — with ' +
      'Minecraft-style baked ambient occlusion: each face vertex samples its three touching ' +
      'neighbors (side1, side2, corner) for an occlusion of 0..3 mapped to 0.45/0.65/0.85/1.0. ' +
      'Quads merge only when the block id and all four AO values agree, and the triangulation ' +
      'diagonal flips when ao0+ao2 > ao1+ao3 to avoid interpolation seams. Edits remesh only the ' +
      'touched chunk (plus border neighbors) and persist as sparse diffs in IndexedDB.',
    source: 'src/demos/voxel/mesher.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'slider', key: 'sunAzimuth', label: 'sun azimuth', min: 0, max: 360, step: 1, default: 130, unit: '°' },
      { kind: 'slider', key: 'sunElevation', label: 'sun elevation', min: -20, max: 90, step: 1, default: 55, unit: '°' },
      { kind: 'toggle', key: 'cycle', label: 'day/night cycle', default: false },
      { kind: 'slider', key: 'cycleSeconds', label: 'cycle length', min: 30, max: 600, step: 10, default: 180, unit: 's' },
      { kind: 'slider', key: 'fov', label: 'fov', min: 55, max: 110, step: 1, default: 75, unit: '°' },
      { kind: 'toggle', key: 'ao', label: 'ambient occlusion', default: true },
      { kind: 'toggle', key: 'fog', label: 'fog', default: true },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2.5, step: 0.05, default: 1 },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.4 },
    ],
    presets: [
      { name: 'midday', values: { sunElevation: 70, cycle: false } },
      { name: 'sunset', values: { sunElevation: 4, sunAzimuth: 255, cycle: false } },
      { name: 'night', values: { sunElevation: -14, cycle: false } },
      { name: 'flat light', values: { ao: false } },
    ],
  };

  private ctx!: DemoContext;
  private pool!: WorkerPool;
  private world!: WorldFields;
  private worldSeed = 1;
  private atlas!: AtlasResult;
  private disposed = false;

  private matOpaque!: ShaderMaterial;
  private matTrans!: ShaderMaterial;
  private skyMat!: ShaderMaterial;
  private skyMesh!: Mesh;
  private particleMat!: ShaderMaterial;
  private highlight!: LineSegments;
  private faceQuad!: Mesh;
  private reproMesh: Mesh | null = null;

  private player!: Player;
  private camera!: PerspectiveCamera;

  /* chunk state */
  private chunks = new Map<string, ChunkEntry>();
  private desiredCols: { cx: number; cz: number; d2: number }[] = [];
  private lastColX = Number.POSITIVE_INFINITY;
  private lastColZ = Number.POSITIVE_INFINITY;
  private renderDistance = RENDER_DISTANCE.low;
  private genInFlight = 0;
  private meshInFlight = 0;
  private meshReady: { entry: ChunkEntry; opaque: GeomData | null; transparent: GeomData | null }[] = [];
  private transList: Mesh[] = [];
  private loadedCount = 0;
  private meshedCount = 0;
  private totalTris = 0;
  private meshesInstalled = 0;
  private remeshQueued = 0;
  private frameNo = 0;

  /* edits */
  private edits = new Map<string, number[]>();
  private persistedCount = 0;
  private editsStored = 0;

  /* interaction */
  private target: RayHit | null = null;
  private breaking = false;
  private breakKey = '';
  private breakProgress = 0;
  private selected = 0;

  /* bursts */
  private bursts: Burst[] = [];

  /* sky */
  private sky: SkyState = {
    sunDir: new Vector3(0, 1, 0),
    sunCol: new Color(),
    sunI: 1,
    hemiSky: new Color(),
    hemiGround: new Color(),
    zenith: new Color(),
    horizon: new Color(),
  };

  /* DOM overlays */
  private hotbarEl: HTMLElement | null = null;private hotbarSlots: HTMLElement[] = [];
  private crosshairEl: HTMLElement | null = null;
  private hintEl: HTMLElement | null = null;
  private breakBarEl: HTMLElement | null = null;
  private breakFillEl: HTMLElement | null = null;

  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly v3 = new Vector3();
  private viewportH = 360;

  /* --------------------------------- init -------------------------------- */

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    this.camera = ctx.camera;
    this.camera.near = 0.1;
    this.camera.rotation.order = 'YXZ';
    this.renderDistance = RENDER_DISTANCE[ctx.quality];
    this.camera.far = this.renderDistance * CHUNK * 1.6 + 40;
    this.camera.updateProjectionMatrix();
    ctx.scene.background = new Color(0x0a0e18);

    this.worldSeed = ctx.rng.int(1, 0x7fffffff);
    this.world = createWorld(this.worldSeed);

    this.pool = new WorkerPool(
      () => new Worker(new URL('./voxel.worker.ts', import.meta.url), { type: 'module' }),
      Math.min(6, defaultPoolSize()),
    );
    ctx.signal.addEventListener('abort', () => this.pool.terminate(), { once: true });

    // --- atlas + materials
    this.atlas = createAtlas(ctx.rng.fork(0x51a7));
    // grazing-angle merged strips minify anisotropically; without this the
    // tiny mips bleed every tile into a flat gray (the "gray wedge" artifact)
    this.atlas.texture.anisotropy = Math.min(8, ctx.renderer.capabilities.getMaxAnisotropy());
    ctx.tracker.texture(this.atlas.texture);

    const sharedUniforms = () => ({
      uAtlas: { value: this.atlas.texture },
      uSunDir: { value: this.sky.sunDir },
      uSunCol: { value: this.sky.sunCol },
      uSunI: { value: 1.5 },
      uHemiSky: { value: this.sky.hemiSky },
      uHemiGround: { value: this.sky.hemiGround },
      uFogCol: { value: this.sky.horizon },
      uFogNear: { value: this.renderDistance * CHUNK * 0.5 },
      uFogFar: { value: this.renderDistance * CHUNK * 0.92 },
      uCamPos: { value: new Vector3() },
      uEmissiveI: { value: 2.2 },
      uAOEnabled: { value: 1 },
      uAlpha: { value: 1 },
    });
    this.matOpaque = ctx.tracker.material(
      new ShaderMaterial({ vertexShader: chunkVert, fragmentShader: chunkFrag, uniforms: sharedUniforms() }),
    );
    this.matTrans = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: chunkVert,
        fragmentShader: chunkFrag,
        uniforms: sharedUniforms(),
        transparent: true,
        depthWrite: false,
      }),
    );

    // --- sky dome (unit sphere scaled to the render distance)
    this.skyMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: skyVert,
        fragmentShader: skyFrag,
        uniforms: {
          uZenith: { value: this.sky.zenith },
          uHorizon: { value: this.sky.horizon },
          uSunDir: { value: this.sky.sunDir },
          uSunCol: { value: this.sky.sunCol },
          uSunI: { value: 1 },
        },
        side: BackSide,
        depthWrite: false,
      }),
    );
    this.skyMesh = new Mesh(ctx.tracker.geometry(new SphereGeometry(1, 40, 20)), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -100;
    this.skyMesh.scale.setScalar(this.renderDistance * CHUNK * 1.2);
    ctx.scene.add(this.skyMesh);

    // --- break particles (shared material; per-burst start time attribute)
    this.particleMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: particlesVert,
        fragmentShader: particlesFrag,
        uniforms: {
          uElapsed: { value: 0 },
          uLife: { value: PARTICLE_LIFE },
          uPixelScale: { value: 100 },
          uSunI: { value: 1 },
          uSunCol: { value: this.sky.sunCol },
          uHemiSky: { value: this.sky.hemiSky },
        },
        transparent: true,
        depthWrite: false,
      }),
    );

    // --- target highlight: wireframe box + face-aligned quad
    const hlGeo = ctx.tracker.geometry(new EdgesGeometry(new BoxGeometry(1.002, 1.002, 1.002)));
    // EdgesGeometry wraps its own box; keep the source geometry out of the scene
    const hlMat = ctx.tracker.material(new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
    this.highlight = new LineSegments(hlGeo, hlMat);
    this.highlight.visible = false;
    ctx.scene.add(this.highlight);

    this.faceQuad = new Mesh(
      ctx.tracker.geometry(new PlaneGeometry(1, 1)),
      ctx.tracker.material(
        new MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          side: DoubleSide,
        }),
      ),
    );
    this.faceQuad.visible = false;
    ctx.scene.add(this.faceQuad);

    // --- player + spawn (deterministic spiral to dry land)
    this.player = new Player({
      canvas: ctx.renderer.domElement,
      signal: ctx.signal,
      world: {
        isSolid: (x, y, z) => SOLID[this.getBlock(x, y, z)] === 1,
        isLiquid: (x, y, z) => LIQUID[this.getBlock(x, y, z)] === 1,
      },
      onLockChange: (locked) => {
        if (this.hintEl !== null) this.hintEl.style.display = locked ? 'none' : 'block';
      },
    });
    const [sx, sz] = this.findSpawn();
    const gh = this.world.groundAt(sx, sz);
    this.player.pos.set(sx + 0.5, gh + 1.001, sz + 0.5);
    this.player.yaw = 2.4;
    this.player.pitch = -0.12;

    // --- interaction listeners
    const canvas = ctx.renderer.domElement;
    canvas.addEventListener(
      'mousedown',
      (e) => {
        if (!this.player.locked) return;
        if (e.button === 0) this.breaking = true;
        else if (e.button === 2 && this.target !== null) this.tryPlace(this.target);
      },
      { signal: ctx.signal },
    );
    window.addEventListener(
      'mouseup',
      (e) => {
        if (e.button === 0) this.breaking = false;
      },
      { signal: ctx.signal },
    );
    canvas.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
      },
      { signal: ctx.signal },
    );
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.player.locked) return;
        this.selected = (this.selected + (e.deltaY > 0 ? 1 : -1) + HOTBAR.length) % HOTBAR.length;
        this.updateHotbar();
      },
      { signal: ctx.signal },
    );

    // --- DOM overlays
    this.buildOverlays();

    // --- post tuning: soft bloom for the emissive ores
    ctx.post.settings.bloom.threshold = 0.7;
    ctx.post.settings.bloom.intensity = 0.4;

    // --- persisted edits for this seed (before any gen job goes out)
    this.edits = await loadEditDiffs(this.worldSeed);
    this.editsStored = this.edits.size;
    if (ctx.signal.aborted) return;

    // --- debug / e2e hook
    const hook = this.buildDebugHook();
    window.__voxel = hook;
    ctx.signal.addEventListener(
      'abort',
      () => {
        if (window.__voxel === hook) delete window.__voxel;
      },
      { once: true },
    );

    // apply current param values
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  private findSpawn(): [number, number] {
    for (let r = 0; r <= 96; r++) {
      for (let a = 0; a < Math.max(1, r * 6); a++) {
        const ang = (a / Math.max(1, r * 6)) * Math.PI * 2;
        const x = Math.round(Math.cos(ang) * r * 2);
        const z = Math.round(Math.sin(ang) * r * 2);
        if (this.world.groundAt(x, z) > SEA_LEVEL + 1) return [x, z];
      }
    }
    return [0, 0];
  }

  /* ------------------------------ DOM overlays --------------------------- */

  private buildOverlays(): void {
    const app = this.ctx.renderer.domElement.parentElement;
    if (app === null) return;

    // crosshair
    const cross = document.createElement('div');
    cross.className = 'chrome';
    cross.style.cssText =
      'position:absolute;left:50%;top:50%;width:14px;height:14px;transform:translate(-50%,-50%);' +
      'mix-blend-mode:difference;pointer-events:none;z-index:20;';
    const hBar = document.createElement('div');
    hBar.style.cssText = 'position:absolute;left:0;top:7px;width:14px;height:1px;background:#fff;';
    const vBar = document.createElement('div');
    vBar.style.cssText = 'position:absolute;left:7px;top:0;width:1px;height:14px;background:#fff;';
    cross.append(hBar, vBar);
    app.append(cross);
    this.crosshairEl = cross;

    // break progress bar under the crosshair
    const bar = document.createElement('div');
    bar.className = 'chrome';
    bar.style.cssText =
      'position:absolute;left:50%;top:calc(50% + 16px);width:42px;height:3px;transform:translateX(-50%);' +
      'background:rgba(255,255,255,0.14);pointer-events:none;z-index:20;display:none;';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:0%;background:var(--accent);';
    bar.append(fill);
    app.append(bar);
    this.breakBarEl = bar;
    this.breakFillEl = fill;

    // hotbar
    const hot = document.createElement('div');
    hot.className = 'chrome';
    hot.style.cssText =
      'position:absolute;left:50%;bottom:14px;transform:translateX(-50%);display:flex;gap:4px;' +
      'padding:4px;background:rgba(14,14,18,0.72);border:1px solid rgba(255,255,255,0.09);' +
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);pointer-events:none;z-index:20;';
    this.hotbarSlots = HOTBAR.map((id, i) => {
      const slot = document.createElement('div');
      slot.style.cssText =
        'width:30px;height:30px;border:1px solid rgba(255,255,255,0.09);display:flex;' +
        'align-items:center;justify-content:center;position:relative;';
      slot.title = `${i + 1} — ${(BLOCKS[id] as (typeof BLOCKS)[number]).name}`;
      const icon = document.createElement('canvas');
      icon.width = 16;
      icon.height = 16;
      icon.style.cssText = 'width:22px;height:22px;image-rendering:pixelated;';
      const g = icon.getContext('2d');
      if (g !== null) {
        g.imageSmoothingEnabled = false;
        const tile = (BLOCKS[id] as (typeof BLOCKS)[number]).tiles.side;
        // canvas tiles are painted bottom-first; flip for display
        g.translate(0, 16);
        g.scale(1, -1);
        g.drawImage(
          this.atlas.canvas,
          (tile % 4) * 32 + 8,
          Math.floor(tile / 4) * 32 + 8,
          16,
          16,
          0,
          0,
          16,
          16,
        );
      }
      const num = document.createElement('span');
      num.textContent = String(i + 1);
      num.style.cssText =
        'position:absolute;left:2px;top:0;font-size:8px;color:rgba(255,255,255,0.45);';
      slot.append(icon, num);
      hot.append(slot);
      return slot;
    });
    app.append(hot);
    this.hotbarEl = hot;
    this.updateHotbar();

    // pointer-lock hint
    const hint = document.createElement('div');
    hint.className = 'chrome';
    hint.textContent =
      'click to play — wasd move · space jump · double-space fly · shift sneak · 1-9 / wheel blocks · hold lmb break · rmb place';
    hint.style.cssText =
      'position:absolute;left:50%;bottom:64px;transform:translateX(-50%);font-size:11px;' +
      'color:rgba(255,255,255,0.55);letter-spacing:0.05em;pointer-events:none;z-index:20;' +
      'background:rgba(14,14,18,0.6);padding:4px 10px;border:1px solid rgba(255,255,255,0.09);';
    app.append(hint);
    this.hintEl = hint;
  }

  private updateHotbar(): void {
    this.hotbarSlots.forEach((el, i) => {
      el.style.borderColor = i === this.selected ? 'var(--accent)' : 'rgba(255,255,255,0.09)';
      el.style.boxShadow = i === this.selected ? 'inset 0 0 0 1px var(--accent)' : 'none';
    });
  }

  /* ------------------------------ chunk access --------------------------- */

  getBlock(wx: number, wy: number, wz: number): number {
    if (wy < 0) return Block.Stone;
    if (wy >= WORLD_HEIGHT) return Block.Air;
    const cx = Math.floor(wx / CHUNK);
    const cy = Math.floor(wy / CHUNK);
    const cz = Math.floor(wz / CHUNK);
    const entry = this.chunks.get(keyOf(cx, cy, cz));
    if (entry === undefined || entry.blocks === null) return Block.Air;
    return (
      entry.blocks[chunkIndex(wx - cx * CHUNK, wy - cy * CHUNK, wz - cz * CHUNK)] ?? Block.Air
    );
  }

  private neighborhoodReady(cx: number, cy: number, cz: number): boolean {
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= WORLD_CHUNKS_Y) continue; // virtual air above / stone below
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0 && dz === 0) continue;
          const e = this.chunks.get(keyOf(cx + dx, ny, cz + dz));
          if (e === undefined || e.blocks === null) return false;
        }
      }
    }
    return true;
  }

  /** 34³ snapshot (one-voxel margin) handed to the mesh worker */
  private buildPadded(entry: ChunkEntry): Uint8Array {
    const out = new Uint8Array(PAD * PAD * PAD);
    const { cx, cy, cz } = entry;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        for (let dx = -1; dx <= 1; dx++) {
          const src =
            dx === 0 && dy === 0 && dz === 0
              ? entry
              : this.chunks.get(keyOf(cx + dx, ny, cz + dz));
          const blocks = src?.blocks ?? null;
          // padded-local start + run length for this neighbor slab
          const px = dx < 0 ? -1 : dx > 0 ? CHUNK : 0;
          const py = dy < 0 ? -1 : dy > 0 ? CHUNK : 0;
          const pz = dz < 0 ? -1 : dz > 0 ? CHUNK : 0;
          const lx = dx === 0 ? CHUNK : 1;
          const ly = dy === 0 ? CHUNK : 1;
          const lz = dz === 0 ? CHUNK : 1;
          const ox = dx < 0 ? CHUNK - 1 : 0;
          const oy = dy < 0 ? CHUNK - 1 : 0;
          const oz = dz < 0 ? CHUNK - 1 : 0;
          if (blocks === null) {
            if (ny < 0) {
              // below the world: solid stone so cy=0 bottom faces cull
              for (let zz = 0; zz < lz; zz++) {
                for (let yy = 0; yy < ly; yy++) {
                  for (let xx = 0; xx < lx; xx++) {
                    out[padIndex(px + xx, py + yy, pz + zz)] = Block.Stone;
                  }
                }
              }
            }
            continue; // above the top stays air
          }
          for (let zz = 0; zz < lz; zz++) {
            for (let yy = 0; yy < ly; yy++) {
              for (let xx = 0; xx < lx; xx++) {
                out[padIndex(px + xx, py + yy, pz + zz)] =
                  blocks[chunkIndex(ox + xx, oy + yy, oz + zz)] ?? Block.Air;
              }
            }
          }
        }
      }
    }
    return out;
  }

  /* ------------------------------- pipeline ------------------------------ */

  private rebuildDesired(pcx: number, pcz: number): void {
    const r = this.renderDistance;
    this.desiredCols = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        this.desiredCols.push({ cx: pcx + dx, cz: pcz + dz, d2 });
      }
    }
    this.desiredCols.sort((a, b) => a.d2 - b.d2);
    this.lastColX = pcx;
    this.lastColZ = pcz;

    this.camera.far = r * CHUNK * 1.6 + 40;
    this.camera.updateProjectionMatrix();
    this.skyMesh.scale.setScalar(r * CHUNK * 1.2);
    const fogOn = Boolean(this.ctx.params['fog'] ?? true);
    for (const m of [this.matOpaque, this.matTrans]) {
      m.uniforms['uFogNear']!.value = fogOn ? r * CHUNK * 0.5 : 1e9;
      m.uniforms['uFogFar']!.value = fogOn ? r * CHUNK * 0.92 : 1e9 + 1;
    }
  }

  private pumpChunks(): void {
    const pcx = Math.floor(this.player.pos.x / CHUNK);
    const pcz = Math.floor(this.player.pos.z / CHUNK);
    if (pcx !== this.lastColX || pcz !== this.lastColZ) this.rebuildDesired(pcx, pcz);

    const genCap = this.pool.size * 2;
    const meshCap = this.pool.size * 2;
    const frame = this.frameNo;

    for (const col of this.desiredCols) {
      for (let cy = 0; cy < WORLD_CHUNKS_Y; cy++) {
        const key = keyOf(col.cx, cy, col.cz);
        let entry = this.chunks.get(key);
        if (entry === undefined) {
          entry = {
            cx: col.cx,
            cy,
            cz: col.cz,
            blocks: null,
            genInFlight: false,
            meshInFlight: false,
            meshed: false,
            dirty: false,
            wantedFrame: frame,
            opaqueMesh: null,
            transMesh: null,
            tris: 0,
          };
          this.chunks.set(key, entry);
        }
        entry.wantedFrame = frame;

        if (entry.blocks === null && !entry.genInFlight && this.genInFlight < genCap) {
          this.queueGen(entry, key);
        } else if (
          entry.blocks !== null &&
          !entry.meshInFlight &&
          (entry.dirty || !entry.meshed) &&
          this.meshInFlight < meshCap &&
          this.neighborhoodReady(entry.cx, entry.cy, entry.cz)
        ) {
          this.queueMesh(entry, key);
        }
      }
    }

    // eviction beyond render distance (+ hysteresis), budgeted per frame
    let budget = 24;
    for (const [key, entry] of this.chunks) {
      if (budget <= 0) break;
      if (frame - entry.wantedFrame < 45) continue;
      const dx = entry.cx - pcx;
      const dz = entry.cz - pcz;
      const rr = this.renderDistance + 1;
      if (dx * dx + dz * dz <= rr * rr) continue;
      this.removeMeshes(entry);
      if (entry.meshed) this.meshedCount--;
      if (entry.blocks !== null) this.loadedCount--;
      this.chunks.delete(key);
      budget--;
    }

    // budgeted GPU uploads: <= 2 chunk meshes per frame
    let uploads = MESH_UPLOADS_PER_FRAME;
    while (uploads > 0 && this.meshReady.length > 0) {
      const job = this.meshReady.shift();
      if (job === undefined) break;
      if (this.chunks.get(keyOf(job.entry.cx, job.entry.cy, job.entry.cz)) !== job.entry) {
        job.entry.meshInFlight = false; // evicted before install
        continue;
      }
      this.installChunkMesh(job.entry, job.opaque, job.transparent);
      uploads--;
    }
  }

  private queueGen(entry: ChunkEntry, key: string): void {
    entry.genInFlight = true;
    this.genInFlight++;
    const edits = this.edits.get(key);
    this.pool
      .exec<VoxelReply>({
        kind: 'gen',
        cx: entry.cx,
        cy: entry.cy,
        cz: entry.cz,
        seed: this.worldSeed,
        edits: edits ?? undefined,
      })
      .then((r) => {
        entry.genInFlight = false;
        this.genInFlight--;
        if (this.disposed) return;
        if (!r.ok) {
          if (!this.ctx.signal.aborted) console.warn('[voxel] gen job failed', r.error);
          return;
        }
        if (r.kind !== 'gen') return;
        if (this.chunks.get(key) !== entry) return;
        entry.blocks = new Uint8Array(r.blocks);
        this.loadedCount++;
      })
      .catch(() => {
        entry.genInFlight = false;
        this.genInFlight--;
      });
  }

  private queueMesh(entry: ChunkEntry, key: string): void {
    entry.meshInFlight = true; // held until the mesh is actually installed
    entry.dirty = false;
    this.meshInFlight++;
    if (entry.meshed) this.remeshQueued++;
    const padded = this.buildPadded(entry);
    this.pool
      .exec<VoxelReply>(
        { kind: 'mesh', cx: entry.cx, cy: entry.cy, cz: entry.cz, padded: padded.buffer },
        [padded.buffer],
      )
      .then((r) => {
        this.meshInFlight--;
        if (this.disposed) {
          entry.meshInFlight = false;
          return;
        }
        if (!r.ok) {
          entry.meshInFlight = false;
          if (!this.ctx.signal.aborted) console.warn('[voxel] mesh job failed', r.error);
          return;
        }
        if (r.kind !== 'mesh') {
          entry.meshInFlight = false;
          return;
        }
        if (this.chunks.get(key) !== entry) {
          entry.meshInFlight = false;
          return;
        }
        this.meshReady.push({ entry, opaque: r.opaque, transparent: r.transparent });
      })
      .catch(() => {
        entry.meshInFlight = false;
        this.meshInFlight--;
      });
  }

  private buildChunkMesh(entry: ChunkEntry, data: GeomData, mat: ShaderMaterial): Mesh {
    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new BufferAttribute(data.normals, 3));
    geo.setAttribute('aUV', new BufferAttribute(data.uvs, 2));
    geo.setAttribute('aTile', new BufferAttribute(data.tiles, 1));
    geo.setAttribute('aAO', new BufferAttribute(data.aos, 1));
    geo.setAttribute('aEmissive', new BufferAttribute(data.emissive, 1));
    geo.setIndex(new BufferAttribute(data.indices, 1));
    const c = CHUNK / 2;
    geo.boundingSphere = new Sphere(new Vector3(c, c, c), CHUNK * 0.87);
    const mesh = new Mesh(geo, mat);
    mesh.position.set(entry.cx * CHUNK, entry.cy * CHUNK, entry.cz * CHUNK);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.ctx.scene.add(mesh);
    return mesh;
  }

  private installChunkMesh(entry: ChunkEntry, opaque: GeomData | null, trans: GeomData | null): void {
    this.removeMeshes(entry);
    entry.meshInFlight = false; // the pending job has now landed on the GPU
    let tris = 0;
    if (opaque !== null) {
      entry.opaqueMesh = this.buildChunkMesh(entry, opaque, this.matOpaque);
      tris += opaque.indices.length / 3;
    }
    if (trans !== null) {
      entry.transMesh = this.buildChunkMesh(entry, trans, this.matTrans);
      tris += trans.indices.length / 3;
    }
    entry.tris = tris;
    this.totalTris += tris;
    if (!entry.meshed) {
      entry.meshed = true;
      this.meshedCount++;
    }
    this.meshesInstalled++;
  }

  private removeMeshes(entry: ChunkEntry): void {
    for (const mesh of [entry.opaqueMesh, entry.transMesh]) {
      if (mesh === null) continue;
      this.ctx.scene.remove(mesh);
      const geo = mesh.geometry;
      this.ctx.tracker.release(geo);
      geo.dispose();
    }
    entry.opaqueMesh = null;
    entry.transMesh = null;
    this.totalTris -= entry.tris;
    entry.tris = 0;
  }

  /* ------------------------------- editing ------------------------------- */

  private applyEdit(wx: number, wy: number, wz: number, id: number): boolean {
    if (wy < 0 || wy >= WORLD_HEIGHT) return false;
    const cx = Math.floor(wx / CHUNK);
    const cy = Math.floor(wy / CHUNK);
    const cz = Math.floor(wz / CHUNK);
    const key = keyOf(cx, cy, cz);
    const lx = wx - cx * CHUNK;
    const ly = wy - cy * CHUNK;
    const lz = wz - cz * CHUNK;
    const idx = chunkIndex(lx, ly, lz);

    const entry = this.chunks.get(key);
    if (entry !== undefined && entry.blocks !== null) {
      entry.blocks[idx] = id;
      entry.dirty = true;
      // border edits change neighbor culling/AO — remesh those too
      if (lx === 0) this.markDirty(cx - 1, cy, cz);
      if (lx === CHUNK - 1) this.markDirty(cx + 1, cy, cz);
      if (ly === 0) this.markDirty(cx, cy - 1, cz);
      if (ly === CHUNK - 1) this.markDirty(cx, cy + 1, cz);
      if (lz === 0) this.markDirty(cx, cy, cz - 1);
      if (lz === CHUNK - 1) this.markDirty(cx, cy, cz + 1);
    }

    const diff = this.edits.get(key) ?? [];
    diff.push(idx, id);
    this.edits.set(key, diff);
    this.editsStored = this.edits.size;
    void putEditDiff(key, this.worldSeed, diff).then((ok) => {
      if (ok) this.persistedCount++;
    });
    return true;
  }

  private markDirty(cx: number, cy: number, cz: number): void {
    const e = this.chunks.get(keyOf(cx, cy, cz));
    if (e !== undefined && e.meshed) e.dirty = true;
  }

  private tryBreak(hit: RayHit): boolean {
    const id = this.getBlock(hit.x, hit.y, hit.z);
    if (SOLID[id] !== 1) return false;
    if (!this.applyEdit(hit.x, hit.y, hit.z, Block.Air)) return false;
    this.spawnBurst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, id);
    return true;
  }

  private tryPlace(hit: RayHit): boolean {
    const id = HOTBAR[this.selected] as number;
    const tx = hit.x + hit.nx;
    const ty = hit.y + hit.ny;
    const tz = hit.z + hit.nz;
    const cur = this.getBlock(tx, ty, tz);
    if (cur !== Block.Air && LIQUID[cur] !== 1) return false;
    // never place a solid block through the player's own body
    if (SOLID[id] === 1) {
      const p = this.player.pos;
      if (
        tx + 1 > p.x - 0.3 &&
        tx < p.x + 0.3 &&
        ty + 1 > p.y &&
        ty < p.y + 1.8 &&
        tz + 1 > p.z - 0.3 &&
        tz < p.z + 0.3
      ) {
        return false;
      }
    }
    return this.applyEdit(tx, ty, tz, id);
  }

  /* ------------------------------- particles ----------------------------- */

  private spawnBurst(x: number, y: number, z: number, blockId: number): void {
    const count = BURST_COUNT[this.ctx.quality];
    const tile = (BLOCKS[blockId] as (typeof BLOCKS)[number]).tiles.side;
    const cr = this.atlas.tileAvg[tile * 3] ?? 0.5;
    const cg = this.atlas.tileAvg[tile * 3 + 1] ?? 0.5;
    const cb = this.atlas.tileAvg[tile * 3 + 2] ?? 0.5;
    const positions = new Float32Array(count * 3);
    const vels = new Float32Array(count * 3);
    const cols = new Float32Array(count * 3);
    const t0s = new Float32Array(count);
    const rng = this.ctx.rng;
    const now = this.lastElapsed;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      positions[o] = x + rng.signed() * 0.3;
      positions[o + 1] = y + rng.signed() * 0.3;
      positions[o + 2] = z + rng.signed() * 0.3;
      vels[o] = rng.signed() * 2.4;
      vels[o + 1] = rng.next() * 3.4 + 0.8;
      vels[o + 2] = rng.signed() * 2.4;
      const v = 0.75 + rng.next() * 0.5;
      cols[o] = cr * v;
      cols[o + 1] = cg * v;
      cols[o + 2] = cb * v;
      t0s[i] = now;
    }
    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('aVel', new BufferAttribute(vels, 3));
    geo.setAttribute('aColor', new BufferAttribute(cols, 3));
    geo.setAttribute('aT0', new BufferAttribute(t0s, 1));
    const points = new Points(geo, this.particleMat);
    points.frustumCulled = false;
    this.ctx.scene.add(points);
    this.bursts.push({ points, geo, t0: now });
  }

  private updateBursts(elapsed: number): void {
    this.particleMat.uniforms['uElapsed']!.value = elapsed;
    this.particleMat.uniforms['uPixelScale']!.value =
      (this.viewportH / (2 * Math.tan((this.camera.fov * DEG) / 2))) * 0.14;
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i] as Burst;
      if (elapsed - b.t0 <= PARTICLE_LIFE + 0.05) continue;
      this.ctx.scene.remove(b.points);
      this.ctx.tracker.release(b.geo);
      b.geo.dispose();
      this.bursts.splice(i, 1);
    }
  }

  /* --------------------------------- sky --------------------------------- */

  private updateSunAndSky(elapsed: number): void {
    const p = this.ctx.params;
    const az = Number(p['sunAzimuth'] ?? 130);
    let el = Number(p['sunElevation'] ?? 55);
    if (Boolean(p['cycle'])) {
      const period = Math.max(30, Number(p['cycleSeconds'] ?? 180));
      el = Math.sin((elapsed / period) * Math.PI * 2) * 78;
    }
    const azr = az * DEG;
    const elr = el * DEG;
    const sd = this.sky.sunDir.set(
      Math.cos(elr) * Math.cos(azr),
      Math.sin(elr),
      Math.cos(elr) * Math.sin(azr),
    );
    const e = sd.y;
    const day = smooth01(-0.06, 0.24, e);
    const dusk = Math.exp(-Math.abs(e) * 8);

    const s = this.sky;
    s.sunI = 1.35 * day;
    s.sunCol.setRGB(1, 0.93, 0.78).lerp(new Color(1, 0.45, 0.2), dusk * (1 - day));
    s.hemiSky.setRGB(0.045, 0.06, 0.11).lerp(new Color(0.38, 0.46, 0.58), day);
    s.hemiGround.setRGB(0.028, 0.028, 0.05).lerp(new Color(0.26, 0.21, 0.16), day);
    s.zenith.setRGB(0.02, 0.03, 0.08).lerp(new Color(0.16, 0.38, 0.75), day);
    s.horizon
      .setRGB(0.04, 0.06, 0.12)
      .lerp(new Color(0.55, 0.68, 0.85), day)
      .add(new Color(0.85, 0.35, 0.12).multiplyScalar(dusk * 0.55));

    for (const m of [this.matOpaque, this.matTrans]) {
      m.uniforms['uSunI']!.value = s.sunI;
    }
    this.skyMat.uniforms['uSunI']!.value = 0.4 + 1.2 * day;
    this.particleMat.uniforms['uSunI']!.value = s.sunI;
    (this.ctx.scene.background as Color).copy(s.horizon);
  }

  /* --------------------------------- frame ------------------------------- */

  private lastElapsed = 0;

  update(dt: number, elapsed: number, frame: number): void {
    this.frameNo = frame;
    this.lastElapsed = elapsed;

    this.player.update(dt, performance.now());
    const cam = this.camera;
    this.player.eyePos(cam.position);
    cam.rotation.set(this.player.pitch, this.player.yaw, 0);
    if (this.player.digitPressed > 0) {
      this.selected = Math.min(HOTBAR.length - 1, this.player.digitPressed - 1);
      this.player.digitPressed = -1;
      this.updateHotbar();
    }

    this.pumpChunks();
    this.updateSunAndSky(elapsed);

    // shared uniforms that track the camera
    for (const m of [this.matOpaque, this.matTrans]) {
      (m.uniforms['uCamPos']!.value as Vector3).copy(cam.position);
    }
    this.skyMesh.position.copy(cam.position);
    this.skyMesh.updateMatrixWorld();

    // --- targeting + highlight
    const eye = this.player.eyePos(this.v1);
    const dir = this.player.lookDir(this.v2);
    this.target = raycastVoxels(eye, dir, REACH, (x, y, z) => this.getBlock(x, y, z), (id) => SOLID[id] === 1);
    if (this.target !== null) {
      const t = this.target;
      this.highlight.visible = true;
      this.highlight.position.set(t.x + 0.5, t.y + 0.5, t.z + 0.5);
      this.faceQuad.visible = true;
      this.faceQuad.position.set(
        t.x + 0.5 + t.nx * 0.504,
        t.y + 0.5 + t.ny * 0.504,
        t.z + 0.5 + t.nz * 0.504,
      );
      this.v3.set(t.nx, t.ny, t.nz);
      this.faceQuad.quaternion.setFromUnitVectors(this.v2.set(0, 0, 1), this.v3);
    } else {
      this.highlight.visible = false;
      this.faceQuad.visible = false;
    }

    // --- breaking (hold progress)
    if (this.breaking && this.target !== null) {
      const t = this.target;
      const key = `${t.x},${t.y},${t.z}`;
      if (key !== this.breakKey) {
        this.breakKey = key;
        this.breakProgress = 0;
      }
      this.breakProgress += dt / Math.max(0.05, HARDNESS[t.id] ?? 0.5);
      if (this.breakProgress >= 1) {
        this.tryBreak(t);
        this.breakProgress = 0;
        this.breakKey = '';
      }
    } else {
      this.breakProgress = 0;
      this.breakKey = '';
    }
    if (this.breakBarEl !== null && this.breakFillEl !== null) {
      const show = this.breaking && this.breakProgress > 0.02;
      this.breakBarEl.style.display = show ? 'block' : 'none';
      this.breakFillEl.style.width = `${Math.min(100, this.breakProgress * 100)}%`;
    }

    // --- transparent chunks back-to-front by center
    const list = this.transList;
    list.length = 0;
    for (const entry of this.chunks.values()) {
      if (entry.transMesh !== null) list.push(entry.transMesh);
    }
    list.sort((a, b) => b.position.distanceToSquared(cam.position) - a.position.distanceToSquared(cam.position));
    for (let i = 0; i < list.length; i++) (list[i] as Mesh).renderOrder = 10 + i;

    this.updateBursts(elapsed);
  }

  resize(_w: number, h: number, _dpr: number): void {
    this.viewportH = h;
  }

  /* -------------------------------- params ------------------------------- */

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'fov':
        this.camera.fov = Number(value);
        this.camera.updateProjectionMatrix();
        break;
      case 'ao':
        this.matOpaque.uniforms['uAOEnabled']!.value = Boolean(value) ? 1 : 0;
        this.matTrans.uniforms['uAOEnabled']!.value = Boolean(value) ? 1 : 0;
        break;
      case 'fog': {
        const r = this.renderDistance;
        const on = Boolean(value);
        for (const m of [this.matOpaque, this.matTrans]) {
          m.uniforms['uFogNear']!.value = on ? r * CHUNK * 0.5 : 1e9;
          m.uniforms['uFogFar']!.value = on ? r * CHUNK * 0.92 : 1e9 + 1;
        }
        break;
      }
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      default:
        break; // sun/cycle params are read live every frame
    }
  }

  onQualityChange(level: QualityLevel): void {
    this.renderDistance = RENDER_DISTANCE[level];
    // force the desired-column rebuild + far/fog/dome updates
    this.lastColX = Number.POSITIVE_INFINITY;
  }

  hudLines(): string[] {
    const p = this.player.pos;
    const queued = this.genInFlight + this.meshInFlight + this.meshReady.length;
    const lines = [
      `chunks ${this.loadedCount} loaded · ${this.meshedCount} meshed · ${queued} queued · rd ${this.renderDistance}`,
      `tris ${Math.round(this.totalTris).toLocaleString('en-US')} · pos ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}${this.player.fly ? ' · fly' : ''}`,
    ];
    if (this.target !== null) {
      const t = this.target;
      lines.push(`looking at ${(BLOCKS[t.id] as (typeof BLOCKS)[number]).name} (${t.x} ${t.y} ${t.z})`);
    } else {
      lines.push('looking at —');
    }
    lines.push(`seed ${this.ctx.rng.seed} · world ${this.worldSeed} · edits ${this.editsStored}`);
    return lines;
  }

  /* ------------------------------ debug hook ----------------------------- */

  private buildDebugHook(): VoxelDebug {
    return {
      teleport: (x, y, z) => {
        this.player.pos.set(x, y, z);
        this.player.vel.set(0, 0, 0);
      },
      look: (yaw, pitch) => {
        this.player.yaw = yaw;
        this.player.pitch = pitch;
      },
      lookAt: (x, y, z) => {
        const eye = this.player.eyePos(this.v1);
        const dx = x - eye.x;
        const dy = y - eye.y;
        const dz = z - eye.z;
        this.player.yaw = Math.atan2(-dx, -dz);
        this.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      },
      pos: () => [this.player.pos.x, this.player.pos.y, this.player.pos.z],
      setFly: (on) => {
        this.player.fly = on;
        this.player.vel.set(0, 0, 0);
      },
      breakAt: (x, y, z) => {
        const id = this.getBlock(x, y, z);
        if (SOLID[id] !== 1) return false;
        if (!this.applyEdit(x, y, z, Block.Air)) return false;
        this.spawnBurst(x + 0.5, y + 0.5, z + 0.5, id);
        return true;
      },
      placeAt: (x, y, z, id) => {
        const cur = this.getBlock(x, y, z);
        if (cur !== Block.Air && LIQUID[cur] !== 1) return false;
        if (id < 0 || id >= BLOCKS.length || id === Block.Air) return false;
        return this.applyEdit(x, y, z, id);
      },
      burstAt: (x, y, z, id) => {
        this.spawnBurst(x, y, z, id);
      },
      getBlock: (x, y, z) => this.getBlock(x, y, z),
      findCave: () => this.findCave(),
      probe: () => {
        const posCount = new Map<string, number>();
        let meshes = 0;
        let opaqueMeshes = 0;
        let transMeshes = 0;
        this.ctx.scene.traverse((o) => {
          const m = o as Mesh;
          if (m.isMesh !== true) return;
          if (m.material !== this.matOpaque && m.material !== this.matTrans) return;
          meshes++;
          const kind = m.material === this.matTrans ? 'T' : 'O';
          if (kind === 'T') transMeshes++;
          else opaqueMeshes++;
          const k = `${m.position.x},${m.position.y},${m.position.z},${kind}`;
          posCount.set(k, (posCount.get(k) ?? 0) + 1);
        });
        return {
          meshes,
          opaqueMeshes,
          transMeshes,
          dupMeshKeys: [...posCount.entries()]
            .filter(([, n]) => n > 1)
            .map(([k, n]) => `${k} x${n}`),
        };
      },
      showTransparent: (visible) => {
        for (const entry of this.chunks.values()) {
          if (entry.transMesh !== null) entry.transMesh.visible = visible;
        }
      },
      showOpaque: (visible) => {
        for (const entry of this.chunks.values()) {
          if (entry.opaqueMesh !== null) entry.opaqueMesh.visible = visible;
        }
      },
      geometryAudit: () => {
        let meshes = 0;
        let nanVerts = 0;
        let outOfRange = 0;
        let outOfBoundsIdx = 0;
        let nonAxisTris = 0;
        let maxTriSpan = 0;
        this.ctx.scene.traverse((o) => {
          const m = o as Mesh;
          if (m.isMesh !== true) return;
          if (m.material !== this.matOpaque && m.material !== this.matTrans) return;
          meshes++;
          const pos = m.geometry.getAttribute('position');
          const idx = m.geometry.getIndex();
          if (!pos || !idx) return;
          const pa = pos.array as Float32Array;
          const ia = idx.array as Uint32Array;
          for (let i = 0; i < pa.length; i++) {
            if (Number.isNaN(pa[i] as number)) nanVerts++;
            else if ((pa[i] as number) < -0.01 || (pa[i] as number) > CHUNK + 0.01) outOfRange++;
          }
          const vCount = pa.length / 3;
          for (let t = 0; t + 2 < ia.length; t += 3) {
            const a = ia[t] as number;
            const b = ia[t + 1] as number;
            const c = ia[t + 2] as number;
            if (a >= vCount || b >= vCount || c >= vCount) outOfBoundsIdx++;
            const ax = pa[a * 3] as number, ay = pa[a * 3 + 1] as number, az = pa[a * 3 + 2] as number;
            const bx = pa[b * 3] as number, by = pa[b * 3 + 1] as number, bz = pa[b * 3 + 2] as number;
            const cx = pa[c * 3] as number, cy = pa[c * 3 + 1] as number, cz = pa[c * 3 + 2] as number;
            const sx = Math.max(ax, bx, cx) - Math.min(ax, bx, cx);
            const sy = Math.max(ay, by, cy) - Math.min(ay, by, cy);
            const sz = Math.max(az, bz, cz) - Math.min(az, bz, cz);
            maxTriSpan = Math.max(maxTriSpan, sx, sy, sz);
            const flat = (sx === 0 ? 1 : 0) + (sy === 0 ? 1 : 0) + (sz === 0 ? 1 : 0);
            if (flat !== 1) nonAxisTris++;
          }
        });
        return { meshes, nanVerts, outOfRange, outOfBoundsIdx, nonAxisTris, maxTriSpan };
      },
      showOnly: (cx, cy, cz) => {
        for (const entry of this.chunks.values()) {
          const on = entry.cx === cx && entry.cy === cy && entry.cz === cz;
          if (entry.opaqueMesh !== null) entry.opaqueMesh.visible = on;
          if (entry.transMesh !== null) entry.transMesh.visible = on;
        }
      },
      meshLocal: (cx, cy, cz) => {
        // remesh one chunk on the MAIN THREAD (no worker/transfer) — bisects
        // worker-transfer corruption vs demo render state
        const entry = this.chunks.get(keyOf(cx, cy, cz));
        if (entry === undefined || entry.blocks === null) return 'no-blocks';
        const padded = this.buildPadded(entry);
        const mesh = meshChunk(padded);
        this.installChunkMesh(entry, mesh.opaque, mesh.transparent);
        return 'ok';
      },
      attrRepro: () => {
        // two known quads in front of the camera with the chunk material:
        // quad A all tile=2, quad B all tile=5 — if binding is right they
        // render with r=2/15 and r=5/15 in the tile diagnostic
        const geo = this.ctx.tracker.geometry(new BufferGeometry());
        const mk = (ox: number, tile: number) => {
          const pos: number[] = [];
          const nrm: number[] = [];
          const uv: number[] = [];
          const til: number[] = [];
          const ao: number[] = [];
          const em: number[] = [];
          const idx: number[] = [];
          const base = pos.length / 3;
          for (const [px, pz, s, t] of [
            [0, 0, 0, 0],
            [8, 0, 8, 0],
            [8, 8, 8, 8],
            [0, 8, 0, 8],
          ] as const) {
            pos.push(ox + px, 0, pz);
            nrm.push(0, 1, 0);
            uv.push(s, t);
            til.push(tile);
            ao.push(1);
            em.push(0);
          }
          idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
          return { pos, nrm, uv, til, ao, em, idx };
        };
        const a = mk(-9, 2);
        const b = mk(1, 5);
        const cat = (x: number[], y: number[]) => [...x, ...y];
        geo.setAttribute('position', new BufferAttribute(Float32Array.from(cat(a.pos, b.pos)), 3));
        geo.setAttribute('normal', new BufferAttribute(Float32Array.from(cat(a.nrm, b.nrm)), 3));
        geo.setAttribute('aUV', new BufferAttribute(Float32Array.from(cat(a.uv, b.uv)), 2));
        geo.setAttribute('aTile', new BufferAttribute(Float32Array.from(cat(a.til, b.til)), 1));
        geo.setAttribute('aAO', new BufferAttribute(Float32Array.from(cat(a.ao, b.ao)), 1));
        geo.setAttribute('aEmissive', new BufferAttribute(Float32Array.from(cat(a.em, b.em)), 1));
        const bidx = [...a.idx, ...b.idx.map((v) => v + 4)];
        geo.setIndex(new BufferAttribute(Uint32Array.from(bidx), 1));
        const mesh = new Mesh(geo, this.matOpaque);
        const p = this.player.eyePos(this.v1);
        const d = this.player.lookDir(this.v2);
        mesh.position.set(p.x + d.x * 14 - 0, p.y - 7, p.z + d.z * 14);
        this.ctx.scene.add(mesh);
        this.reproMesh = mesh;
      },
      attrDump: () => {
        // GL-level: active attributes + locations of the live chunk program
        const out: Record<string, number> = {};
        try {
          const props = (
            this.ctx.renderer as unknown as {
              properties: {
                get(m: unknown): { currentProgram?: { program: WebGLProgram } };
              };
            }
          ).properties.get(this.matOpaque);
          const gl = this.ctx.renderer.getContext() as WebGL2RenderingContext;
          const prog = props.currentProgram?.program;
          if (prog !== undefined) {
            const n = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES) as number;
            for (let i = 0; i < n; i++) {
              const info = gl.getActiveAttrib(prog, i);
              if (info !== null) {
                out[`attr_${info.name}`] = gl.getAttribLocation(prog, info.name);
              }
            }
          }
        } catch {
          out['error'] = 1;
        }
        return out;
      },
      tileAudit: () => {
        const bad: string[] = [];
        let checked = 0;
        for (const entry of this.chunks.values()) {
          for (const [kind, mesh] of [
            ['O', entry.opaqueMesh],
            ['T', entry.transMesh],
          ] as const) {
            if (mesh === null) continue;
            checked++;
            const tiles = mesh.geometry.getAttribute('aTile');
            const pos = mesh.geometry.getAttribute('position');
            const idx = mesh.geometry.index;
            if (tiles === undefined || pos === undefined || idx === null) {
              bad.push(`${kind}@${entry.cx},${entry.cy},${entry.cz}:missing-attrs`);
              continue;
            }
            const ta = tiles.array as Float32Array;
            let min = 99;
            let max = -1;
            for (let i = 0; i < ta.length; i++) {
              min = Math.min(min, ta[i] as number);
              max = Math.max(max, ta[i] as number);
            }
            // per-quad tile uniformity + index range
            let nonUniform = 0;
            let badIdx = 0;
            const ia = idx.array as Uint32Array;
            for (let q = 0; q < ta.length / 4; q++) {
              const t0 = ta[q * 4] as number;
              for (let k = 1; k < 4; k++) if (ta[q * 4 + k] !== t0) nonUniform++;
              for (let k = 0; k < 6; k++) {
                const v = ia[q * 6 + k] as number;
                if (v < q * 4 || v >= q * 4 + 4) badIdx++;
              }
            }
            if (nonUniform > 0 || badIdx > 0 || (kind === 'O' && (min < 0 || max === 5 || max === 8 || max === 9))) {
              bad.push(
                `${kind}@${entry.cx},${entry.cy},${entry.cz}:tiles ${min}..${max} nonUniform=${nonUniform} badIdx=${badIdx} verts=${ta.length}`,
              );
            }
          }
        }
        return { checked, bad };
      },
      stats: () => ({
        loaded: this.loadedCount,
        meshed: this.meshedCount,
        queued: this.genInFlight + this.meshInFlight + this.meshReady.length,
        tris: Math.round(this.totalTris),
        renderDistance: this.renderDistance,
        meshesInstalled: this.meshesInstalled,
        remeshQueued: this.remeshQueued,
        persisted: this.persistedCount,
        editsStored: this.editsStored,
        fly: this.player.fly,
      }),
    };
  }

  /** first air pocket with a solid roof — for the cave screenshot/e2e */
  private findCave(): [number, number, number] | null {
    const pcx = Math.floor(this.player.pos.x / CHUNK);
    const pcz = Math.floor(this.player.pos.z / CHUNK);
    const sorted = [...this.chunks.values()].sort(
      (a, b) =>
        (a.cx - pcx) ** 2 + (a.cz - pcz) ** 2 - ((b.cx - pcx) ** 2 + (b.cz - pcz) ** 2),
    );
    for (const entry of sorted) {
      if (entry.blocks === null) continue;
      for (let ly = 2; ly < CHUNK - 2; ly++) {
        const wy = entry.cy * CHUNK + ly;
        if (wy > SEA_LEVEL - 4) continue;
        for (let lz = 1; lz < CHUNK - 1; lz++) {
          for (let lx = 1; lx < CHUNK - 1; lx++) {
            if (entry.blocks[chunkIndex(lx, ly, lz)] !== Block.Air) continue;
            if (entry.blocks[chunkIndex(lx, ly + 1, lz)] !== Block.Air) continue;
            // needs a solid roof within 6 blocks and solid floor below
            if (SOLID[entry.blocks[chunkIndex(lx, ly - 1, lz)] as number] !== 1) continue;
            let roof = false;
            for (let k = 2; k <= 6 && ly + k < CHUNK; k++) {
              if (SOLID[entry.blocks[chunkIndex(lx, ly + k, lz)] as number] === 1) {
                roof = true;
                break;
              }
            }
            if (!roof) continue;
            return [
              entry.cx * CHUNK + lx + 0.5,
              entry.cy * CHUNK + ly + 0.01,
              entry.cz * CHUNK + lz + 0.5,
            ];
          }
        }
      }
    }
    return null;
  }

  dispose(): void {
    this.disposed = true;
    // active bursts: release geometries the tracker would otherwise hold
    for (const b of this.bursts) {
      this.ctx.scene.remove(b.points);
      this.ctx.tracker.release(b.geo);
      b.geo.dispose();
    }
    this.bursts = [];
    if (this.reproMesh !== null) {
      this.ctx.scene.remove(this.reproMesh);
      const geo = this.reproMesh.geometry;
      this.ctx.tracker.release(geo);
      geo.dispose();
      this.reproMesh = null;
    }
    this.meshReady = [];
    this.chunks.clear();
    this.hotbarEl?.remove();
    this.crosshairEl?.remove();
    this.hintEl?.remove();
    this.breakBarEl?.remove();
    this.hotbarEl = null;
    this.crosshairEl = null;
    this.hintEl = null;
    this.breakBarEl = null;
    this.breakFillEl = null;
    this.hotbarSlots = [];
    // everything else dies with the tracker / ctx.signal (worker pool included)
  }
}

export const voxelDemo = new VoxelDemo();
