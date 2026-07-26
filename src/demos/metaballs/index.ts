/**
 * Metaballs — CPU marching cubes in a worker, double-buffered so no frame
 * ever waits on the polygonizer: the worker fills one transferable buffer
 * set while the other is being rendered, and the two swap on reply.
 *
 * Field: f(p) = Σ sign(r_i)·r_i² / |p − c_i|² over up to 24 Lissajous-driven
 * balls (negative radii carve holes), one ball parked on the pointer ray
 * unprojected onto the camera's focal plane, and short-lived balls injected
 * on audio beats; bass scales radii. Vertices interpolate linearly to the
 * isolevel and take normals from central differences of the analytic field.
 *
 * Four materials, all with procedural environments: thin-film iridescence,
 * chrome into a cubemap baked at init from the environment dome, refractive
 * glass sampling a per-frame background RT with per-channel dispersion, and
 * a matcap painted onto an OffscreenCanvas at init.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  HalfFloatType,
  LinearFilter,
  Mesh,
  ShaderMaterial,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { WorkerPool } from '../../core/workers';
import {
  BallChoreography,
  BeatBallPool,
  FocalPlaneCamera,
  MAX_BALLS,
  MAX_BEAT_BALLS,
  type MotionMode,
} from './motion';
import { SUN_DIR, bakeCubemap, createEnvironmentDome, generateMatcap } from './environment';
import type { McWorkerReply, McWorkerRequest } from './mc.worker';
import metaballVert from './shaders/metaball.vert.glsl';
import iridescentFrag from './shaders/iridescent.frag.glsl';
import chromeFrag from './shaders/chrome.frag.glsl';
import glassFrag from './shaders/glass.frag.glsl';
import matcapFrag from './shaders/matcap.frag.glsl';

const ACCENT = '#7dd3fc';

/** per-level grid resolution (cells per side) */
const GRID: Readonly<Record<QualityLevel, number>> = {
  low: 32,
  medium: 48,
  high: 64,
  ultra: 80,
};

/** field domain: cube [-1.5, 1.5]³ */
const DOMAIN_HALF = 1.5;

const INIT_CAP_VERTS = 65_536;
const INIT_CAP_TRIS = 131_072;

type MaterialKind = 'iridescent' | 'chrome' | 'glass' | 'matcap';
const MATERIALS: readonly MaterialKind[] = ['iridescent', 'chrome', 'glass', 'matcap'];

interface BufSet {
  positions: ArrayBuffer;
  normals: ArrayBuffer;
  indices: ArrayBuffer;
}

interface GeometrySlot {
  geometry: BufferGeometry;
  posAttr: BufferAttribute;
  nrmAttr: BufferAttribute;
  idxAttr: BufferAttribute;
  capVerts: number;
  capTris: number;
}

function makeBufSet(capVerts: number, capTris: number): BufSet {
  return {
    positions: new ArrayBuffer(capVerts * 12),
    normals: new ArrayBuffer(capVerts * 12),
    indices: new ArrayBuffer(capTris * 12),
  };
}

function asMaterial(v: unknown): MaterialKind {
  const s = String(v);
  return (MATERIALS as readonly string[]).includes(s) ? (s as MaterialKind) : 'iridescent';
}

export class MetaballsDemo implements Demo {
  readonly id = 'metaballs';
  readonly title = 'Metaballs';
  readonly blurb = 'CPU marching-cubes blobs in a worker — iridescent, chrome, glass or matcap.';
  readonly tags = ['isosurface', 'marching-cubes', 'worker', 'audio'] as const;
  readonly requires = ['webgl2'] as const;
  readonly audioReactive = true;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'A scalar field f(p) = Σ sign(r_i)·r_i²/|p − c_i|² is sampled on a 32³–80³ grid ' +
      '(quality-dependent) and polygonized on the CPU in a worker with classic marching ' +
      'cubes — 256-case edge/triangle tables generated in code by face-contour tracing, ' +
      'vertices linearly interpolated to the isolevel, normals from central differences ' +
      'of the analytic field. Geometry is double-buffered with transferable arrays: the ' +
      'worker fills one buffer set while the other renders, so frames never stall. Balls ' +
      'ride per-axis Lissajous paths (a repel mode adds pairwise soft-core repulsion), one ' +
      'ball follows the pointer unprojected onto the focal plane, bass scales radii and ' +
      'beats inject short-lived balls; negative radii carve holes. Materials: thin-film ' +
      'iridescence (view-angle interference per wavelength), chrome reflecting a cubemap ' +
      'baked at init from the procedural environment dome, glass refracting a per-frame ' +
      'background render with per-channel dispersion, and a canvas-painted matcap.',
    source: 'src/demos/metaballs/marching-cubes.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      {
        kind: 'select',
        key: 'material',
        label: 'material',
        options: [
          { value: 'iridescent', label: 'thin-film iridescent' },
          { value: 'chrome', label: 'polished chrome' },
          { value: 'glass', label: 'refractive glass' },
          { value: 'matcap', label: 'matcap' },
        ],
        default: 'iridescent',
      },
      { kind: 'slider', key: 'balls', label: 'balls', min: 3, max: 24, step: 1, default: 9 },
      { kind: 'slider', key: 'isolevel', label: 'isolevel', min: 0.3, max: 3, step: 0.05, default: 1 },
      { kind: 'slider', key: 'radius', label: 'ball radius', min: 0.15, max: 0.6, step: 0.01, default: 0.32 },
      {
        kind: 'select',
        key: 'motion',
        label: 'motion',
        options: [
          { value: 'lissajous', label: 'lissajous' },
          { value: 'repel', label: 'repel each other' },
        ],
        default: 'lissajous',
      },
      { kind: 'slider', key: 'speed', label: 'motion speed', min: 0, max: 3, step: 0.05, default: 1 },
      { kind: 'toggle', key: 'mouseBall', label: 'mouse ball', default: true },
      { kind: 'toggle', key: 'negativeBalls', label: 'carve holes', default: false },
      { kind: 'toggle', key: 'beatBalls', label: 'beat balls', default: true },
      { kind: 'slider', key: 'audioAmount', label: 'audio reaction', min: 0, max: 2, step: 0.05, default: 1 },
      { kind: 'slider', key: 'thickness', label: 'film thickness', min: 100, max: 1000, step: 10, default: 420, unit: 'nm' },
      { kind: 'color', key: 'baseColor', label: 'base color', default: '#101418' },
      { kind: 'slider', key: 'refraction', label: 'refraction', min: 0, max: 1, step: 0.02, default: 0.55 },
      { kind: 'slider', key: 'dispersion', label: 'dispersion', min: 0, max: 0.25, step: 0.005, default: 0.14 },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.6 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2, step: 0.05, default: 1 },
      { kind: 'button', key: 'reseed', label: 'reseed motion' },
    ],
    presets: [
      { name: 'default', values: {} },
      {
        name: 'chrome soup',
        values: { material: 'chrome', balls: 14, radius: 0.28, speed: 1.4 },
      },
      {
        name: 'glass marbles',
        values: { material: 'glass', balls: 6, radius: 0.42, dispersion: 0.14, isolevel: 1.2 },
      },
      {
        name: 'oil slick',
        values: { material: 'iridescent', thickness: 700, baseColor: '#000000', negativeBalls: true },
      },
      {
        name: 'carved stone',
        values: { material: 'matcap', negativeBalls: true, balls: 12, speed: 0.4, radius: 0.38 },
      },
    ],
  };

  private ctx!: DemoContext;
  private pool!: WorkerPool;
  private choreo!: BallChoreography;
  private beatPool = new BeatBallPool();
  private controls!: FocalPlaneCamera;
  private mesh!: Mesh;
  private materials!: Record<MaterialKind, ShaderMaterial>;
  private glassRT!: WebGLRenderTarget;

  private material: MaterialKind = 'iridescent';
  private motionMode: MotionMode = 'lissajous';
  private mouseBall = true;

  /* double-buffer state */
  private slots: [GeometrySlot, GeometrySlot] | null = null;
  private front = 0;
  private freeSets: BufSet[] = [];
  private inFlight = false;
  private seq = 0;
  private gen = 0;

  private ballsArray = new Float32Array((MAX_BALLS + 1 + MAX_BEAT_BALLS) * 4);
  private ballCount = 0;
  private triCount = 0;
  private polyMs = 0;

  private pointerNdc: Vector2 | null = new Vector2(0.25, 0.15);
  private readonly mouseTarget = new Vector3();
  private readonly mousePos = new Vector3();
  private mouseInit = false;
  private readonly tmpV2 = new Vector2();

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    ctx.scene.background = new Color(0x04060b);

    this.pool = new WorkerPool(
      () => new Worker(new URL('./mc.worker.ts', import.meta.url), { type: 'module' }),
      1,
    );
    ctx.signal.addEventListener('abort', () => this.pool.terminate(), { once: true });

    this.choreo = new BallChoreography(ctx.rng);

    // environment first: the cubemap bake must see the dome unobstructed
    createEnvironmentDome(ctx);
    const envMap = bakeCubemap(ctx);
    const matcap = generateMatcap(ctx);

    this.glassRT = ctx.tracker.renderTarget(
      new WebGLRenderTarget(2, 2, {
        type: HalfFloatType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        depthBuffer: true,
      }),
    );

    this.materials = {
      iridescent: ctx.tracker.material(
        new ShaderMaterial({
          vertexShader: metaballVert,
          fragmentShader: iridescentFrag,
          uniforms: {
            uBase: { value: new Color('#101418') },
            uThickness: { value: 420 },
            uSunDir: { value: SUN_DIR },
          },
        }),
      ),
      chrome: ctx.tracker.material(
        new ShaderMaterial({
          vertexShader: metaballVert,
          fragmentShader: chromeFrag,
          uniforms: { uEnv: { value: envMap } },
        }),
      ),
      glass: ctx.tracker.material(
        new ShaderMaterial({
          vertexShader: metaballVert,
          fragmentShader: glassFrag,
          uniforms: {
            uBackground: { value: this.glassRT.texture },
            uEnv: { value: envMap },
            uResolution: { value: new Vector2(2, 2) },
            uRefraction: { value: 0.55 },
            uDispersion: { value: 0.14 },
          },
        }),
      ),
      matcap: ctx.tracker.material(
        new ShaderMaterial({
          vertexShader: metaballVert,
          fragmentShader: matcapFrag,
          uniforms: { uMatcap: { value: matcap } },
        }),
      ),
    };

    this.slots = [
      this.makeSlot(INIT_CAP_VERTS, INIT_CAP_TRIS),
      this.makeSlot(INIT_CAP_VERTS, INIT_CAP_TRIS),
    ];
    this.front = 0;
    this.freeSets = [
      makeBufSet(INIT_CAP_VERTS, INIT_CAP_TRIS),
      makeBufSet(INIT_CAP_VERTS, INIT_CAP_TRIS),
    ];

    this.mesh = new Mesh(this.slots[0].geometry, this.materials.iridescent);
    this.mesh.frustumCulled = false; // the field moves every frame
    ctx.scene.add(this.mesh);

    this.controls = new FocalPlaneCamera(ctx.camera, ctx.renderer.domElement, {
      signal: ctx.signal,
      radius: 3.4,
      theta: 0.6,
      phi: 1.15,
      minRadius: 1.6,
      maxRadius: 10,
    });
    this.controls.update(0);

    const dom = ctx.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove, { signal: ctx.signal });

    ctx.post.settings.bloom.threshold = 0.7;

    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /* --------------------------- geometry slots ---------------------------- */

  private makeSlot(capVerts: number, capTris: number): GeometrySlot {
    const geometry = this.ctx.tracker.geometry(new BufferGeometry());
    const posAttr = new BufferAttribute(new Float32Array(capVerts * 3), 3);
    const nrmAttr = new BufferAttribute(new Float32Array(capVerts * 3), 3);
    const idxAttr = new BufferAttribute(new Uint32Array(capTris * 3), 1);
    posAttr.setUsage(DynamicDrawUsage);
    nrmAttr.setUsage(DynamicDrawUsage);
    idxAttr.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('normal', nrmAttr);
    geometry.setIndex(idxAttr);
    geometry.setDrawRange(0, 0);
    geometry.boundingSphere = new Sphere(new Vector3(), DOMAIN_HALF * 2);
    return { geometry, posAttr, nrmAttr, idxAttr, capVerts, capTris };
  }

  private disposeSlot(slot: GeometrySlot): void {
    this.ctx.tracker.release(slot.geometry);
    slot.geometry.dispose();
  }

  /* ------------------------------ worker io ------------------------------ */

  private tryRequest(): void {
    if (this.inFlight || this.freeSets.length === 0 || this.ctx.signal.aborted) return;
    const set = this.freeSets.pop() as BufSet;
    this.inFlight = true;
    const gen = this.gen;
    const n = GRID[this.ctx.quality];
    const req: McWorkerRequest = {
      seq: ++this.seq,
      n,
      origin: -DOMAIN_HALF,
      h: (DOMAIN_HALF * 2) / n,
      iso: Number(this.ctx.params['isolevel'] ?? 1),
      balls: this.ballsArray.slice(0, this.ballCount * 4),
      positions: set.positions,
      normals: set.normals,
      indices: set.indices,
    };
    this.pool
      .exec<McWorkerReply>(req, [req.positions, req.normals, req.indices])
      .then((reply) => {
        this.inFlight = false;
        this.onReply(reply, gen);
      })
      .catch(() => {
        this.inFlight = false; // pool terminated mid-flight (dispose)
      });
  }

  private onReply(reply: McWorkerReply, gen: number): void {
    // the set always comes back into the free pool, even for stale replies
    this.freeSets.push({
      positions: reply.positions,
      normals: reply.normals,
      indices: reply.indices,
    });
    if (this.ctx.signal.aborted) return;
    this.polyMs = reply.ms;
    if (gen !== this.gen || this.slots === null) return; // quality changed mid-flight
    this.triCount = reply.triCount;

    const idx = 1 - this.front;
    let back = this.slots[idx] as GeometrySlot;
    const capV = reply.positions.byteLength / 12;
    const capT = reply.indices.byteLength / 12;
    if (capV > back.capVerts || capT > back.capTris) {
      this.disposeSlot(back);
      back = this.makeSlot(Math.ceil(capV * 1.25), Math.ceil(capT * 1.25));
      this.slots[idx] = back;
    }
    back.posAttr.array.set(new Float32Array(reply.positions, 0, reply.vertexCount * 3));
    back.nrmAttr.array.set(new Float32Array(reply.normals, 0, reply.vertexCount * 3));
    back.idxAttr.array.set(new Uint32Array(reply.indices, 0, reply.triCount * 3));
    for (const attr of [back.posAttr, back.nrmAttr]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, reply.vertexCount * 3);
      attr.needsUpdate = true;
    }
    back.idxAttr.clearUpdateRanges();
    back.idxAttr.addUpdateRange(0, reply.triCount * 3);
    back.idxAttr.needsUpdate = true;
    back.geometry.setDrawRange(0, reply.triCount * 3);

    this.front = idx;
    this.mesh.geometry = (this.slots[this.front] as GeometrySlot).geometry;
  }

  /* ------------------------------ interaction ---------------------------- */

  private onPointerMove = (e: PointerEvent): void => {
    const dom = this.ctx.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    if (this.pointerNdc === null) this.pointerNdc = new Vector2();
    this.pointerNdc.set(
      ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
    );
  };

  /* --------------------------------- frame ------------------------------- */

  update(dt: number, _elapsed: number, _frame: number): void {
    const p = this.ctx.params;
    this.controls.update(dt);

    // audio: bass scales radii, beat injects a short-lived ball
    const bassScale = 1 + Number(p['audioAmount'] ?? 1) * this.ctx.audio.bass * 0.8;
    if (this.ctx.audio.beat && Boolean(p['beatBalls'] ?? true)) {
      this.beatPool.spawn(this.ctx.rng, Math.min(Number(p['radius'] ?? 0.32) * 1.1, 0.55));
    }

    let count = this.choreo.pack(
      dt,
      this.motionMode,
      Number(p['balls'] ?? 9),
      Number(p['speed'] ?? 1),
      Number(p['radius'] ?? 0.32),
      bassScale,
      Boolean(p['negativeBalls'] ?? false),
      this.ballsArray,
    );

    // mouse ball on the focal plane
    if (this.mouseBall && this.pointerNdc !== null) {
      if (this.controls.unprojectToFocalPlane(this.pointerNdc, this.mouseTarget)) {
        if (this.mouseTarget.length() > 1.2) this.mouseTarget.setLength(1.2);
        if (!this.mouseInit) {
          this.mousePos.copy(this.mouseTarget);
          this.mouseInit = true;
        }
        this.mousePos.lerp(this.mouseTarget, 1 - Math.exp(-dt * 14));
        const o = count * 4;
        this.ballsArray[o] = this.mousePos.x;
        this.ballsArray[o + 1] = this.mousePos.y;
        this.ballsArray[o + 2] = this.mousePos.z;
        this.ballsArray[o + 3] = Math.min(Number(p['radius'] ?? 0.32) * bassScale, 0.6);
        count++;
      }
    }
    count += this.beatPool.pack(dt, count, this.ballsArray);
    this.ballCount = count;

    this.tryRequest();

    if (this.material === 'glass') this.renderGlassBackground();
  }

  /** render the scene minus the blob into the refraction background RT */
  private renderGlassBackground(): void {
    const r = this.ctx.renderer;
    const size = r.getDrawingBufferSize(this.tmpV2);
    if (this.glassRT.width !== size.x || this.glassRT.height !== size.y) {
      this.glassRT.setSize(size.x, size.y);
    }
    this.mesh.visible = false;
    r.setRenderTarget(this.glassRT);
    r.render(this.ctx.scene, this.ctx.camera);
    r.setRenderTarget(null);
    this.mesh.visible = true;
    const u = this.materials.glass.uniforms;
    (u['uResolution']!.value as Vector2).copy(size);
  }

  resize(_w: number, _h: number, _dpr: number): void {
    // the glass RT tracks the drawing buffer lazily in renderGlassBackground
  }

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'material':
        this.material = asMaterial(value);
        this.mesh.material = this.materials[this.material];
        break;
      case 'motion':
        this.motionMode = String(value) === 'repel' ? 'repel' : 'lissajous';
        break;
      case 'mouseBall':
        this.mouseBall = Boolean(value);
        break;
      case 'thickness':
        this.materials.iridescent.uniforms['uThickness']!.value = Number(value);
        break;
      case 'baseColor':
        (this.materials.iridescent.uniforms['uBase']!.value as Color).set(String(value));
        break;
      case 'refraction':
        this.materials.glass.uniforms['uRefraction']!.value = Number(value);
        break;
      case 'dispersion':
        this.materials.glass.uniforms['uDispersion']!.value = Number(value);
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'reseed':
        this.choreo.reseed(this.ctx.rng);
        this.beatPool.clear();
        this.mouseInit = false;
        break;
      default:
        break; // balls/isolevel/radius/speed/negativeBalls/beatBalls/audioAmount read live
    }
  }

  onQualityChange(_level: QualityLevel): void {
    // ctx.quality is already updated by the runtime; rebuild geometry slots
    // and buffer sets for the new grid, and drop in-flight stale replies
    this.gen++;
    if (this.slots !== null) {
      this.disposeSlot(this.slots[0]);
      this.disposeSlot(this.slots[1]);
      this.slots = [
        this.makeSlot(INIT_CAP_VERTS, INIT_CAP_TRIS),
        this.makeSlot(INIT_CAP_VERTS, INIT_CAP_TRIS),
      ];
      this.front = 0;
      this.mesh.geometry = this.slots[0].geometry;
    }
    this.freeSets = [
      makeBufSet(INIT_CAP_VERTS, INIT_CAP_TRIS),
      makeBufSet(INIT_CAP_VERTS, INIT_CAP_TRIS),
    ];
    this.triCount = 0;
  }

  hudLines(): string[] {
    const n = GRID[this.ctx.quality];
    return [
      `grid ${n}³ · ${this.triCount.toLocaleString('en-US')} tris`,
      `poly ${this.polyMs.toFixed(1)} ms (worker)`,
      `balls ${this.ballCount}`,
    ];
  }

  dispose(): void {
    // tracker kills geometry/materials/render targets/textures; the worker
    // pool and pointer listener hang off ctx.signal. Free the CPU-side sets.
    this.freeSets = [];
    this.slots = null;
    this.pointerNdc = null;
    this.beatPool.clear();
  }
}

export const metaballsDemo = new MetaballsDemo();
