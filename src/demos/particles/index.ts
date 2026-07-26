/**
 * GPGPU Particles — up to a million points simulated entirely on the GPU
 * (ping-pong RGBA32F position/velocity textures, two fullscreen passes per
 * frame), morphing between procedurally generated target shapes: sphere,
 * torus knot, cube shell, Lorenz attractor, helix, and user-typed text.
 * Targets are sampled in a worker (area-weighted triangle sampling for
 * meshes, OffscreenCanvas glyph rasterization for text) and uploaded into
 * target textures; the velocity shader lerps between the previous and next
 * target with a per-particle delay, so transitions flow as a wave.
 *
 * Forces: analytic curl of a simplex noise potential, a per-particle spring
 * toward the morphed target, 1/r² repulsion from the unprojected pointer
 * ray, drag, optional gravity. Audio rewiring: any of bass/lowMid/mid/
 * treble/level/beat can drive attraction pulse, curl amplitude, shape
 * advance, and bloom. Color is a 5-stop ramp indexed by speed, drawn as
 * additive procedural sprites.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Matrix4,
  Points,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { OrbitCamera } from '../../core/controls';
import { GpuTimer } from '../../core/gpuTimer';
import { ParticleSim } from './sim';
import { TargetLibrary } from './targets';
import type { ShapeKind } from './shapes.worker';
import pointsVert from './shaders/points.vert.glsl';
import pointsFrag from './shaders/points.frag.glsl';

const ACCENT = '#a78bfa';

/** per-level particle texture edge; count = edge² (256²/512²/1024²/1024²) */
const TEX_SIZE: Readonly<Record<QualityLevel, number>> = {
  low: 256,
  medium: 512,
  high: 1024,
  ultra: 1024,
};

const SHAPES: readonly ShapeKind[] = ['sphere', 'torusKnot', 'cube', 'lorenz', 'helix', 'text'];
const EASE_INDEX: Record<string, number> = { linear: 0, smooth: 1, cubic: 2, overshoot: 3 };
const BAND_OPTIONS = [
  { value: 'off', label: 'off' },
  { value: 'bass', label: 'bass' },
  { value: 'lowMid', label: 'low mid' },
  { value: 'mid', label: 'mid' },
  { value: 'treble', label: 'treble' },
  { value: 'level', label: 'level' },
  { value: 'beat', label: 'beat' },
] as const;

const RAMP_KEYS = ['color0', 'color1', 'color2', 'color3', 'color4'] as const;
const FOV_TAN = Math.tan((50 * Math.PI) / 180 / 2); // shell camera fov is 50

function asShape(v: unknown): ShapeKind {
  const s = String(v);
  return (SHAPES as readonly string[]).includes(s) ? (s as ShapeKind) : 'sphere';
}

export class ParticlesDemo implements Demo {
  readonly id = 'particles';
  readonly title = 'GPGPU Particles';
  readonly blurb = 'A million GPU particles morphing between shapes, driven by sound.';
  readonly tags = ['particles', 'gpu', 'gpgpu', 'audio'] as const;
  readonly requires = ['webgl2', 'float-render'] as const;
  readonly audioReactive = true;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'Classic GPGPU particles: position (xyz + life) and velocity (xyz + seed) live in ' +
      'two RGBA32F ping-pong textures stepped by fullscreen passes — a velocity pass ' +
      '(curl of a 3-component simplex potential by central differences, a spring toward ' +
      'the morph target with per-particle stiffness, 1/r² repulsion from the unprojected ' +
      'pointer ray, drag, optional gravity) then an integration pass, with one swap after ' +
      'both. Target shapes are generated in a worker: mesh shapes are surface-sampled ' +
      'with area-weighted triangle selection (cumulative area table + binary search, then ' +
      'barycentric sampling), text is rasterized via OffscreenCanvas and extruded to a ' +
      'slab. Morphing lerps the two target textures per particle with a seed-delayed ' +
      'eased progress so the cloud flows instead of snapping. Rendering is a single ' +
      'THREE.Points draw: the vertex shader fetches state by texel coordinate, sizes by ' +
      'distance (clamped to 64px), and the fragment shader draws a soft procedural sprite ' +
      'colored by a 5-stop speed ramp, blended additively.',
    source: 'src/demos/particles/sim.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      {
        kind: 'select',
        key: 'shape',
        label: 'shape',
        options: [
          { value: 'sphere', label: 'sphere' },
          { value: 'torusKnot', label: 'torus knot' },
          { value: 'cube', label: 'cube shell' },
          { value: 'lorenz', label: 'lorenz' },
          { value: 'helix', label: 'helix' },
          { value: 'text', label: 'text' },
        ],
        default: 'sphere',
      },
      { kind: 'text', key: 'text', label: 'text', default: 'HELLO', maxLength: 24 },
      { kind: 'button', key: 'nextShape', label: 'next shape' },
      { kind: 'slider', key: 'morphTime', label: 'morph time', min: 0.4, max: 8, step: 0.1, default: 2.5, unit: 's' },
      {
        kind: 'select',
        key: 'ease',
        label: 'morph ease',
        options: [
          { value: 'smooth', label: 'smooth' },
          { value: 'cubic', label: 'cubic' },
          { value: 'linear', label: 'linear' },
          { value: 'overshoot', label: 'overshoot' },
        ],
        default: 'smooth',
      },
      { kind: 'slider', key: 'stagger', label: 'morph stagger', min: 0, max: 0.95, step: 0.05, default: 0.8 },
      { kind: 'slider', key: 'attract', label: 'attraction', min: 0, max: 40, step: 0.5, default: 10 },
      { kind: 'slider', key: 'curlAmp', label: 'curl amplitude', min: 0, max: 3, step: 0.05, default: 0.45 },
      { kind: 'slider', key: 'curlScale', label: 'curl scale', min: 0.1, max: 3, step: 0.05, default: 0.9 },
      { kind: 'slider', key: 'curlSpeed', label: 'curl speed', min: 0, max: 2, step: 0.05, default: 0.35 },
      { kind: 'slider', key: 'mouseStrength', label: 'mouse force', min: 0, max: 30, step: 0.5, default: 8 },
      { kind: 'slider', key: 'mouseRadius', label: 'mouse radius', min: 0.1, max: 3, step: 0.05, default: 1 },
      { kind: 'slider', key: 'drag', label: 'drag', min: 0, max: 4, step: 0.05, default: 1.2 },
      { kind: 'toggle', key: 'gravity', label: 'gravity', default: false },
      { kind: 'slider', key: 'size', label: 'point size', min: 0.002, max: 0.05, step: 0.001, default: 0.012 },
      { kind: 'slider', key: 'brightness', label: 'brightness', min: 0.02, max: 2, step: 0.01, default: 0.45 },
      { kind: 'slider', key: 'rampSpeed', label: 'ramp speed', min: 0.5, max: 8, step: 0.1, default: 2.5 },
      { kind: 'toggle', key: 'spin', label: 'spin', default: true },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.7 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2, step: 0.05, default: 1 },
      { kind: 'color', key: 'color0', label: 'ramp 1 slow', default: '#341a7a' },
      { kind: 'color', key: 'color1', label: 'ramp 2', default: '#7b4dff' },
      { kind: 'color', key: 'color2', label: 'ramp 3', default: '#00c2ff' },
      { kind: 'color', key: 'color3', label: 'ramp 4', default: '#ffe066' },
      { kind: 'color', key: 'color4', label: 'ramp 5 fast', default: '#ffffff' },
      { kind: 'select', key: 'mapAttract', label: 'audio → attraction', options: BAND_OPTIONS, default: 'bass' },
      { kind: 'select', key: 'mapCurl', label: 'audio → curl', options: BAND_OPTIONS, default: 'treble' },
      { kind: 'select', key: 'mapAdvance', label: 'audio → next shape', options: BAND_OPTIONS, default: 'beat' },
      { kind: 'select', key: 'mapBloom', label: 'audio → bloom', options: BAND_OPTIONS, default: 'level' },
      { kind: 'button', key: 'reset', label: 'reset particles' },
    ],
    presets: [
      { name: 'default', values: {} },
      {
        name: 'calm drift',
        values: { curlAmp: 0.25, attract: 5, morphTime: 5, drag: 1.6, bloom: 0.7 },
      },
      {
        name: 'strange attractor',
        values: { shape: 'lorenz', attract: 6, curlAmp: 0.9, curlScale: 1.4, morphTime: 3.5 },
      },
      {
        name: 'rave',
        values: {
          curlAmp: 1.4,
          curlSpeed: 1.2,
          attract: 14,
          morphTime: 0.9,
          ease: 'overshoot',
          stagger: 0.9,
          bloom: 1.2,
        },
      },
    ],
  };

  private ctx!: DemoContext;
  private sim!: ParticleSim;
  private targets!: TargetLibrary;
  private points!: Points;
  private pointsMat!: ShaderMaterial;
  private controls!: OrbitCamera;
  private gpuTimer!: GpuTimer;
  private gpuMs: number | null = null;

  private shapeSeed = 1;
  private currentShape: ShapeKind = 'sphere';
  private morphT = 1;
  private morphing = false;
  private gen = 0;
  private pendingShape: ShapeKind | null = null;
  private queued: { shape: ShapeKind; force: boolean } | null = null;

  private pointerNdc: Vector2 | null = null;
  private lastAdvanceBand = 0;
  private rayOrigin = new Vector3();
  private rayDir = new Vector3();
  private invMatrix = new Matrix4();
  private pixelScale = 600;

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    ctx.scene.background = new Color(0x04050a);

    this.gpuTimer = new GpuTimer(ctx.renderer);
    ctx.signal.addEventListener('abort', () => this.gpuTimer.dispose(), { once: true });

    this.targets = new TargetLibrary(ctx, TEX_SIZE[ctx.quality]);
    ctx.signal.addEventListener('abort', () => this.targets.terminate(), { once: true });

    this.shapeSeed = ctx.rng.int(1, 0x7fffffff);

    // --- initial shape: honor the URL param, fall back to sphere on failure
    const wanted = asShape(ctx.params['shape'] ?? 'sphere');
    const text = String(ctx.params['text'] ?? 'HELLO');
    let data = await this.targets.cook(wanted, text, this.shapeSeed);
    if (ctx.signal.aborted) return;
    if (data === null) {
      data = await this.targets.cook('sphere', text, this.shapeSeed);
      if (ctx.signal.aborted) return;
      if (data === null) throw new Error('particles: shape worker unavailable');
      this.currentShape = 'sphere';
    } else {
      this.currentShape = wanted;
    }
    this.targets.loadSettled(data);

    // --- sim core, seeded straight onto the shape
    this.sim = new ParticleSim(ctx, TEX_SIZE[ctx.quality]);
    this.sim.setTargets(this.targets.frontTex, this.targets.frontTex);
    this.sim.initParticles(this.targets.frontTex, ctx.rng.int(1, 0x7fffffff));

    // --- points draw: one vertex per particle, state fetched by texel coord
    this.pointsMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: pointsVert,
        fragmentShader: pointsFrag,
        blending: AdditiveBlending,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        uniforms: {
          uPositions: { value: null },
          uVelocities: { value: null },
          uSize: { value: 0.012 },
          uPixelScale: { value: this.pixelScale },
          uSpeedNorm: { value: 1 / 2.5 },
          uBoost: { value: 1 },
          uRamp: { value: RAMP_KEYS.map(() => new Color('#ffffff')) },
        },
      }),
    );
    this.points = new Points(this.buildPointsGeometry(TEX_SIZE[ctx.quality]), this.pointsMat);
    this.points.frustumCulled = false;
    ctx.scene.add(this.points);

    // --- camera + pointer (repulsion ray follows the cursor, no drag needed)
    this.controls = new OrbitCamera(ctx.camera, ctx.renderer.domElement, {
      signal: ctx.signal,
      radius: 3.6,
      theta: 0.7,
      phi: 1.2,
      minRadius: 1.5,
      maxRadius: 12,
    });
    this.controls.update(0);

    const dom = ctx.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove, { signal: ctx.signal });
    dom.addEventListener('pointerleave', this.onPointerLeave, { signal: ctx.signal });

    // --- post tuning for additive sprites
    ctx.post.settings.bloom.threshold = 0.4;
    ctx.post.settings.bloom.knee = 0.5;

    // apply all current param values (defaults or from URL)
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  private buildPointsGeometry(size: number): BufferGeometry {
    const count = size * size;
    // dummy positions — three derives the draw count from this attribute;
    // real positions are fetched from the state texture in the vertex shader
    const positions = new Float32Array(count * 3);
    const refs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      refs[i * 2] = i % size;
      refs[i * 2 + 1] = Math.floor(i / size);
    }
    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('aRef', new BufferAttribute(refs, 2));
    return geo;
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

  private onPointerLeave = (): void => {
    this.pointerNdc = null;
  };

  /* -------------------------------- morphing ----------------------------- */

  private requestShape(shape: ShapeKind, force = false): void {
    if (!force && shape === this.currentShape && !this.morphing && this.pendingShape === null) {
      return;
    }
    if (this.morphing || this.pendingShape !== null) {
      this.queued = { shape, force };
      return;
    }
    void this.launchGeneration(shape);
  }

  private async launchGeneration(shape: ShapeKind): Promise<void> {
    this.pendingShape = shape;
    const gen = ++this.gen;
    const text = String(this.ctx.params['text'] ?? 'HELLO');
    const data = await this.targets.cook(shape, text, this.shapeSeed);
    if (this.ctx.signal.aborted || gen !== this.gen) return;
    this.pendingShape = null;
    if (data === null) {
      // generation failed (e.g. blank text) — stay, but keep draining requests
      const q = this.queued;
      this.queued = null;
      if (q) this.requestShape(q.shape, q.force);
      return;
    }
    this.targets.beginMorph(data);
    this.sim.setTargets(this.targets.frontTex, this.targets.backTex);
    this.currentShape = shape;
    this.morphT = 0;
    this.morphing = true;
  }

  private advanceToNext(): void {
    const base = this.queued?.shape ?? this.pendingShape ?? this.currentShape;
    const idx = SHAPES.indexOf(base);
    const next = SHAPES[(idx + 1) % SHAPES.length] as ShapeKind;
    this.requestShape(next);
  }

  /* --------------------------------- frame ------------------------------- */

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
    const p = this.ctx.params;
    this.controls.update(dt);
    if (Boolean(p['spin'] ?? true)) this.points.rotation.y += dt * 0.22;

    // --- audio wiring: each target picks a band (or off)
    const attract =
      Number(p['attract'] ?? 8) * (1 + 2.2 * this.bandValue(String(p['mapAttract'] ?? 'bass')));
    const curlAmp =
      Number(p['curlAmp'] ?? 0.6) * (1 + 1.8 * this.bandValue(String(p['mapCurl'] ?? 'treble')));
    this.ctx.post.settings.bloom.intensity =
      Number(p['bloom'] ?? 0.9) * (1 + 1.6 * this.bandValue(String(p['mapBloom'] ?? 'level')));

    const advSel = String(p['mapAdvance'] ?? 'beat');
    const av = this.bandValue(advSel);
    if (advSel !== 'off' && av > 0.55 && this.lastAdvanceBand <= 0.55) this.advanceToNext();
    this.lastAdvanceBand = av;

    // --- morph progress
    if (this.morphing) {
      const morphTime = Math.max(0.1, Number(p['morphTime'] ?? 2.5));
      this.morphT = Math.min(1, this.morphT + dt / morphTime);
      if (this.morphT >= 1) {
        this.morphing = false;
        this.targets.settleMorph();
        this.sim.setTargets(this.targets.frontTex, this.targets.frontTex);
        const q = this.queued;
        this.queued = null;
        if (q) this.requestShape(q.shape, q.force);
      }
    }

    // --- pointer ray in shape-local space (the points mesh itself may spin)
    let mouseActive = false;
    if (this.pointerNdc !== null) {
      const cam = this.ctx.camera;
      cam.updateMatrixWorld();
      this.rayOrigin.setFromMatrixPosition(cam.matrixWorld);
      this.rayDir
        .set(this.pointerNdc.x, this.pointerNdc.y, 0.5)
        .unproject(cam)
        .sub(this.rayOrigin)
        .normalize();
      this.points.updateWorldMatrix(true, false);
      this.invMatrix.copy(this.points.matrixWorld).invert();
      this.rayOrigin.applyMatrix4(this.invMatrix);
      this.rayDir.transformDirection(this.invMatrix);
      mouseActive = true;
    }

    this.gpuTimer.beginFrame();
    this.sim.step({
      dt,
      morph: this.morphT,
      ease: EASE_INDEX[String(p['ease'] ?? 'smooth')] ?? 1,
      stagger: Number(p['stagger'] ?? 0.8),
      attract,
      curlAmp,
      curlScale: Number(p['curlScale'] ?? 0.9),
      curlTime: elapsed * Number(p['curlSpeed'] ?? 0.35),
      // extra damping while a morph is in flight so the cloud lands softly
      drag: Number(p['drag'] ?? 1.2) * (this.morphing ? 1.8 : 1),
      gravity: Boolean(p['gravity'] ?? false),
      mouseActive,
      mouseOrigin: this.rayOrigin,
      mouseDir: this.rayDir,
      mouseStrength: Number(p['mouseStrength'] ?? 8),
      mouseRadius: Number(p['mouseRadius'] ?? 1),
    });
    this.gpuTimer.endFrame();
    const ms = this.gpuTimer.poll();
    if (ms !== null) this.gpuMs = ms;

    const u = this.pointsMat.uniforms;
    u['uPositions']!.value = this.sim.positionTexture;
    u['uVelocities']!.value = this.sim.velocityTexture;
    u['uSize']!.value = Number(p['size'] ?? 0.012);
    u['uPixelScale']!.value = this.pixelScale;
    u['uSpeedNorm']!.value = 1 / Math.max(0.1, Number(p['rampSpeed'] ?? 2.5));
    // additive stacking: normalize brightness against particle density so the
    // cloud reads as a shaped glow at 65k and 1M alike
    const count = this.sim.size * this.sim.size;
    u['uBoost']!.value = Number(p['brightness'] ?? 0.45) * Math.pow(65536 / count, 0.75);
  }

  resize(_w: number, h: number, _dpr: number): void {
    // h is the drawing-buffer height in physical pixels
    this.pixelScale = h / (2 * FOV_TAN);
  }

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'shape':
        this.requestShape(asShape(value));
        break;
      case 'text':
        if (
          this.currentShape === 'text' ||
          this.pendingShape === 'text' ||
          this.queued?.shape === 'text'
        ) {
          this.requestShape('text', true);
        }
        break;
      case 'nextShape':
        this.advanceToNext();
        break;
      case 'reset':
        this.resetParticles();
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'color0':
      case 'color1':
      case 'color2':
      case 'color3':
      case 'color4': {
        const i = RAMP_KEYS.indexOf(key as (typeof RAMP_KEYS)[number]);
        const ramp = this.pointsMat.uniforms['uRamp']!.value as Color[];
        ramp[i]?.set(String(value));
        break;
      }
      default:
        break; // everything else is read live in update()
    }
  }

  /** Re-seed the cloud onto the current (or in-flight destination) shape. */
  private resetParticles(): void {
    this.queued = null;
    if (this.morphing) {
      this.morphing = false;
      this.morphT = 1;
      this.targets.settleMorph();
      this.sim.setTargets(this.targets.frontTex, this.targets.frontTex);
    }
    this.sim.initParticles(this.targets.frontTex, this.ctx.rng.int(1, 0x7fffffff));
  }

  onQualityChange(level: QualityLevel): void {
    const size = TEX_SIZE[level];
    if (size === this.sim.size) return;
    this.gen++; // invalidate in-flight worker replies
    this.pendingShape = null;
    this.queued = null;
    this.morphing = false;
    this.morphT = 1;

    this.sim.setSize(size);
    this.targets.setSize(size);
    // Rebind the morph-target uniforms immediately: the velocity pass samples
    // uTargetA/uTargetB every frame, and until the async cook below finishes
    // they would point at the just-disposed slot textures — three would
    // resurrect the dead GL textures on next bind and leak them (+1 texture
    // per quality switch, caught by the leak test).
    this.sim.setTargets(this.targets.frontTex, this.targets.frontTex);

    const old = this.points.geometry;
    this.ctx.tracker.release(old);
    old.dispose();
    this.points.geometry = this.buildPointsGeometry(size);

    void this.rebuildShape();
  }

  private async rebuildShape(): Promise<void> {
    const gen = this.gen;
    const text = String(this.ctx.params['text'] ?? 'HELLO');
    const data = await this.targets.cook(this.currentShape, text, this.shapeSeed);
    if (this.ctx.signal.aborted || gen !== this.gen) return;
    if (data === null) return; // keep the blank targets; next request retries
    this.targets.loadSettled(data);
    this.sim.setTargets(this.targets.frontTex, this.targets.frontTex);
    this.sim.initParticles(this.targets.frontTex, this.ctx.rng.int(1, 0x7fffffff));
  }

  hudLines(): string[] {
    const count = this.sim.size * this.sim.size;
    let shapeLine = `shape ${this.currentShape}`;
    if (this.morphing) shapeLine += ` · morph ${(this.morphT * 100).toFixed(0)}%`;
    if (this.pendingShape !== null) shapeLine += ` → ${this.pendingShape}`;
    return [
      `${count.toLocaleString('en-US')} particles (${this.sim.size}² rgba32f)`,
      `sim passes ${this.sim.passesPerFrame}/frame · ${this.gpuMs !== null ? `gpu ${this.gpuMs.toFixed(2)} ms` : 'gpu n/a'}`,
      shapeLine,
    ];
  }

  dispose(): void {
    // tracker kills geometry/materials/render targets/textures; the worker
    // pool, GPU timer and pointer listeners hang off ctx.signal. Only local
    // morph state needs clearing.
    this.pointerNdc = null;
    this.queued = null;
    this.pendingShape = null;
  }
}

export const particlesDemo = new ParticlesDemo();
