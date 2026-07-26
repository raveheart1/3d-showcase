/**
 * Fluid — GPU stable fluids (Stam): semi-Lagrangian advection, vorticity
 * confinement, Jacobi pressure projection on ping-pong RGBA16F targets.
 * Left-drag stirs velocity + dye; right-drag paints obstacles in obstacle
 * mode. Presented flat through five palettes, or as a slowly rotating
 * liquid-metal slab displaced by dye density.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { GpuTimer } from '../../core/gpuTimer';
import { FluidSim, type FluidQuality, type SplatOp } from './sim';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import display2dFrag from './shaders/display2d.frag.glsl';
import slabVert from './shaders/slab.vert.glsl';
import slabFrag from './shaders/slab.frag.glsl';

const ACCENT = '#67e8f9';

/* per-level numeric tables — each demo declares its own */
const SIM_RES: Readonly<Record<QualityLevel, number>> = {
  low: 128,
  medium: 256,
  high: 512,
  ultra: 1024,
};
const PRESSURE_ITERS: Readonly<Record<QualityLevel, number>> = {
  low: 20,
  medium: 30,
  high: 50,
  ultra: 80,
};
const SLAB_SEGS: Readonly<Record<QualityLevel, number>> = {
  low: 128,
  medium: 192,
  high: 256,
  ultra: 320,
};

const MAX_OPS_PER_FRAME = 8;
const POINTER_QUEUE_CAP = 24;
const OBSTACLE_RADIUS = 0.018;
const PALETTE_INDEX: Record<string, number> = {
  inferno: 0,
  ice: 1,
  spectral: 2,
  mono: 3,
  hue: 4,
};

function qualityFor(level: QualityLevel): FluidQuality {
  const sim = SIM_RES[level];
  return { sim, dye: sim * 2, iters: PRESSURE_ITERS[level] };
}

/** hsv -> rgb with h in [0,1): cycling hues for splats and the emitter. */
function hsv(h: number, s: number, v: number): [number, number, number] {
  const f = (n: number): number => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

/** audio band choices for the rewirable mappings (audio panel + params) */
const BAND_OPTIONS = [
  { value: 'off', label: 'off' },
  { value: 'bass', label: 'bass' },
  { value: 'lowMid', label: 'low mid' },
  { value: 'mid', label: 'mid' },
  { value: 'treble', label: 'treble' },
  { value: 'level', label: 'level' },
  { value: 'beat', label: 'beat' },
] as const;

type Mode = '2d' | '3d';

export class FluidDemo implements Demo {
  readonly id = 'fluid';
  readonly title = 'Fluid';
  readonly blurb = 'GPU stable fluids — stir ink, carve swirls, pour it over a metal slab.';
  readonly tags = ['simulation', 'gpu', 'navier-stokes'] as const;
  readonly requires = ['webgl2', 'float-render'] as const;
  readonly audioReactive = true;
  readonly accent = ACCENT;
  readonly renderScale = { low: 0.85, medium: 1, high: 1, ultra: 1 } as const;
  readonly help = {
    description:
      'A GPU port of Jos Stam\'s "stable fluids". Velocity advects itself semi-Lagrangian ' +
      '(trace p - v*dt, bilinear sample), Gaussian splats inject pointer force and dye, ' +
      'vorticity confinement restores the small swirls the grid dissolves (force along the ' +
      'normalized gradient of |curl| crossed with curl; epsilon exposed), and 20-80 Jacobi ' +
      'iterations solve the pressure Poisson equation whose gradient is subtracted to keep ' +
      'the flow divergence-free. Dye lives at 2x the sim resolution with temperature in ' +
      'alpha; buoyancy lifts dense or hot fluid. Boundaries are free-slip (normal velocity ' +
      'negated) or toroidal. The 3D view turns dye density into a heightfield: displacement ' +
      'in the vertex shader, normals from the density gradient, an orbiting key light.',
    source: 'src/demos/fluid/sim.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      {
        kind: 'select',
        key: 'mode',
        label: 'view',
        options: [
          { value: '2d', label: '2d flat' },
          { value: '3d', label: '3d slab' },
        ],
        default: '2d',
      },
      {
        kind: 'select',
        key: 'palette',
        label: 'palette',
        options: [
          { value: 'inferno', label: 'inferno' },
          { value: 'ice', label: 'ice' },
          { value: 'spectral', label: 'spectral' },
          { value: 'mono', label: 'monochrome' },
          { value: 'hue', label: 'hue cycle' },
        ],
        default: 'inferno',
      },
      { kind: 'slider', key: 'curl', label: 'swirl ε', min: 0, max: 50, step: 1, default: 18 },
      { kind: 'slider', key: 'velDecay', label: 'vel decay', min: 0, max: 2, step: 0.01, default: 0.25, unit: '/s' },
      { kind: 'slider', key: 'dyeDecay', label: 'dye decay', min: 0, max: 2, step: 0.01, default: 0.12, unit: '/s' },
      { kind: 'toggle', key: 'warmStart', label: 'warm start', default: true },
      { kind: 'toggle', key: 'periodic', label: 'wrap edges', default: false },
      { kind: 'slider', key: 'radius', label: 'splat size', min: 0.001, max: 0.02, step: 0.0005, default: 0.006 },
      { kind: 'slider', key: 'force', label: 'splat force', min: 0, max: 6, step: 0.1, default: 2, unit: 'x' },
      { kind: 'toggle', key: 'emitter', label: 'emitter', default: true },
      { kind: 'slider', key: 'emitterRate', label: 'emitter rate', min: 0, max: 3, step: 0.05, default: 1, unit: 'x' },
      { kind: 'slider', key: 'buoyancy', label: 'buoyancy', min: 0, max: 1.5, step: 0.01, default: 0.3 },
      { kind: 'toggle', key: 'temperature', label: 'temperature', default: false },
      { kind: 'toggle', key: 'obstacles', label: 'obstacle mode', default: false },
      { kind: 'button', key: 'clearObstacles', label: 'clear obstacles' },
      { kind: 'button', key: 'resetFluid', label: 'reset fluid' },
      { kind: 'slider', key: 'slabHeight', label: 'slab height', min: 0, max: 1, step: 0.01, default: 0.4 },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.8 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2, step: 0.05, default: 1 },
      {
        kind: 'select',
        key: 'mapEmitter',
        label: 'audio → emitter',
        options: BAND_OPTIONS,
        default: 'bass',
      },
      {
        kind: 'select',
        key: 'mapBurst',
        label: 'audio → burst',
        options: BAND_OPTIONS,
        default: 'beat',
      },
    ],
    presets: [
      { name: 'default', values: {} },
      {
        name: 'ink in water',
        values: {
          palette: 'mono',
          curl: 6,
          dyeDecay: 0.04,
          emitter: false,
          buoyancy: 0.12,
          bloom: 0.4,
        },
      },
      {
        name: 'lava lamp',
        values: {
          palette: 'inferno',
          temperature: true,
          buoyancy: 0.8,
          emitter: true,
          emitterRate: 1.4,
          curl: 24,
          bloom: 1.1,
        },
      },
      {
        name: 'liquid metal',
        values: {
          mode: '3d',
          palette: 'spectral',
          slabHeight: 0.6,
          curl: 30,
          bloom: 1.0,
          dyeDecay: 0.08,
        },
      },
      {
        name: 'storm drain',
        values: {
          periodic: true,
          curl: 42,
          emitter: false,
          velDecay: 0.05,
          dyeDecay: 0.06,
          palette: 'ice',
        },
      },
    ],
  };

  private ctx!: DemoContext;
  private sim!: FluidSim;
  private gpuTimer!: GpuTimer;
  private gpuMs: number | null = null;
  private mode: Mode = '2d';
  private aspect = 1;
  private elapsed = 0;

  private displayMesh!: Mesh;
  private displayMat!: ShaderMaterial;
  private slabGroup!: Group;
  private slabMesh!: Mesh;
  private slabMat!: ShaderMaterial;

  private pointerQueue: SplatOp[] = [];
  private obstacleQueue: { x: number; y: number }[] = [];
  private lastUv: { x: number; y: number } | null = null;
  private dragButton = -1;

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    ctx.scene.background = new Color(0x05060a);
    this.aspect = ctx.camera.aspect > 0 ? ctx.camera.aspect : 1;

    this.sim = new FluidSim(ctx, qualityFor(ctx.quality));
    this.sim.aspect = this.aspect;
    this.gpuTimer = new GpuTimer(ctx.renderer);
    ctx.signal.addEventListener('abort', () => this.gpuTimer.dispose(), { once: true });

    // --- 2D presentation: a fullscreen triangle inside the scene
    const displayGeo = ctx.tracker.geometry(new BufferGeometry());
    displayGeo.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    this.displayMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: display2dFrag,
        depthTest: false,
        depthWrite: false,
        defines: { PERIODIC: 0, MANUAL_BILERP: this.sim.manualBilerp ? 1 : 0 },
        uniforms: {
          uDye: { value: null },
          uTexelD: { value: { x: 1, y: 1 } },
          uTime: { value: 0 },
          uPalette: { value: 0 },
        },
      }),
    );
    this.displayMesh = new Mesh(displayGeo, this.displayMat);
    this.displayMesh.frustumCulled = false;
    ctx.scene.add(this.displayMesh);

    // --- 3D presentation: dye-displaced heightfield slab
    this.slabGroup = new Group();
    this.slabMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: slabVert,
        fragmentShader: slabFrag,
        side: DoubleSide,
        defines: { PERIODIC: 0, MANUAL_BILERP: this.sim.manualBilerp ? 1 : 0 },
        uniforms: {
          uDye: { value: null },
          uTexelD: { value: { x: 1, y: 1 } },
          uHeight: { value: 0.4 },
          uLightDir: { value: new Vector3(0, 1, 0) },
          uAccent: { value: new Color(ACCENT) },
          uTime: { value: 0 },
        },
      }),
    );
    this.slabMesh = new Mesh(this.buildSlabGeo(SLAB_SEGS[ctx.quality]), this.slabMat);
    this.slabMesh.rotation.x = -Math.PI / 2; // local +Z (displacement) -> world +Y
    this.slabMesh.frustumCulled = false; // displaced in the vertex shader
    this.slabGroup.add(this.slabMesh);
    ctx.scene.add(this.slabGroup);

    // --- input: left-drag stirs, right-drag paints obstacles (obstacle mode)
    const dom = ctx.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown, { signal: ctx.signal });
    dom.addEventListener('pointermove', this.onPointerMove, { signal: ctx.signal });
    dom.addEventListener('pointerup', this.onPointerUp, { signal: ctx.signal });
    dom.addEventListener('pointercancel', this.onPointerUp, { signal: ctx.signal });
    dom.addEventListener('contextmenu', this.onContextMenu, { signal: ctx.signal });

    // --- post tuning
    ctx.post.settings.bloom.threshold = 0.55;
    ctx.post.settings.bloom.knee = 0.4;

    // --- deterministic opening state: a few seeded splats so the first
    // frames (and the gallery poster) are not empty
    const rng = ctx.rng;
    for (let i = 0; i < 5; i++) {
      const [r, g, b] = hsv(rng.next(), 0.85, 1);
      const angle = rng.range(0, Math.PI * 2);
      const speed = rng.range(0.25, 0.6) * this.sim.simRes;
      this.pointerQueue.push({
        x: rng.range(0.25, 0.75),
        y: rng.range(0.25, 0.75),
        dx: Math.cos(angle) * speed,
        dy: Math.sin(angle) * speed,
        r: r * 0.5,
        g: g * 0.5,
        b: b * 0.5,
        temp: 0,
        radius: 0.012,
      });
    }

    // apply all current param values (defaults or from URL)
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  private buildSlabGeo(segs: number): PlaneGeometry {
    return this.ctx.tracker.geometry(new PlaneGeometry(2, 2, segs, segs));
  }

  /* -------------------------------- input -------------------------------- */

  private onContextMenu = (e: Event): void => {
    e.preventDefault(); // right-drag is the obstacle brush
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.dragButton !== -1) return;
    if (e.button === 0) {
      this.dragButton = 0;
    } else if (e.button === 2 && this.obstacleMode()) {
      this.dragButton = 2;
    } else {
      return;
    }
    const uv = this.pointerUv(e);
    if (uv === null) {
      this.dragButton = -1;
      return;
    }
    this.lastUv = uv;
    this.ctx.renderer.domElement.setPointerCapture(e.pointerId);
    if (this.dragButton === 2) this.obstacleQueue.push({ x: uv.x, y: uv.y });
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.dragButton === -1 || this.lastUv === null) return;
    const uv = this.pointerUv(e);
    if (uv === null) {
      // pointer left the slab in 3d; resume cleanly on re-entry
      this.lastUv = null;
      return;
    }
    const from = this.lastUv;
    this.lastUv = uv;
    if (this.dragButton === 2) {
      this.obstacleQueue.push({ x: uv.x, y: uv.y });
      return;
    }
    const dux = uv.x - from.x;
    const duy = uv.y - from.y;
    if (dux === 0 && duy === 0) return;

    const p = this.ctx.params;
    const sim = this.sim.simRes;
    const force = Number(p['force'] ?? 2);
    let vx = dux * sim * force * 8;
    let vy = duy * sim * force * 8;
    // clamp: fast enough to whip, not fast enough to explode
    const maxV = sim * 2;
    const len = Math.hypot(vx, vy);
    if (len > maxV) {
      vx = (vx / len) * maxV;
      vy = (vy / len) * maxV;
    }
    const [r, g, b] = hsv(this.elapsed * 0.12 % 1, 0.85, 1);
    const dyeAmt = 0.35;
    this.pointerQueue.push({
      x: uv.x,
      y: uv.y,
      dx: vx,
      dy: vy,
      r: r * dyeAmt,
      g: g * dyeAmt,
      b: b * dyeAmt,
      temp: this.tempOn() ? 0.5 : 0,
      radius: Number(p['radius'] ?? 0.006),
    });
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.dragButton = -1;
    this.lastUv = null;
    const dom = this.ctx.renderer.domElement;
    if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
  };

  /** Pointer position in fluid uv space; null when the ray misses the slab. */
  private pointerUv(e: PointerEvent): { x: number; y: number } | null {
    const dom = this.ctx.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (this.mode === '2d') return { x: nx, y: 1 - ny };

    // 3d: intersect the pointer ray with the slab's local z=0 plane
    const cam = this.ctx.camera;
    cam.updateMatrixWorld();
    this.slabMesh.updateWorldMatrix(true, false);
    const origin = new Vector3().setFromMatrixPosition(cam.matrixWorld);
    const dir = new Vector3(nx * 2 - 1, -(ny * 2 - 1), 0.5)
      .unproject(cam)
      .sub(origin)
      .normalize();
    const inv = this.slabMesh.matrixWorld.clone().invert();
    origin.applyMatrix4(inv);
    dir.transformDirection(inv);
    if (Math.abs(dir.z) < 1e-6) return null;
    const t = -origin.z / dir.z;
    if (t <= 0) return null;
    const u = (origin.x + dir.x * t) / 2 + 0.5;
    const v = (origin.y + dir.y * t) / 2 + 0.5;
    if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) return null;
    return {
      x: Math.min(1, Math.max(0, u)),
      y: Math.min(1, Math.max(0, v)),
    };
  }

  private tempOn(): boolean {
    return Boolean(this.ctx.params['temperature']);
  }

  private obstacleMode(): boolean {
    return Boolean(this.ctx.params['obstacles']);
  }

  /** Continuous source: a dye blob wandering a Lissajous path, pushing
   *  velocity along its own direction of travel. */
  private emitterSplat(t: number, rate: number): SplatOp {
    const sim = this.sim.simRes;
    const x = 0.5 + 0.3 * Math.sin(t * 0.9);
    const y = 0.45 + 0.2 * Math.sin(t * 1.37 + 1.3);
    const dxd = 0.3 * 0.9 * Math.cos(t * 0.9);
    const dyd = 0.2 * 1.37 * Math.cos(t * 1.37 + 1.3) + 0.05;
    const [r, g, b] = hsv((t * 0.08 + 0.55) % 1, 0.85, 1);
    const amt = 0.28 * rate;
    return {
      x,
      y,
      dx: dxd * sim * 1.4,
      dy: dyd * sim * 1.4,
      r: r * amt,
      g: g * amt,
      b: b * amt,
      temp: this.tempOn() ? 0.5 * rate : 0,
      radius: 0.016,
    };
  }

  /* -------------------------------- frame -------------------------------- */

  private lastBurstBand = 0;

  private bandValue(sel: string): number {
    const a = this.ctx.audio;
    switch (sel) {
      case 'bass': return a.bass;
      case 'lowMid': return a.lowMid;
      case 'mid': return a.mid;
      case 'treble': return a.treble;
      case 'level': return a.level;
      case 'beat': return a.beat ? 1 : 0;
      default: return 0;
    }
  }

  update(dt: number, elapsed: number, _frame: number): void {
    this.elapsed = elapsed;
    const p = this.ctx.params;
    const sim = this.sim;

    const splats: SplatOp[] = [];
    if (Boolean(p['emitter'])) {
      // audio: the selected band pulses the emitter rate
      const band = this.bandValue(String(p['mapEmitter'] ?? 'bass'));
      splats.push(this.emitterSplat(elapsed, Number(p['emitterRate'] ?? 1) * (1 + 2.5 * band)));
    }
    // audio: burst splat on a rising edge of the selected band (beat by default)
    const burstSel = String(p['mapBurst'] ?? 'beat');
    const bv = this.bandValue(burstSel);
    if (burstSel !== 'off' && bv > 0.55 && this.lastBurstBand <= 0.55) {
      splats.push(this.emitterSplat(elapsed * 1.31 + 4.7, Number(p['emitterRate'] ?? 1) * 3));
    }
    this.lastBurstBand = bv;
    if (this.pointerQueue.length > POINTER_QUEUE_CAP) {
      this.pointerQueue.splice(0, this.pointerQueue.length - POINTER_QUEUE_CAP);
    }
    for (const s of this.pointerQueue.splice(0, MAX_OPS_PER_FRAME)) splats.push(s);
    const paints = this.obstacleQueue.splice(0, MAX_OPS_PER_FRAME);

    this.gpuTimer.beginFrame();
    for (const o of paints) sim.paintObstacle(o.x, o.y, OBSTACLE_RADIUS);
    sim.step(dt, splats, {
      curl: Number(p['curl'] ?? 18),
      buoyancy: Number(p['buoyancy'] ?? 0.3) * sim.simRes,
      tempLift: this.tempOn() ? 2.5 * sim.simRes : 0,
      warmStart: Boolean(p['warmStart']),
      velDecay: Number(p['velDecay'] ?? 0.25),
      dyeDecay: Number(p['dyeDecay'] ?? 0.12),
    });
    this.gpuTimer.endFrame();
    const ms = this.gpuTimer.poll();
    if (ms !== null) this.gpuMs = ms;

    // presentation uniforms
    const td = 1 / sim.dyeRes;
    const du = this.displayMat.uniforms;
    du['uDye']!.value = sim.dyeTexture;
    du['uTexelD']!.value.x = td;
    du['uTexelD']!.value.y = td;
    du['uTime']!.value = elapsed;
    du['uPalette']!.value = PALETTE_INDEX[String(p['palette'])] ?? 0;

    const su = this.slabMat.uniforms;
    su['uDye']!.value = sim.dyeTexture;
    su['uTexelD']!.value.x = td;
    su['uTexelD']!.value.y = td;
    su['uHeight']!.value = Number(p['slabHeight'] ?? 0.4);
    su['uTime']!.value = elapsed;
    (su['uLightDir']!.value as Vector3)
      .set(Math.cos(elapsed * 0.5), 1.15, Math.sin(elapsed * 0.5))
      .normalize();

    if (this.mode === '3d') {
      this.slabGroup.rotation.y += dt * 0.12;
    }
  }

  resize(w: number, h: number, _dpr: number): void {
    this.aspect = w / Math.max(1, h);
    this.sim.aspect = this.aspect;
  }

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'mode':
        this.applyMode(value === '3d' ? '3d' : '2d');
        break;
      case 'periodic':
        this.applyPeriodic(Boolean(value));
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'clearObstacles':
        this.sim.clearObstacles();
        break;
      case 'resetFluid':
        this.sim.clearAll();
        break;
      default:
        break; // everything else is read live in update()
    }
  }

  private applyMode(mode: Mode): void {
    this.mode = mode;
    const is3d = mode === '3d';
    this.displayMesh.visible = !is3d;
    this.slabGroup.visible = is3d;
    if (is3d) {
      const cam = this.ctx.camera;
      cam.position.set(0, 2.55, 3.05);
      cam.lookAt(0, 0.1, 0);
    }
    this.lastUv = null;
  }

  private applyPeriodic(periodic: boolean): void {
    this.sim.setPeriodic(periodic);
    for (const m of [this.displayMat, this.slabMat]) {
      m.defines['PERIODIC'] = periodic ? 1 : 0;
      m.needsUpdate = true;
    }
  }

  onQualityChange(level: QualityLevel): void {
    this.sim.rebuild(qualityFor(level));
    // slab tessellation follows the level; sim targets were rebuilt above
    const old = this.slabMesh.geometry;
    this.ctx.tracker.release(old);
    old.dispose();
    this.slabMesh.geometry = this.buildSlabGeo(SLAB_SEGS[level]);
  }

  hudLines(): string[] {
    const q = this.sim.quality;
    const warm = Boolean(this.ctx.params['warmStart']);
    return [
      `sim ${q.sim}² · dye ${q.dye}²`,
      `jacobi ${q.iters} (${warm ? 'warm' : 'cold'}) · ${this.sim.manualBilerp ? 'manual' : 'hw'} filter`,
      this.gpuMs !== null ? `sim gpu ${this.gpuMs.toFixed(2)} ms` : 'sim gpu n/a',
    ];
  }

  dispose(): void {
    // tracker kills geometry/materials/render targets (the sim's own RTs were
    // allocated through it); listeners hang off ctx.signal; the GPU timer is
    // disposed by its abort listener. Only local queues need clearing.
    this.pointerQueue.length = 0;
    this.obstacleQueue.length = 0;
    this.lastUv = null;
    this.dragButton = -1;
  }
}

export const fluidDemo = new FluidDemo();
