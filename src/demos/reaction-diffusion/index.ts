/**
 * Reaction–Diffusion — Gray–Scott on the GPU (ping-pong RG16F), mapped onto
 * 3D geometry. The B concentration drives vertex displacement, an emissive
 * color ramp and roughness; surface normals are rebuilt from the B gradient in
 * the fragment shader. The default torus samples the wrapped state texture on
 * a wrapped UV chart, so the pattern is genuinely seamless. Preset (f, k)
 * pairs morph over ~1s instead of snapping; an optional spatial gradient lets
 * several morphologies coexist. Left-drag on the mesh injects B; left-drag on
 * the background or right-drag orbits; the wheel zooms.
 */
import {
  Color,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  RepeatWrapping,
  RGFormat,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { FullscreenPass } from '../../post/fullscreen';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import simStepFrag from './shaders/sim-step.frag.glsl';
import simSeedFrag from './shaders/sim-seed.frag.glsl';
import simInjectFrag from './shaders/sim-inject.frag.glsl';
import displayVert from './shaders/display.vert.glsl';
import displayFrag from './shaders/display.frag.glsl';

const ACCENT = '#7dffc4';

/** per-level numeric tables */
const GRID_RES: Readonly<Record<QualityLevel, number>> = {
  low: 512,
  medium: 1024,
  high: 1024,
  ultra: 2048,
};
const STEPS_PER_FRAME: Readonly<Record<QualityLevel, number>> = {
  low: 8,
  medium: 16,
  high: 24,
  ultra: 32,
};

/** preset transitions interpolate f/k over this many seconds */
const MORPH_SECONDS = 1.0;
const MAX_STEPS_PER_FRAME = 64;
const MAX_SPLATS_PER_FRAME = 48;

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

type GeometryKind = 'torus' | 'plane' | 'sphere';

/** one morphing scalar: eases current -> target over MORPH_SECONDS */
interface MorphParam {
  cur: number;
  from: number;
  to: number;
  t: number; // 1 = settled
}

interface BrushPoint {
  u: number;
  v: number;
}

/**
 * Orbit + paint combined. Left-drag paints B when the drag starts on the
 * mesh, otherwise it orbits; right/middle-drag always orbits; wheel zooms.
 * Same critically damped smoothing as OrbitCamera — OrbitCamera itself
 * hard-binds left-drag to rotate, so painting needs its own handler.
 */
class PaintOrbitCamera {
  private camera: PerspectiveCamera;
  private radius: number;
  private theta: number;
  private phi: number;
  private goalRadius: number;
  private goalTheta: number;
  private goalPhi: number;
  private minRadius: number;
  private maxRadius: number;
  private mode: 'paint' | 'orbit' | null = null;
  private lastX = 0;
  private lastY = 0;
  private ndc = new Vector2();

  constructor(
    camera: PerspectiveCamera,
    dom: HTMLElement,
    opts: {
      signal: AbortSignal;
      radius: number;
      theta: number;
      phi: number;
      minRadius: number;
      maxRadius: number;
      pick: (ndc: Vector2) => BrushPoint | null;
      paint: (p: BrushPoint, first: boolean) => void;
    },
  ) {
    this.camera = camera;
    this.radius = this.goalRadius = opts.radius;
    this.theta = this.goalTheta = opts.theta;
    this.phi = this.goalPhi = opts.phi;
    this.minRadius = opts.minRadius;
    this.maxRadius = opts.maxRadius;
    const signal = opts.signal;

    const toNdc = (e: PointerEvent): Vector2 => {
      const rect = dom.getBoundingClientRect();
      this.ndc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -(((e.clientY - rect.top) / rect.height) * 2 - 1),
      );
      return this.ndc;
    };

    dom.addEventListener(
      'pointerdown',
      (e) => {
        if (this.mode !== null) return;
        if (e.button === 0) {
          const hit = opts.pick(toNdc(e));
          this.mode = hit !== null ? 'paint' : 'orbit';
          if (hit !== null) opts.paint(hit, true);
        } else if (e.button === 1 || e.button === 2) {
          this.mode = 'orbit';
        } else {
          return;
        }
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        dom.setPointerCapture(e.pointerId);
      },
      { signal },
    );
    dom.addEventListener(
      'pointermove',
      (e) => {
        if (this.mode === 'paint') {
          const hit = opts.pick(toNdc(e));
          if (hit !== null) opts.paint(hit, false);
        } else if (this.mode === 'orbit') {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          this.goalTheta -= dx * 0.006;
          this.goalPhi = Math.min(Math.PI - 0.05, Math.max(0.05, this.goalPhi - dy * 0.006));
        }
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      },
      { signal },
    );
    const end = (e: PointerEvent) => {
      this.mode = null;
      if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
    };
    dom.addEventListener('pointerup', end, { signal });
    dom.addEventListener('pointercancel', end, { signal });
    dom.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const scale = Math.exp(e.deltaY * 0.001);
        this.goalRadius = Math.min(
          this.maxRadius,
          Math.max(this.minRadius, this.goalRadius * scale),
        );
      },
      { signal, passive: false },
    );
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 12);
    this.theta += (this.goalTheta - this.theta) * k;
    this.phi += (this.goalPhi - this.phi) * k;
    this.radius += (this.goalRadius - this.radius) * k;
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.radius * sinPhi * Math.sin(this.theta),
      this.radius * Math.cos(this.phi),
      this.radius * sinPhi * Math.cos(this.theta),
    );
    this.camera.lookAt(0, 0, 0);
  }
}

export class ReactionDiffusionDemo implements Demo {
  readonly id = 'reaction-diffusion';
  readonly title = 'Reaction–Diffusion';
  readonly blurb = 'Gray–Scott morphologies grown on the GPU, wrapped onto a seamless torus.';
  readonly tags = ['reaction-diffusion', 'gray-scott', 'gpu-sim', 'procedural'] as const;
  readonly requires = ['webgl2', 'float-render'] as const;
  readonly audioReactive = true;
  readonly accent = ACCENT;
  readonly renderScale = { low: 0.75, medium: 1, high: 1, ultra: 1 } as const;
  readonly help = {
    description:
      'Two virtual chemicals react and diffuse through a ping-pong RG16F texture: ' +
      "A' = A + (Da·∇²A − A·B² + f·(1 − A))·dt and B' = B + (Db·∇²B + A·B² − (k + f)·B)·dt " +
      'with Da = 1.0, Db = 0.5, dt = 1.0 and a 3x3 Laplacian (0.05 corners, 0.20 edges, −1.0 ' +
      'center), wrapped at the borders. Each (f, k) pair grows a different morphology; presets ' +
      'glide between pairs over ~1s so the pattern reorganizes live, and an optional spatial ' +
      'gradient lets several morphologies share one frame. The B field displaces the mesh, ' +
      'drives an emissive ramp and roughness, and its gradient perturbs the normals; a warm ' +
      'key light and a cool rim light pick out the relief. Everything runs in fragment shaders ' +
      '— 8–32 iterations per frame at 512²–2048² depending on quality.',
    source: 'src/demos/reaction-diffusion/index.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      {
        kind: 'select',
        key: 'geometry',
        label: 'geometry',
        options: [
          { value: 'torus', label: 'torus (seamless)' },
          { value: 'plane', label: 'plane' },
          { value: 'sphere', label: 'sphere' },
        ],
        default: 'torus',
      },
      { kind: 'slider', key: 'feed', label: 'feed f', min: 0.02, max: 0.09, step: 0.0001, default: 0.0545 },
      { kind: 'slider', key: 'kill', label: 'kill k', min: 0.045, max: 0.07, step: 0.0001, default: 0.062 },
      { kind: 'toggle', key: 'gradient', label: 'f/k gradient', default: false },
      { kind: 'slider', key: 'speed', label: 'sim speed', min: 0.25, max: 3, step: 0.25, default: 1, unit: 'x' },
      { kind: 'slider', key: 'displace', label: 'displace', min: 0, max: 0.4, step: 0.005, default: 0.16 },
      { kind: 'slider', key: 'emissive', label: 'emissive', min: 0, max: 3, step: 0.05, default: 0.85 },
      { kind: 'slider', key: 'roughness', label: 'rough', min: 0.05, max: 1, step: 0.01, default: 0.55 },
      { kind: 'color', key: 'colorBase', label: 'base', default: '#141824' },
      { kind: 'color', key: 'colorMid', label: 'mid', default: '#2fbf9a' },
      { kind: 'color', key: 'colorHot', label: 'hot', default: '#f5ffc2' },
      { kind: 'slider', key: 'brush', label: 'brush', min: 0.004, max: 0.08, step: 0.002, default: 0.022 },
      { kind: 'toggle', key: 'spin', label: 'spin', default: true },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.55 },
      {
        kind: 'select',
        key: 'mapDisplace',
        label: 'audio → displace',
        options: BAND_OPTIONS,
        default: 'bass',
      },
      {
        kind: 'select',
        key: 'mapPulse',
        label: 'audio → seed pulse',
        options: BAND_OPTIONS,
        default: 'beat',
      },
      { kind: 'button', key: 'seedRandom', label: 'random seed' },
      { kind: 'button', key: 'seedCenter', label: 'center dot' },
      { kind: 'button', key: 'seedRing', label: 'ring' },
      { kind: 'button', key: 'clear', label: 'clear' },
    ],
    presets: [
      { name: 'coral', values: { feed: 0.0545, kill: 0.062 } },
      { name: 'mitosis', values: { feed: 0.0367, kill: 0.0649 } },
      { name: 'spots', values: { feed: 0.035, kill: 0.065 } },
      { name: 'worms', values: { feed: 0.078, kill: 0.061 } },
      { name: 'holes', values: { feed: 0.039, kill: 0.058 } },
      { name: 'maze', values: { feed: 0.029, kill: 0.057 } },
      { name: 'solitons', values: { feed: 0.03, kill: 0.062 } },
      { name: 'pulsating', values: { feed: 0.025, kill: 0.06 } },
    ],
  };

  private ctx!: DemoContext;
  private quality: QualityLevel = 'medium';
  private res = 1024;
  private lastSteps = 0;
  private lastPulseBand = 0;

  private pass!: FullscreenPass;
  private read!: WebGLRenderTarget;
  private write!: WebGLRenderTarget;
  private seedMat!: ShaderMaterial;
  private stepMat!: ShaderMaterial;
  private injectMat!: ShaderMaterial;
  private displayMat!: ShaderMaterial;

  private spinGroup!: Group;
  private meshes!: Record<GeometryKind, Mesh>;
  private activeGeometry: GeometryKind = 'torus';

  private controls!: PaintOrbitCamera;
  private raycaster = new Raycaster();
  private brushQueue: BrushPoint[] = [];
  private lastBrush: BrushPoint | null = null;

  private feed: MorphParam = { cur: 0.0545, from: 0.0545, to: 0.0545, t: 1 };
  private kill: MorphParam = { cur: 0.062, from: 0.062, to: 0.062, t: 1 };
  /** true while init() applies the starting params: snap f/k, don't morph */
  private snapMorph = true;

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    const { scene, tracker } = ctx;
    this.quality = ctx.quality;
    this.res = GRID_RES[ctx.quality];
    scene.background = new Color(0x0a0a0c);

    // --- ping-pong sim state (RG16F: r = A, g = B), wrapped for the Laplacian
    this.read = this.makeTarget(this.res);
    this.write = this.makeTarget(this.res);
    this.pass = tracker.track(new FullscreenPass());

    // --- materials
    const base = {
      vertexShader: fullscreenVert,
      depthTest: false,
      depthWrite: false,
    } as const;
    this.seedMat = tracker.material(
      new ShaderMaterial({
        ...base,
        fragmentShader: simSeedFrag,
        uniforms: {
          tState: { value: null },
          uMode: { value: 3 },
          uSeed: { value: 1 },
        },
      }),
    );
    this.stepMat = tracker.material(
      new ShaderMaterial({
        ...base,
        fragmentShader: simStepFrag,
        uniforms: {
          tState: { value: null },
          uTexel: { value: new Vector2(1 / this.res, 1 / this.res) },
          uFeed: { value: this.feed.cur },
          uKill: { value: this.kill.cur },
          uGradient: { value: 0 },
        },
      }),
    );
    this.injectMat = tracker.material(
      new ShaderMaterial({
        ...base,
        fragmentShader: simInjectFrag,
        uniforms: {
          tState: { value: null },
          uBrush: { value: new Vector2(0.5, 0.5) },
          uRadius: { value: 0.022 },
          uAmount: { value: 0.6 },
        },
      }),
    );
    this.displayMat = tracker.material(
      new ShaderMaterial({
        vertexShader: displayVert,
        fragmentShader: displayFrag,
        uniforms: {
          tState: { value: null },
          uTexel: { value: new Vector2(1 / this.res, 1 / this.res) },
          uDisplace: { value: 0.16 },
          uEmissive: { value: 0.85 },
          uRough: { value: 0.55 },
          uBump: { value: 1.8 },
          uColorBase: { value: new Color('#141824') },
          uColorMid: { value: new Color('#2fbf9a') },
          uColorHot: { value: new Color('#f5ffc2') },
          uKeyDir: { value: new Vector3(2.5, 3.5, 1.5).normalize() },
          uKeyColor: { value: new Color(1.0, 0.94, 0.86).multiplyScalar(1.35) },
          uRimDir: { value: new Vector3(-3.0, 1.6, -2.4).normalize() },
          uRimColor: { value: new Color(ACCENT).multiplyScalar(0.85) },
          uAmbient: { value: new Color(0.1, 0.12, 0.17).multiplyScalar(0.5) },
        },
      }),
    );

    // --- geometry: three charts over the same wrapped state texture
    this.spinGroup = new Group();
    this.spinGroup.rotation.y = 0.6;
    const tilt = new Group();
    tilt.rotation.x = -0.62;
    this.spinGroup.add(tilt);
    scene.add(this.spinGroup);

    const geoTorus = tracker.geometry(new TorusGeometry(1.15, 0.45, 180, 300));
    const geoPlane = tracker.geometry(new PlaneGeometry(2.7, 2.7, 256, 256));
    const geoSphere = tracker.geometry(new SphereGeometry(1.3, 224, 160));
    this.meshes = {
      torus: new Mesh(geoTorus, this.displayMat),
      plane: new Mesh(geoPlane, this.displayMat),
      sphere: new Mesh(geoSphere, this.displayMat),
    };
    for (const kind of ['torus', 'plane', 'sphere'] as const) {
      this.meshes[kind].visible = kind === this.activeGeometry;
      tilt.add(this.meshes[kind]);
    }

    // --- interaction: paint on the mesh, orbit elsewhere
    this.controls = new PaintOrbitCamera(ctx.camera, ctx.renderer.domElement, {
      signal: ctx.signal,
      radius: 3.4,
      theta: 0.7,
      phi: 1.05,
      minRadius: 1.8,
      maxRadius: 10,
      pick: (ndc) => this.pickUv(ndc),
      paint: (p, first) => this.queueStroke(p, first),
    });

    // --- post defaults tuned for this scene
    ctx.post.settings.bloom.threshold = 0.8;
    ctx.post.settings.bloom.knee = 0.45;

    // --- initial state: seeded random patches (deterministic per session seed)
    this.applySeedMode(3);

    // apply all current param values (defaults or from URL); f/k snap on boot
    this.snapMorph = true;
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
    this.snapMorph = false;
  }

  private makeTarget(res: number): WebGLRenderTarget {
    return this.ctx.tracker.renderTarget(
      new WebGLRenderTarget(res, res, {
        format: RGFormat,
        type: HalfFloatType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        wrapS: RepeatWrapping,
        wrapT: RepeatWrapping,
        depthBuffer: false,
        stencilBuffer: false,
      }),
    );
  }

  /** one fullscreen pass over the ping-pong pair, then swap */
  private runPass(mat: ShaderMaterial): void {
    mat.uniforms['tState']!.value = this.read.texture;
    this.pass.render(this.ctx.renderer, mat, this.write);
    const t = this.read;
    this.read = this.write;
    this.write = t;
  }

  private applySeedMode(mode: number): void {
    const u = this.seedMat.uniforms;
    u['uMode']!.value = mode;
    if (mode === 3) u['uSeed']!.value = this.ctx.rng.int(1, 16777216);
    this.runPass(this.seedMat);
  }

  private pickUv(ndc: Vector2): BrushPoint | null {
    this.raycaster.setFromCamera(ndc, this.ctx.camera);
    const hit = this.raycaster.intersectObject(this.meshes[this.activeGeometry], false)[0];
    const uv = hit?.uv;
    return uv ? { u: uv.x, v: uv.y } : null;
  }

  /** enqueue a brush stroke segment, subdividing long moves (wrap-aware) */
  private queueStroke(p: BrushPoint, first: boolean): void {
    const radius = Number(this.ctx.params['brush'] ?? 0.022);
    if (first || this.lastBrush === null) {
      this.brushQueue.push({ u: p.u, v: p.v });
    } else {
      let du = p.u - this.lastBrush.u;
      let dv = p.v - this.lastBrush.v;
      du -= Math.round(du); // wrap to [-0.5, 0.5]
      dv -= Math.round(dv);
      const dist = Math.hypot(du, dv);
      const steps = Math.min(12, Math.max(1, Math.ceil(dist / (radius * 0.5))));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        let u = this.lastBrush.u + du * t;
        let v = this.lastBrush.v + dv * t;
        u -= Math.floor(u);
        v -= Math.floor(v);
        this.brushQueue.push({ u, v });
      }
    }
    this.lastBrush = { u: p.u, v: p.v };
  }

  private setMorph(m: MorphParam, v: number): void {
    if (this.snapMorph) {
      m.cur = m.from = m.to = v;
      m.t = 1;
      return;
    }
    if (v === m.to) return;
    m.from = m.cur;
    m.to = v;
    m.t = 0;
  }

  update(dt: number, _elapsed: number, _frame: number): void {
    this.controls.update(dt);

    // f/k morph: presets glide over ~1s (smoothstep ease)
    for (const m of [this.feed, this.kill]) {
      if (m.t < 1) {
        m.t = Math.min(1, m.t + dt / MORPH_SECONDS);
        const e = m.t * m.t * (3 - 2 * m.t);
        m.cur = m.from + (m.to - m.from) * e;
      }
    }

    if (Boolean(this.ctx.params['spin'] ?? true)) this.spinGroup.rotation.y += dt * 0.22;

    // audio: band → displacement amplitude (recomputed from the base each frame)
    const a = this.ctx.audio;
    const band = (sel: string): number => {
      switch (sel) {
        case 'bass': return a.bass;
        case 'lowMid': return a.lowMid;
        case 'mid': return a.mid;
        case 'treble': return a.treble;
        case 'level': return a.level;
        case 'beat': return a.beat ? 1 : 0;
        default: return 0;
      }
    };
    this.displayMat.uniforms['uDisplace']!.value =
      Number(this.ctx.params['displace'] ?? 0.16) *
      (1 + 1.5 * band(String(this.ctx.params['mapDisplace'] ?? 'bass')));
    // audio: rising edge of the pulse band injects B at the center
    const pulseSel = String(this.ctx.params['mapPulse'] ?? 'beat');
    const pv = band(pulseSel);
    if (pulseSel !== 'off' && pv > 0.55 && this.lastPulseBand <= 0.55) {
      this.brushQueue.push({ u: 0.5, v: 0.5 });
    }
    this.lastPulseBand = pv;

    // brush splats first so strokes appear in this frame's steps
    let budget = MAX_SPLATS_PER_FRAME;
    while (budget-- > 0 && this.brushQueue.length > 0) {
      const p = this.brushQueue.shift() as BrushPoint;
      (this.injectMat.uniforms['uBrush']!.value as Vector2).set(p.u, p.v);
      this.runPass(this.injectMat);
    }
    if (this.brushQueue.length > 0) this.brushQueue.length = 0; // drop backlog

    const speed = Number(this.ctx.params['speed'] ?? 1);
    const steps = Math.min(
      MAX_STEPS_PER_FRAME,
      Math.max(1, Math.round(STEPS_PER_FRAME[this.quality] * speed)),
    );
    this.lastSteps = steps;
    const su = this.stepMat.uniforms;
    su['uFeed']!.value = this.feed.cur;
    su['uKill']!.value = this.kill.cur;
    for (let i = 0; i < steps; i++) this.runPass(this.stepMat);

    this.displayMat.uniforms['tState']!.value = this.read.texture;
  }

  resize(_w: number, _h: number, _dpr: number): void {
    // sim grid is view-independent; camera aspect handled by the runtime
  }

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'feed':
        this.setMorph(this.feed, Number(value));
        break;
      case 'kill':
        this.setMorph(this.kill, Number(value));
        break;
      case 'gradient':
        this.stepMat.uniforms['uGradient']!.value = Boolean(value) ? 1 : 0;
        break;
      case 'geometry':
        this.setGeometry(String(value));
        break;
      case 'displace':
        this.displayMat.uniforms['uDisplace']!.value = Number(value);
        break;
      case 'emissive':
        this.displayMat.uniforms['uEmissive']!.value = Number(value);
        break;
      case 'roughness':
        this.displayMat.uniforms['uRough']!.value = Number(value);
        break;
      case 'colorBase':
      case 'colorMid':
      case 'colorHot': {
        const uniformName = `u${key[0]!.toUpperCase()}${key.slice(1)}`;
        (this.displayMat.uniforms[uniformName]!.value as Color).set(String(value));
        break;
      }
      case 'brush':
        this.injectMat.uniforms['uRadius']!.value = Number(value);
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      case 'seedRandom':
        this.applySeedMode(3);
        break;
      case 'seedCenter':
        this.applySeedMode(1);
        break;
      case 'seedRing':
        this.applySeedMode(2);
        break;
      case 'clear':
        this.applySeedMode(0);
        break;
      case 'speed':
      case 'spin':
        break; // read live in update()
      default:
        break;
    }
  }

  private setGeometry(value: string): void {
    if (value !== 'torus' && value !== 'plane' && value !== 'sphere') return;
    this.activeGeometry = value;
    for (const kind of ['torus', 'plane', 'sphere'] as const) {
      this.meshes[kind].visible = kind === value;
    }
  }

  onQualityChange(level: QualityLevel): void {
    this.quality = level;
    const res = GRID_RES[level];
    if (res === this.res) return;

    // re-allocate the pair at the new resolution, copying the pattern across
    const oldRead = this.read;
    const oldWrite = this.write;
    this.res = res;
    this.read = this.makeTarget(res);
    this.write = this.makeTarget(res);

    const u = this.seedMat.uniforms;
    u['uMode']!.value = 4; // copy
    u['tState']!.value = oldRead.texture;
    this.pass.render(this.ctx.renderer, this.seedMat, this.write);
    const t = this.read;
    this.read = this.write;
    this.write = t;

    this.ctx.tracker.release(oldRead);
    this.ctx.tracker.release(oldWrite);
    oldRead.dispose();
    oldWrite.dispose();

    (this.stepMat.uniforms['uTexel']!.value as Vector2).set(1 / res, 1 / res);
    (this.displayMat.uniforms['uTexel']!.value as Vector2).set(1 / res, 1 / res);
  }

  hudLines(): string[] {
    const morphing = this.feed.t < 1 || this.kill.t < 1;
    return [
      `grid ${this.res}² rg16f`,
      `steps ${this.lastSteps}/frame`,
      `f ${this.feed.cur.toFixed(4)} k ${this.kill.cur.toFixed(4)}${morphing ? ' · morphing' : ''}`,
    ];
  }

  dispose(): void {
    // tracker kills geometries/materials/render targets/fullscreen pass;
    // pointer listeners hang off ctx.signal — nothing extra to release
  }
}

export const reactionDiffusionDemo = new ReactionDiffusionDemo();
