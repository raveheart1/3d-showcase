/**
 * DEMO 3 — Procedural Planet. A seeded Earth-like world with real atmospheric
 * scattering.
 *
 * Geometry: a six-face cube-sphere (tangent-adjusted mapping, N×N per face by
 * quality) generated in a worker pool — domain-warped FBM continents, ridged
 * multifractal mountains masked to land, a low-frequency ocean floor, and
 * normals recomputed analytically from ±ε tangent samples of the same
 * elevation field. Biomes are a smooth 2D lookup over (altitude, moisture)
 * with latitude temperature; polar caps are shader-side so axialTilt/season
 * stay live.
 *
 * Atmosphere: a back-face sphere at 1.025×R ray-marches single scattering
 * (16-48 view samples × 8-16 light samples by quality) with separate Rayleigh
 * and Mie densities, phase functions and scale heights — blue limb, red
 * terminator, forward glow when the sun is behind the planet. Ocean is a
 * separate sea-level sphere: fresnel sky reflection, tight GGX sun glint,
 * two scrolling normal-detail layers, depth ramp from the worker-baked
 * elevation map. Clouds live on a faster-rotating shell at 1.008×R with a
 * coverage threshold and cheap self-shadowing. Night side gets emissive city
 * lights (population field biased to coastlines) that bloom takes over. A
 * moon with its own orbit/phase and a magnitude-distributed starfield fill
 * the skybox. Same seed => byte-identical planet.
 */
import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DataUtils,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  Points,
  RedFormat,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { OrbitCamera } from '../../core/controls';
import { Rng } from '../../core/rng';
import { WorkerPool, defaultPoolSize } from '../../core/workers';
import type {
  ElevMapReply,
  FaceReply,
  LightsReply,
  PlanetReply,
} from './terrain.worker';
import terrainVert from './shaders/terrain.vert.glsl';
import terrainFrag from './shaders/terrain.frag.glsl';
import oceanVert from './shaders/ocean.vert.glsl';
import oceanFrag from './shaders/ocean.frag.glsl';
import atmoVert from './shaders/atmo.vert.glsl';
import atmoFrag from './shaders/atmo.frag.glsl';
import cloudsVert from './shaders/clouds.vert.glsl';
import cloudsFrag from './shaders/clouds.frag.glsl';
import starsVert from './shaders/stars.vert.glsl';
import starsFrag from './shaders/stars.frag.glsl';
import moonVert from './shaders/moon.vert.glsl';
import moonFrag from './shaders/moon.frag.glsl';
import lightsVert from './shaders/lights.vert.glsl';
import lightsFrag from './shaders/lights.frag.glsl';

const ACCENT = '#6fb7ff';

/* ------------------------------ quality tables --------------------------- */

const GRID_N: Readonly<Record<QualityLevel, number>> = {
  low: 96,
  medium: 160,
  high: 256,
  ultra: 384,
};
const ATMO_VIEW_STEPS: Readonly<Record<QualityLevel, number>> = {
  low: 16,
  medium: 24,
  high: 32,
  ultra: 48,
};
const ATMO_LIGHT_STEPS: Readonly<Record<QualityLevel, number>> = {
  low: 8,
  medium: 8,
  high: 12,
  ultra: 16,
};
const OCEAN_SEGS: Readonly<Record<QualityLevel, number>> = {
  low: 128,
  medium: 192,
  high: 256,
  ultra: 320,
};
const STAR_COUNT: Readonly<Record<QualityLevel, number>> = {
  low: 2600,
  medium: 4200,
  high: 6800,
  ultra: 9000,
};
const LIGHT_COUNT: Readonly<Record<QualityLevel, number>> = {
  low: 4200,
  medium: 6000,
  high: 8000,
  ultra: 10000,
};

/* -------------------------------- constants ------------------------------ */

/** world displacement per unit elevation (planet radius = 1) */
const HEIGHT_SCALE = 0.008;
const ATMO_RADIUS = 1.025; // geometry scale — params remap the km range onto it
const CLOUD_RADIUS = 1.008;
const MOON_RADIUS = 0.16;
const MOON_ORBIT = 3.4;
const STAR_RADIUS = 180;
const ELEVMAP_W = 512;
const ELEVMAP_H = 256;
const FOV_TAN = Math.tan((50 * Math.PI) / 180 / 2);
const DEG = Math.PI / 180;
const JOBS_PER_PLANET = 8; // 6 faces + city lights + elevation map

/** total completed generations across mounts — the e2e watches it bump */
let totalGenerations = 0;

interface SunUniforms {
  uSunDir: { value: Vector3 };
  uSunI: { value: number };
}

export class PlanetDemo implements Demo {
  readonly id = 'planet';
  readonly title = 'Procedural Planet';
  readonly blurb = 'A seeded Earth-like world with ray-marched atmospheric scattering.';
  readonly tags = ['planet', 'atmosphere', 'procedural', 'noise', 'worker'] as const;
  readonly requires = ['webgl2'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'A six-face cube-sphere (tangent-adjusted mapping, not raw normalization) is displaced ' +
      'in a worker pool by 3D simplex fields sampled on the unit sphere: domain-warped FBM ' +
      'continents (6 octaves), ridged-multifractal mountains masked to land (8 octaves), and a ' +
      'low-frequency ocean floor. Normals are analytic — the elevation field is re-evaluated ' +
      'at ±ε along two tangent vectors and the displaced offsets are crossed. The atmosphere ' +
      'is a back-face sphere at 1.025×R that ray-marches single scattering: each view sample ' +
      'marches toward the sun for optical depth, with Rayleigh (β 5.8/13.5/33.1e-6 m⁻¹, ' +
      'H=8 km) and Mie (β 21e-6 m⁻¹, H=1.2 km, g=0.758) treated separately, giving the blue ' +
      'limb, the red terminator and the forward-scattered glow. The ocean is a sea-level ' +
      'sphere with fresnel sky reflection, a tight GGX glint and a depth ramp from the ' +
      'terrain elevation; clouds are a faster-rotating FBM shell with coverage threshold and ' +
      'a directional-offset shadow sample; night-side city lights are a population field ' +
      'biased toward coastlines by the elevation gradient, faded in past the terminator.',
    source: 'src/demos/planet/gen.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'slider', key: 'sunAzimuth', label: 'sun azimuth', min: 0, max: 360, step: 1, default: 35, unit: '°' },
      { kind: 'slider', key: 'sunElevation', label: 'sun elevation', min: -25, max: 70, step: 1, default: 20, unit: '°' },
      { kind: 'slider', key: 'sunIntensity', label: 'sun intensity', min: 0, max: 40, step: 0.5, default: 15 },
      { kind: 'slider', key: 'planetRadius', label: 'planet radius', min: 2000, max: 12000, step: 10, default: 6371, unit: 'km' },
      { kind: 'slider', key: 'atmoHeight', label: 'atmosphere height', min: 10, max: 200, step: 1, default: 90, unit: 'km' },
      { kind: 'vec3', key: 'rayleigh', label: 'rayleigh β·1e-6', default: [5.8, 13.5, 33.1], min: 0, max: 60, step: 0.1 },
      { kind: 'slider', key: 'mieBeta', label: 'mie β·1e-6', min: 0, max: 80, step: 0.5, default: 21 },
      { kind: 'slider', key: 'mieG', label: 'mie g', min: 0, max: 0.95, step: 0.005, default: 0.758 },
      { kind: 'slider', key: 'axialTilt', label: 'axial tilt', min: 0, max: 45, step: 0.1, default: 23.4, unit: '°' },
      { kind: 'slider', key: 'season', label: 'season', min: -1, max: 1, step: 0.01, default: 0.15 },
      { kind: 'slider', key: 'cloudCoverage', label: 'cloud coverage', min: 0, max: 1, step: 0.01, default: 0.42 },
      { kind: 'toggle', key: 'clouds', label: 'clouds', default: true },
      { kind: 'toggle', key: 'cityLights', label: 'city lights', default: true },
      { kind: 'slider', key: 'lightsIntensity', label: 'lights intensity', min: 0, max: 3, step: 0.05, default: 1.6 },
      { kind: 'toggle', key: 'ocean', label: 'ocean', default: true },
      { kind: 'toggle', key: 'atmosphere', label: 'atmosphere', default: true },
      { kind: 'toggle', key: 'moon', label: 'moon', default: true },
      { kind: 'toggle', key: 'stars', label: 'stars', default: true },
      { kind: 'slider', key: 'rotationSpeed', label: 'rotation speed', min: 0, max: 0.2, step: 0.002, default: 0.02, unit: 'rad/s' },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2.5, step: 0.05, default: 1 },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.85 },
    ],
    presets: [
      { name: 'earth-like', values: {} },
      {
        name: 'alien sky',
        values: { rayleigh: [28, 8, 4], mieBeta: 42, atmoHeight: 95, sunIntensity: 16 },
      },
      {
        name: 'hazy titan',
        values: { rayleigh: [3, 6, 10], mieBeta: 65, mieG: 0.6, atmoHeight: 170, sunIntensity: 9 },
      },
      {
        name: 'airless',
        values: { rayleigh: [0, 0, 0], mieBeta: 0, cloudCoverage: 0, clouds: false },
      },
    ],
  };

  private ctx!: DemoContext;
  private pool!: WorkerPool;
  private controls!: OrbitCamera;
  private worldSeed = 1;
  private pixelScale = 600;

  private planetGroup!: Group;
  private terrainMesh!: Mesh;
  private terrainMat!: ShaderMaterial;
  private oceanMesh!: Mesh;
  private oceanMat!: ShaderMaterial;
  private atmoMesh!: Mesh;
  private atmoMat!: ShaderMaterial;
  private cloudMesh!: Mesh;
  private cloudMat!: ShaderMaterial;
  private moonMesh!: Mesh;
  private moonMat!: ShaderMaterial;
  private starPoints!: Points;
  private starMat!: ShaderMaterial;
  private lightPoints: Points | null = null;
  private lightMat!: ShaderMaterial;
  private elevTex!: DataTexture;

  private sunDir = new Vector3(1, 0, 0);
  private gen = 0;
  private genMs = 0;
  private generating = false;
  private genJobsDone = 0;
  private vertCount = 0;
  private lightCount = 0;
  private rotY = 0;

  private progressEl: HTMLElement | null = null;
  private progressFill: HTMLElement | null = null;
  private progressLabel: HTMLElement | null = null;

  /* --------------------------------- init -------------------------------- */

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    ctx.scene.background = new Color(0x010104);
    this.worldSeed = ctx.rng.int(1, 0x7fffffff);

    this.pool = new WorkerPool(
      () => new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' }),
      Math.min(6, defaultPoolSize()),
    );
    ctx.signal.addEventListener('abort', () => this.pool.terminate(), { once: true });

    // --- static scene content (stars, moon) — deterministic from worldSeed
    this.starMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: starsVert,
        fragmentShader: starsFrag,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        vertexColors: true,
        uniforms: {
          uPixelScale: { value: this.pixelScale },
          uTime: { value: 0 },
        },
      }),
    );
    this.starPoints = new Points(this.buildStarGeometry(STAR_COUNT[ctx.quality]), this.starMat);
    this.starPoints.frustumCulled = false;
    this.starPoints.renderOrder = -10;
    ctx.scene.add(this.starPoints);

    this.moonMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: moonVert,
        fragmentShader: moonFrag,
        uniforms: {
          uSunDir: { value: this.sunDir },
          uSunI: { value: 14 },
          uSeed: { value: new Rng((this.worldSeed ^ 0x77aa55e1) >>> 0).next() * 10 },
        },
      }),
    );
    this.moonMesh = new Mesh(
      ctx.tracker.geometry(new SphereGeometry(MOON_RADIUS, 48, 32)),
      this.moonMat,
    );
    ctx.scene.add(this.moonMesh);

    // --- terrain + city lights rotate together (planet-fixed frames)
    this.planetGroup = new Group();
    ctx.scene.add(this.planetGroup);

    this.terrainMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: terrainVert,
        fragmentShader: terrainFrag,
        vertexColors: true,
        uniforms: {
          uSunDir: { value: this.sunDir },
          uSunI: { value: 14 },
          uTiltSin: { value: 0.4 },
          uSeason: { value: 0.15 },
          uIceColor: { value: new Color(0.62, 0.68, 0.75) },
          uBetaR: { value: new Vector3(5.8e-3, 13.5e-3, 33.1e-3) },
          uBetaM: { value: 21e-3 },
        },
      }),
    );
    this.terrainMesh = new Mesh(ctx.tracker.geometry(new BufferGeometry()), this.terrainMat);
    this.planetGroup.add(this.terrainMesh);

    this.lightMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: lightsVert,
        fragmentShader: lightsFrag,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        vertexColors: true,
        uniforms: {
          uSunDir: { value: this.sunDir },
          uPixelScale: { value: this.pixelScale },
          uSize: { value: 0.012 }, // world-space; ~1.5 px from a 3.1-radius orbit
          uIntensity: { value: 1.2 },
        },
      }),
    );

    // --- ocean at sea level, with the worker-baked elevation map for depth
    const elevHalf = new Uint16Array(ELEVMAP_W * ELEVMAP_H); // zero-filled until gen lands
    this.elevTex = ctx.tracker.texture(
      new DataTexture(elevHalf, ELEVMAP_W, ELEVMAP_H, RedFormat, HalfFloatType),
    );
    this.elevTex.minFilter = LinearFilter;
    this.elevTex.magFilter = LinearFilter;
    this.elevTex.needsUpdate = true;

    this.oceanMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: oceanVert,
        fragmentShader: oceanFrag,
        uniforms: {
          uElevMap: { value: this.elevTex },
          uSunDir: { value: this.sunDir },
          uSunI: { value: 14 },
          uCamPos: { value: new Vector3() },
          uTime: { value: 0 },
          uTiltSin: { value: 0.4 },
          uSeason: { value: 0.15 },
          uShallow: { value: new Color(0.045, 0.24, 0.32) },
          uDeep: { value: new Color(0.004, 0.028, 0.07) },
          uIceColor: { value: new Color(0.62, 0.68, 0.75) },
          uBetaR: { value: new Vector3(5.8e-3, 13.5e-3, 33.1e-3) },
          uBetaM: { value: 21e-3 },
        },
      }),
    );
    this.oceanMesh = new Mesh(this.buildOceanGeometry(OCEAN_SEGS[ctx.quality]), this.oceanMat);
    ctx.scene.add(this.oceanMesh);

    // --- clouds
    this.cloudMat = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: cloudsVert,
        fragmentShader: cloudsFrag,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uCoverage: { value: 0.42 },
          uSunLocal: { value: new Vector3(1, 0, 0) },
          uSunDir: { value: this.sunDir },
          uSunI: { value: 14 },
          uBetaR: { value: new Vector3(5.8e-3, 13.5e-3, 33.1e-3) },
          uBetaM: { value: 21e-3 },
        },
      }),
    );
    this.cloudMesh = new Mesh(
      ctx.tracker.geometry(new SphereGeometry(CLOUD_RADIUS, 96, 64)),
      this.cloudMat,
    );
    this.cloudMesh.renderOrder = 3;
    ctx.scene.add(this.cloudMesh);

    // --- atmosphere (material rebuilt per quality: sample counts are defines)
    this.atmoMat = this.buildAtmoMaterial(ctx.quality);
    this.atmoMesh = new Mesh(
      ctx.tracker.geometry(new SphereGeometry(ATMO_RADIUS, 128, 96)),
      this.atmoMat,
    );
    this.atmoMesh.renderOrder = 4;
    ctx.scene.add(this.atmoMesh);

    // --- camera
    this.controls = new OrbitCamera(ctx.camera, ctx.renderer.domElement, {
      signal: ctx.signal,
      radius: 3.1,
      theta: 0.8,
      phi: 1.25,
      minRadius: 1.1,
      maxRadius: 30,
    });
    this.controls.update(0);

    // --- post tuning for city lights + the sun glint
    ctx.post.settings.bloom.threshold = 0.45;
    ctx.post.settings.bloom.knee = 0.5;

    // --- first generation (worker pool; progress bar over #app)
    await this.regenerate();
    if (ctx.signal.aborted) return;

    // apply all current param values (defaults or from URL)
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /* ------------------------------ generation ----------------------------- */

  private buildAtmoMaterial(level: QualityLevel): ShaderMaterial {
    return this.ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: atmoVert,
        fragmentShader: atmoFrag,
        side: BackSide,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        defines: {
          VIEW_STEPS: ATMO_VIEW_STEPS[level],
          LIGHT_STEPS: ATMO_LIGHT_STEPS[level],
        },
        uniforms: {
          uCamPos: { value: new Vector3() },
          uSunDir: { value: this.sunDir },
          uSunI: { value: 14 },
          uRp: { value: 6371 },
          uRa: { value: 6461 },
          uWorldScale: { value: 6461 / ATMO_RADIUS },
          uBetaR: { value: new Vector3(5.8e-3, 13.5e-3, 33.1e-3) },
          uBetaM: { value: 21e-3 },
          uMieG: { value: 0.758 },
        },
      }),
    );
  }

  private buildOceanGeometry(segs: number): BufferGeometry {
    return this.ctx.tracker.geometry(new SphereGeometry(1, segs, Math.max(32, Math.round((segs * 2) / 3))));
  }

  private buildStarGeometry(count: number): BufferGeometry {
    const rng = new Rng((this.worldSeed ^ 0x5f3a9c21) >>> 0);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const z = rng.signed();
      const a = rng.next() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - z * z));
      const o = i * 3;
      positions[o] = s * Math.cos(a) * STAR_RADIUS;
      positions[o + 1] = z * STAR_RADIUS;
      positions[o + 2] = s * Math.sin(a) * STAR_RADIUS;
      // plausible magnitude distribution: many dim, few bright
      const bright = Math.pow(rng.next(), 2.6);
      const lum = 0.22 + 0.68 * bright;
      // temperature tint: hot blue-white through white to cool orange
      const t = rng.next();
      const warm = Math.pow(rng.next(), 1.6);
      colors[o] = lum * (0.75 + 0.25 * (1 - t) * warm + 0.25 * t);
      colors[o + 1] = lum * (0.78 + 0.22 * (1 - warm * 0.5));
      colors[o + 2] = lum * (0.75 + 0.25 * (1 - t) + 0.25 * t * (1 - warm));
      sizes[i] = 0.22 + bright * 1.1;
      phases[i] = rng.next() * Math.PI * 2;
    }
    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new BufferAttribute(phases, 1));
    return geo;
  }

  private showProgress(): void {
    const app = this.ctx.renderer.domElement.parentElement;
    if (!app || this.progressEl !== null) return;
    const el = document.createElement('div');
    el.className = 'planet-progress chrome';
    el.style.cssText =
      'position:absolute;left:50%;bottom:44px;transform:translateX(-50%);width:264px;' +
      'padding:10px 12px;background:rgba(14,14,18,0.72);border:1px solid rgba(255,255,255,0.09);' +
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);z-index:20;' +
      'font-size:11px;color:#7a7a82;letter-spacing:0.06em;';
    const label = document.createElement('div');
    label.textContent = `generating planet… 0/${JOBS_PER_PLANET}`;
    label.style.cssText = 'margin-bottom:8px;';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:2px;background:rgba(255,255,255,0.14);';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:0%;background:var(--accent);transition:width 120ms linear;';
    bar.append(fill);
    el.append(label, bar);
    app.append(el);
    this.progressEl = el;
    this.progressFill = fill;
    this.progressLabel = label;
  }

  private tickProgress(): void {
    this.genJobsDone++;
    if (this.progressLabel !== null) {
      this.progressLabel.textContent = `generating planet… ${this.genJobsDone}/${JOBS_PER_PLANET}`;
    }
    if (this.progressFill !== null) {
      this.progressFill.style.width = `${(this.genJobsDone / JOBS_PER_PLANET) * 100}%`;
    }
  }

  private hideProgress(): void {
    this.progressEl?.remove();
    this.progressEl = null;
    this.progressFill = null;
    this.progressLabel = null;
  }

  /**
   * Six face jobs + city lights + elevation map through the pool. Stale
   * completions (quality change / dispose mid-flight) are dropped via `gen`.
   */
  private async regenerate(): Promise<void> {
    const gen = ++this.gen;
    const n = GRID_N[this.ctx.quality];
    const seed = this.worldSeed;
    this.generating = true;
    this.genJobsDone = 0;
    this.showProgress();
    const t0 = performance.now();

    const faces: (FaceReply | null)[] = [null, null, null, null, null, null];
    // object properties — TS doesn't narrow closure-assigned locals to never
    const result: { lights: LightsReply | null; elevmap: ElevMapReply | null } = {
      lights: null,
      elevmap: null,
    };

    const guard = <T>(p: Promise<PlanetReply>): Promise<T | null> =>
      p.catch((err: unknown) => {
        if (!this.ctx.signal.aborted) console.warn('[planet] worker job failed', err);
        return null;
      }) as Promise<T | null>;

    const jobs: Promise<void>[] = [];
    for (let f = 0; f < 6; f++) {
      jobs.push(
        guard<FaceReply>(
          this.pool.exec<PlanetReply>({ kind: 'face', face: f, n, seed, eps: 1.2 / n, heightScale: HEIGHT_SCALE }),
        ).then((r) => {
          if (r?.ok) faces[f] = r;
          this.tickProgress();
        }),
      );
    }
    jobs.push(
      guard<LightsReply>(
        this.pool.exec<PlanetReply>({ kind: 'lights', seed, count: LIGHT_COUNT[this.ctx.quality], heightScale: HEIGHT_SCALE }),
      ).then((r) => {
        if (r?.ok) result.lights = r;
        this.tickProgress();
      }),
    );
    jobs.push(
      guard<ElevMapReply>(
        this.pool.exec<PlanetReply>({ kind: 'elevmap', seed, width: ELEVMAP_W, height: ELEVMAP_H }),
      ).then((r) => {
        if (r?.ok) result.elevmap = r;
        this.tickProgress();
      }),
    );

    await Promise.all(jobs);
    if (this.ctx.signal.aborted || gen !== this.gen) return;

    this.generating = false;
    this.genMs = performance.now() - t0;
    this.hideProgress();
    totalGenerations++;

    if (faces.some((f) => f === null)) {
      console.warn('[planet] generation incomplete — keeping previous terrain');
      return;
    }

    // --- merge the six faces into one indexed geometry
    const vpf = n * n;
    const positions = new Float32Array(6 * vpf * 3);
    const normals = new Float32Array(6 * vpf * 3);
    const colors = new Float32Array(6 * vpf * 3);
    const biome = new Float32Array(6 * vpf * 3);
    for (let f = 0; f < 6; f++) {
      const r = faces[f] as FaceReply;
      positions.set(r.positions, f * vpf * 3);
      normals.set(r.normals, f * vpf * 3);
      colors.set(r.colors, f * vpf * 3);
      biome.set(r.biome, f * vpf * 3);
    }
    const cells = n - 1;
    const index = new Uint32Array(6 * cells * cells * 6);
    let o = 0;
    for (let f = 0; f < 6; f++) {
      const base = f * vpf;
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
          const a = base + j * n + i;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          index[o++] = a;
          index[o++] = b;
          index[o++] = d;
          index[o++] = a;
          index[o++] = d;
          index[o++] = c;
        }
      }
    }
    const geo = this.ctx.tracker.geometry(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('normal', new BufferAttribute(normals, 3));
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    geo.setAttribute('biome', new BufferAttribute(biome, 3));
    geo.setIndex(new BufferAttribute(index, 1));

    const oldGeo = this.terrainMesh.geometry;
    this.ctx.tracker.release(oldGeo);
    oldGeo.dispose();
    this.terrainMesh.geometry = geo;
    this.vertCount = 6 * vpf;

    // --- city lights
    const lights = result.lights;
    if (lights !== null) {
      const lgeo = this.ctx.tracker.geometry(new BufferGeometry());
      lgeo.setAttribute('position', new BufferAttribute(lights.positions, 3));
      lgeo.setAttribute('color', new BufferAttribute(lights.colors, 3));
      if (this.lightPoints === null) {
        this.lightPoints = new Points(lgeo, this.lightMat);
        this.lightPoints.frustumCulled = false;
        this.lightPoints.renderOrder = 2;
        this.planetGroup.add(this.lightPoints);
      } else {
        const old = this.lightPoints.geometry;
        this.ctx.tracker.release(old);
        old.dispose();
        this.lightPoints.geometry = lgeo;
      }
      this.lightCount = lights.count;
    }

    // --- elevation map for the ocean's depth ramp
    const elevmap = result.elevmap;
    if (elevmap !== null) {
      const img = this.elevTex.image as { data: Uint16Array; width: number; height: number };
      for (let i = 0; i < elevmap.data.length; i++) {
        img.data[i] = DataUtils.toHalfFloat(elevmap.data[i] as number);
      }
      this.elevTex.needsUpdate = true;
    }
  }

  /* --------------------------------- frame ------------------------------- */

  update(dt: number, elapsed: number, _frame: number): void {
    const p = this.ctx.params;
    this.controls.update(dt);

    // planet spins; the cloud shell runs slightly faster
    this.rotY += dt * Number(p['rotationSpeed'] ?? 0.02);
    this.planetGroup.rotation.y = this.rotY;
    const cloudRot = this.rotY * 1.32 + elapsed * 0.004;
    this.cloudMesh.rotation.y = cloudRot;
    // sun direction in cloud-local space for the self-shadow sample
    const c = Math.cos(cloudRot);
    const s = Math.sin(cloudRot);
    (this.cloudMat.uniforms['uSunLocal']!.value as Vector3).set(
      this.sunDir.x * c - this.sunDir.z * s,
      this.sunDir.y,
      this.sunDir.x * s + this.sunDir.z * c,
    );

    // moon: own slow orbit, inclined; phase falls out of the sun direction
    const ma = elapsed * 0.05 + 2.1;
    this.moonMesh.position.set(
      Math.cos(ma) * MOON_ORBIT,
      Math.sin(ma) * 0.14 * MOON_ORBIT,
      Math.sin(ma) * MOON_ORBIT,
    );

    this.starMat.uniforms['uTime']!.value = elapsed;
    this.oceanMat.uniforms['uTime']!.value = elapsed;
    (this.oceanMat.uniforms['uCamPos']!.value as Vector3).copy(this.ctx.camera.position);
    (this.atmoMat.uniforms['uCamPos']!.value as Vector3).copy(this.ctx.camera.position);
  }

  resize(_w: number, h: number, _dpr: number): void {
    this.pixelScale = h / (2 * FOV_TAN);
    this.starMat.uniforms['uPixelScale']!.value = this.pixelScale;
    this.lightMat.uniforms['uPixelScale']!.value = this.pixelScale;
  }

  /* -------------------------------- params ------------------------------- */

  onParamChange(key: string, value: unknown): void {
    const sunU: SunUniforms[] = [
      this.terrainMat.uniforms as unknown as SunUniforms,
      this.oceanMat.uniforms as unknown as SunUniforms,
      this.atmoMat.uniforms as unknown as SunUniforms,
      this.cloudMat.uniforms as unknown as SunUniforms,
      this.moonMat.uniforms as unknown as SunUniforms,
    ];
    switch (key) {
      case 'sunAzimuth':
      case 'sunElevation': {
        const az = Number(this.ctx.params['sunAzimuth'] ?? 35) * DEG;
        const el = Number(this.ctx.params['sunElevation'] ?? 20) * DEG;
        this.sunDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
        break;
      }
      case 'sunIntensity':
        for (const u of sunU) u.uSunI.value = Number(value);
        break;
      case 'planetRadius':
      case 'atmoHeight': {
        const rp = Number(this.ctx.params['planetRadius'] ?? 6371);
        const ra = rp + Number(this.ctx.params['atmoHeight'] ?? 90);
        this.atmoMat.uniforms['uRp']!.value = rp;
        this.atmoMat.uniforms['uRa']!.value = ra;
        this.atmoMat.uniforms['uWorldScale']!.value = ra / ATMO_RADIUS;
        break;
      }
      case 'rayleigh': {
        const v = (Array.isArray(value) ? value : [5.8, 13.5, 33.1]) as number[];
        const km = new Vector3((v[0] ?? 5.8) * 1e-3, (v[1] ?? 13.5) * 1e-3, (v[2] ?? 33.1) * 1e-3);
        (this.atmoMat.uniforms['uBetaR']!.value as Vector3).copy(km);
        (this.terrainMat.uniforms['uBetaR']!.value as Vector3).copy(km);
        (this.oceanMat.uniforms['uBetaR']!.value as Vector3).copy(km);
        (this.cloudMat.uniforms['uBetaR']!.value as Vector3).copy(km);
        break;
      }
      case 'mieBeta': {
        const km = Number(value) * 1e-3;
        this.atmoMat.uniforms['uBetaM']!.value = km;
        this.terrainMat.uniforms['uBetaM']!.value = km;
        this.oceanMat.uniforms['uBetaM']!.value = km;
        this.cloudMat.uniforms['uBetaM']!.value = km;
        break;
      }
      case 'mieG':
        this.atmoMat.uniforms['uMieG']!.value = Number(value);
        break;
      case 'axialTilt':
      case 'season': {
        const tiltSin = Math.sin(Number(this.ctx.params['axialTilt'] ?? 23.4) * DEG);
        const season = Number(this.ctx.params['season'] ?? 0.15);
        this.terrainMat.uniforms['uTiltSin']!.value = tiltSin;
        this.terrainMat.uniforms['uSeason']!.value = season;
        this.oceanMat.uniforms['uTiltSin']!.value = tiltSin;
        this.oceanMat.uniforms['uSeason']!.value = season;
        break;
      }
      case 'cloudCoverage':
        this.cloudMat.uniforms['uCoverage']!.value = Number(value);
        break;
      case 'clouds':
        this.cloudMesh.visible = Boolean(value);
        break;
      case 'cityLights':
        if (this.lightPoints !== null) this.lightPoints.visible = Boolean(value);
        break;
      case 'lightsIntensity':
        this.lightMat.uniforms['uIntensity']!.value = Number(value);
        break;
      case 'ocean':
        this.oceanMesh.visible = Boolean(value);
        break;
      case 'atmosphere':
        this.atmoMesh.visible = Boolean(value);
        break;
      case 'moon':
        this.moonMesh.visible = Boolean(value);
        break;
      case 'stars':
        this.starPoints.visible = Boolean(value);
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      default:
        break; // rotationSpeed read live in update()
    }
  }

  onQualityChange(level: QualityLevel): void {
    // atmosphere sample counts are compile-time defines — rebuild the material
    const old = this.atmoMat;
    const uniforms = old.uniforms;
    this.ctx.tracker.release(old);
    this.atmoMat = this.buildAtmoMaterial(level);
    // carry the live param state into the new material
    this.atmoMat.uniforms['uSunI']!.value = uniforms['uSunI']!.value;
    this.atmoMat.uniforms['uRp']!.value = uniforms['uRp']!.value;
    this.atmoMat.uniforms['uRa']!.value = uniforms['uRa']!.value;
    this.atmoMat.uniforms['uWorldScale']!.value = uniforms['uWorldScale']!.value;
    (this.atmoMat.uniforms['uBetaR']!.value as Vector3).copy(
      uniforms['uBetaR']!.value as Vector3,
    );
    this.atmoMat.uniforms['uBetaM']!.value = uniforms['uBetaM']!.value;
    this.atmoMat.uniforms['uMieG']!.value = uniforms['uMieG']!.value;
    this.atmoMesh.material = this.atmoMat;
    old.dispose();

    // ocean + starfield resolution follow the level
    const oldOcean = this.oceanMesh.geometry;
    this.ctx.tracker.release(oldOcean);
    oldOcean.dispose();
    this.oceanMesh.geometry = this.buildOceanGeometry(OCEAN_SEGS[level]);

    const oldStars = this.starPoints.geometry;
    this.ctx.tracker.release(oldStars);
    oldStars.dispose();
    this.starPoints.geometry = this.buildStarGeometry(STAR_COUNT[level]);

    // terrain + lights regenerate in the pool (progress bar shows again)
    void this.regenerate();
  }

  hudLines(): string[] {
    const altKm = Math.max(0, (this.controls.radius - 1)) * Number(this.ctx.params['planetRadius'] ?? 6371);
    const genLine = this.generating
      ? `generating ${this.genJobsDone}/${JOBS_PER_PLANET}… · seed ${this.ctx.rng.seed}`
      : `gen ${totalGenerations} · ${this.genMs.toFixed(0)} ms · seed ${this.ctx.rng.seed}`;
    return [
      genLine,
      `${this.vertCount.toLocaleString('en-US')} terrain verts (${GRID_N[this.ctx.quality]}² × 6) · ${this.lightCount.toLocaleString('en-US')} lights`,
      `alt ${altKm.toLocaleString('en-US', { maximumFractionDigits: 0 })} km`,
    ];
  }

  dispose(): void {
    this.hideProgress();
    this.lightPoints = null;
    // everything else dies with the tracker / ctx.signal (worker pool included)
  }
}

export const planetDemo = new PlanetDemo();
