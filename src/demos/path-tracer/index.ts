/**
 * Path Tracer — progressive, physically-based path tracing of a modified
 * Cornell box, computed entirely in one fragment shader (trace.frag.glsl).
 * Five box walls (red/green sides), a quad area light, and four analytic
 * objects: a Lambertian sphere, a rough GGX metal sphere, a smooth
 * dielectric glass sphere (IOR 1.5, Beer–Lambert) and a rotated box.
 * Accumulation runs in linear HDR on RGBA32F ping-pong targets and the
 * display quad passes it through untouched — the shell's post stack applies
 * bloom, ACES and the single sRGB output transform. Left-drag orbits, wheel
 * zooms (both restart convergence); clicking a point sets the thin-lens
 * focus distance from a CPU raycast against the same scene.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  MathUtils,
  Mesh,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { OrbitCamera } from '../../core/controls';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import displayFrag from './shaders/display.frag.glsl';
import { PathTracer } from './tracer';
import { raycastScene, sceneFromParams, type PathScene } from './scene';

const ACCENT = '#ffb86b';

/** internal render-resolution scale per level (path tracing is heavy) */
const RENDER_SCALE: Readonly<Record<QualityLevel, number>> = {
  low: 0.75,
  medium: 0.85,
  high: 1,
  ultra: 1,
};

export class PathTracerDemo implements Demo {
  readonly id = 'path-tracer';
  readonly title = 'Path Tracer';
  readonly blurb =
    'Progressive GPU path tracing — MIS next-event estimation, GGX metal, glass, thin-lens DOF.';
  readonly tags = ['path-tracing', 'monte-carlo', 'global-illumination'] as const;
  readonly requires = ['webgl2', 'float-render'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly renderScale = RENDER_SCALE;
  readonly help = {
    description:
      'A progressive Monte Carlo path tracer in a single fragment shader. Each frame adds ' +
      'jittered samples per pixel into an RGBA32F running mean (linear HDR; the post stack ' +
      'tonemaps once). Paths bounce through an analytic Cornell box: Lambertian walls and ' +
      'sphere (cosine-weighted sampling), a rough metal sphere (GGX VNDF importance sampling ' +
      'with Smith masking-shadowing and Schlick Fresnel), and a glass sphere (exact ' +
      'unpolarized Fresnel reflect/refract, Beer–Lambert absorption). Every diffuse/rough ' +
      'bounce also samples the ceiling area light (next-event estimation) and both strategies ' +
      'are combined with the MIS power heuristic (beta=2); Russian roulette ends long paths. ' +
      'A thin-lens camera (concentric disk aperture) provides depth of field — click anywhere ' +
      'to focus on that surface. RNG is a PCG integer hash seeded per pixel/sample; any ' +
      'camera move, edit or resize restarts accumulation.',
    source: 'src/demos/path-tracer/shaders/trace.frag.glsl',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'slider', key: 'lightIntensity', label: 'light intensity', min: 1, max: 60, step: 0.5, default: 6 },
      { kind: 'slider', key: 'lightSize', label: 'light size', min: 0.1, max: 0.9, step: 0.01, default: 0.45 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 3, step: 0.05, default: 1.2 },
      { kind: 'slider', key: 'aperture', label: 'aperture', min: 0, max: 0.08, step: 0.001, default: 0 },
      { kind: 'slider', key: 'focusDist', label: 'focus distance', min: 0.5, max: 6, step: 0.01, default: 2.6 },
      { kind: 'vec3', key: 'lamPos', label: 'lambert pos', default: [0.62, -0.71, -0.5], min: -1, max: 1, step: 0.01 },
      { kind: 'color', key: 'lamColor', label: 'lambert color', default: '#cfcbc4' },
      { kind: 'vec3', key: 'metPos', label: 'metal pos', default: [0.35, -0.74, 0.45], min: -1, max: 1, step: 0.01 },
      { kind: 'color', key: 'metColor', label: 'metal color', default: '#d9a05b' },
      { kind: 'slider', key: 'metalRough', label: 'metal roughness', min: 0.02, max: 1, step: 0.005, default: 0.12 },
      { kind: 'vec3', key: 'glaPos', label: 'glass pos', default: [-0.15, -0.71, 0.15], min: -1, max: 1, step: 0.01 },
      { kind: 'color', key: 'glaColor', label: 'glass tint', default: '#ffffff' },
      { kind: 'slider', key: 'glassDensity', label: 'glass density', min: 0, max: 4, step: 0.05, default: 0.8 },
      { kind: 'vec3', key: 'boxPos', label: 'box pos', default: [-0.55, -0.74, -0.45], min: -1, max: 1, step: 0.01 },
      { kind: 'slider', key: 'boxAngle', label: 'box angle', min: -60, max: 60, step: 1, default: 20, unit: '°' },
      { kind: 'color', key: 'boxColor', label: 'box color', default: '#c8bfae' },
      { kind: 'toggle', key: 'rngDebug', label: 'rng debug', default: false },
      { kind: 'button', key: 'restart', label: 'restart accumulation' },
    ],
    presets: [
      { name: 'default', values: {} },
      {
        name: 'gallery lighting',
        values: { lightIntensity: 9, lightSize: 0.6, exposure: 1.1 },
      },
      {
        name: 'moody spot',
        values: { lightIntensity: 4, lightSize: 0.22, exposure: 1.4 },
      },
      {
        name: 'shallow focus',
        values: { aperture: 0.05, focusDist: 2.4 },
      },
      {
        name: 'chrome & crystal',
        values: { metalRough: 0.03, glassDensity: 0.3, glaColor: '#eaf6ff' },
      },
    ],
  };

  private ctx!: DemoContext;
  private tracer!: PathTracer;
  private orbit!: OrbitCamera;
  private displayMat!: ShaderMaterial;
  private scene: PathScene = sceneFromParams({});
  private aspect = 1;

  private focusDist = 2.6;
  private readonly prevCamPos = new Vector3();
  private readonly prevCamFwd = new Vector3();
  private readonly tmpFwd = new Vector3();
  private readonly tmpRight = new Vector3();
  private readonly tmpUp = new Vector3();
  private sppPerSec = 0;
  private downX = 0;
  private downY = 0;

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    ctx.scene.background = new Color(0x000000);

    this.tracer = new PathTracer(
      ctx,
      Math.max(1, ctx.renderer.domElement.width),
      Math.max(1, ctx.renderer.domElement.height),
      ctx.quality,
    );
    this.aspect = this.tracer.width / this.tracer.height;

    this.orbit = new OrbitCamera(ctx.camera, ctx.renderer.domElement, {
      target: new Vector3(0, -0.05, 0),
      radius: 2.35,
      theta: 0,
      phi: 1.42,
      minRadius: 1.4,
      maxRadius: 9,
      signal: ctx.signal,
    });

    // display quad: a fullscreen triangle in the scene, linear HDR passthrough
    const geo = ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    this.displayMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: displayFrag,
        depthTest: false,
        depthWrite: false,
        uniforms: { uAccum: { value: null } },
      }),
    );
    const quad = new Mesh(geo, this.displayMat);
    quad.frustumCulled = false;
    ctx.scene.add(quad);

    // post: light bloom on the area light, restrained grain (Monte Carlo
    // already brings its own noise); ACES + sRGB stay with the shell
    ctx.post.settings.bloom.threshold = 1.0;
    ctx.post.settings.bloom.intensity = 0.5;
    ctx.post.settings.grain.intensity = 0.008;

    // click-to-focus (drag vs click decided by pointer travel)
    const dom = ctx.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown, { signal: ctx.signal });
    dom.addEventListener('pointerup', this.onPointerUp, { signal: ctx.signal });

    // scene uniforms from the current values (defaults or URL)
    this.scene = sceneFromParams(ctx.params);
    this.tracer.setScene(this.scene);
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /* -------------------------------- input -------------------------------- */

  private onPointerDown = (e: PointerEvent): void => {
    this.downX = e.clientX;
    this.downY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const moved = Math.abs(e.clientX - this.downX) + Math.abs(e.clientY - this.downY);
    if (moved > 6) return; // that was an orbit drag
    const dom = this.ctx.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    const cam = this.ctx.camera;
    cam.updateMatrixWorld();
    const origin = new Vector3().setFromMatrixPosition(cam.matrixWorld);
    const dir = new Vector3(nx, ny, 0.5).unproject(cam).sub(origin).normalize();
    const t = raycastScene(
      this.scene,
      [origin.x, origin.y, origin.z],
      [dir.x, dir.y, dir.z],
    );
    if (Number.isFinite(t)) {
      this.focusDist = MathUtils.clamp(t, 0.5, 6);
      this.tracer.invalidate();
    }
  };

  /* -------------------------------- frame -------------------------------- */

  update(dt: number, _elapsed: number, _frame: number): void {
    this.orbit.update(dt);
    const cam = this.ctx.camera;
    cam.updateMatrixWorld();
    const fwd = cam.getWorldDirection(this.tmpFwd);
    const right = this.tmpRight.crossVectors(fwd, cam.up).normalize();
    const up = this.tmpUp.crossVectors(right, fwd).normalize();

    // camera motion restarts accumulation
    if (
      cam.position.distanceToSquared(this.prevCamPos) > 1e-12 ||
      fwd.distanceToSquared(this.prevCamFwd) > 1e-12
    ) {
      this.tracer.invalidate();
      this.prevCamPos.copy(cam.position);
      this.prevCamFwd.copy(fwd);
    }

    const p = this.ctx.params;
    const debug = Boolean(p['rngDebug']);
    const before = this.tracer.accumulated;
    this.tracer.step({
      camPos: cam.position,
      camRight: right,
      camUp: up,
      camFwd: fwd,
      tanHalfFov: Math.tan((cam.fov * Math.PI) / 360),
      aspect: this.aspect,
      aperture: Number(p['aperture'] ?? 0),
      focusDist: this.focusDist,
      debugRng: debug,
    });
    if (!debug && dt > 0) {
      const added = this.tracer.accumulated - before;
      if (added > 0) {
        const rate = added / dt;
        this.sppPerSec += (rate - this.sppPerSec) * Math.min(1, dt * 2);
      }
    }
    this.displayMat.uniforms['uAccum']!.value = this.tracer.texture;
  }

  resize(w: number, h: number, _dpr: number): void {
    this.tracer.resize(w, h);
    this.aspect = this.tracer.width / this.tracer.height;
  }

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break; // display-side only: no invalidation
      case 'focusDist':
        this.focusDist = Number(value);
        this.tracer.invalidate();
        break;
      case 'rngDebug':
        // the debug view bypasses accumulation; going back restarts it
        this.tracer.invalidate();
        break;
      case 'restart':
        this.tracer.invalidate();
        break;
      default:
        // every scene/shape/material/light edit rebuilds + restarts
        this.scene = sceneFromParams(this.ctx.params);
        this.tracer.setScene(this.scene);
        this.tracer.invalidate();
        break;
    }
  }

  onQualityChange(level: QualityLevel): void {
    this.tracer.setQuality(level);
  }

  hudLines(): string[] {
    const acc = this.tracer.accumulated;
    const frames = Math.floor(acc / Math.max(1, this.tracer.sppPerFrame));
    const rate = this.sppPerSec;
    const eta =
      acc >= 1000
        ? 'converged'
        : rate > 0.5
          ? `~${Math.ceil((1000 - acc) / rate)}s to 1000 spp`
          : 'estimating…';
    return [
      `samples ${acc} spp (${frames} frames)`,
      `${rate.toFixed(0)} spp/s · ${eta}`,
      `${this.tracer.width}×${this.tracer.height} · ${this.tracer.maxBounces} bounces · ${this.tracer.sppPerFrame}/frame`,
    ];
  }

  dispose(): void {
    // tracker tears down targets/materials/geometry; orbit + pointer
    // listeners hang off ctx.signal. Only local estimates reset.
    this.sppPerSec = 0;
  }
}

export const pathTracerDemo = new PathTracerDemo();
