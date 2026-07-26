/**
 * DEMO 10 — Night City. A procedural rain-slicked city at night; the
 * bloom-and-reflection showcase.
 *
 * World gen (layout.ts, pure + seeded): BSP of a 1.6 km square into blocks
 * and lots, road widths by hierarchy, power-law tower heights, a connected
 * road graph (centerlines split at every crossing) that drives both the
 * traffic sim and the street-level camera spline.
 *
 * Rendering: instanced building boxes with a canvas-painted window atlas in
 * the EMISSIVE channel (bloom turns the lit windows into the whole look);
 * wet asphalt sampling a planar reflection rendered each frame with a
 * mirrored camera + oblique near-clip plane at y=0; velocity-stretched
 * light-trail traffic; 20k stateless GPU rain streaks + ripple decals;
 * analytic height fog; quarter-res screen-space light shafts gathered from
 * an emissive-mask occlusion pass; a quality-gated bokeh DoF; a low-altitude
 * lens-droplet overlay. Everything HDR in the shell's linear working space.
 */
import { Color, Group } from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { Rng, randomSeed } from '../../core/rng';
import { ResourceTracker } from '../../core/tracker';
import { createSharedUniforms, DofPass, LightShafts, Sky, type SharedUniforms } from './atmosphere';
import { createWindowAtlas, createPuddleMap } from './atlas';
import { CityBuildings } from './buildings';
import { CityRig, type CityCameraMode } from './cameras';
import { generateCity, type CityLayout } from './layout';
import { StreetLamps } from './lamps';
import { Droplets, Rain, Ripples } from './rain';
import { createStreetUniforms, PlanarReflection, Streets, type StreetUniforms } from './streets';
import { Traffic } from './traffic';
import type { Object3D, Texture } from 'three';

const ACCENT = '#7fd8ff';
const WIN_INTENSITY = 2.6;
const MAX_CARS = 700;

/* ------------------------------ quality ladder --------------------------- */

interface CityQuality {
  /** reflection RT resolution scale (of canvas px) */
  reflScale: number;
  rain: number;
  ripples: number;
  cars: number;
  shaftTaps: number;
  /** bokeh DoF pass available (low = off, medium+ = on) */
  dof: boolean;
}

const CITY_QUALITY: Readonly<Record<QualityLevel, CityQuality>> = {
  low: { reflScale: 0.25, rain: 5000, ripples: 256, cars: 260, shaftTaps: 12, dof: false },
  medium: { reflScale: 0.5, rain: 9000, ripples: 512, cars: 340, shaftTaps: 20, dof: true },
  high: { reflScale: 0.5, rain: 14000, ripples: 768, cars: 500, shaftTaps: 28, dof: true },
  ultra: { reflScale: 0.5, rain: 20000, ripples: 1024, cars: MAX_CARS, shaftTaps: 36, dof: true },
};

/* -------------------------------- debug hook ----------------------------- */

export interface CityDebugState {
  seed: number;
  buildings: number;
  instances: number;
  cars: number;
  car0: [number, number, number];
  rainDrops: number;
  ripples: number;
  reflW: number;
  reflH: number;
  reflOn: boolean;
  camera: string;
  splineT: number;
  focus: number;
  dof: boolean;
  shaftTaps: number;
}

export interface CityDebug {
  state(): CityDebugState;
  setT(t: number): void;
  setPose(x: number, y: number, z: number, yaw: number, pitch: number): void;
  /** a guaranteed on-road camera pose: longest corridor, 3 m up, looking
   *  along the centerline — for the reflections close-up screenshot */
  roadCam(): [number, number, number, number, number];
  setMode(mode: string): void;
  regen(): void;
}

declare global {
  interface Window {
    __city?: CityDebug;
  }
}

/* --------------------------------- demo ---------------------------------- */

export class CityDemo implements Demo {
  readonly id = 'city';
  readonly title = 'Night City';
  readonly blurb = 'A procedural rain-slicked city at night — planar reflections, light trails, and bloom.';
  readonly tags = ['city', 'night', 'rain', 'reflections', 'procedural', 'bloom'] as const;
  readonly requires = ['webgl2', 'float-render'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'The city is a seeded binary-space partition: every split reserves a road corridor ' +
      '(arterial/street/alley by depth), leaf blocks are sliced into lots, and lot heights ' +
      'follow a power law with a downtown falloff so a few towers dominate. Buildings render ' +
      'as four InstancedMeshes (by roof style) whose emissive channel is a canvas-painted ' +
      'window atlas with per-instance UV offsets. The wet roads sample a planar reflection ' +
      'rendered each frame with a mirrored camera and an oblique near-clip plane, distorted ' +
      'by a scrolling puddle map and mixed by Fresnel. Traffic is a deterministic sim on the ' +
      'intersection-split road graph, drawn as velocity-stretched light trails; rain is 20k ' +
      'stateless instanced streaks in a camera-following wrap volume. Light shafts gather ' +
      'radially from a quarter-res emissive-mask occlusion pass, and a bokeh DoF (medium+) ' +
      'is driven by the spline focus target.',
    source: 'src/demos/city/layout.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'button', key: 'regen', label: 'new city (reseed)' },
      { kind: 'slider', key: 'traffic', label: 'traffic density', min: 0, max: 1.5, step: 0.05, default: 0.8 },
      { kind: 'slider', key: 'rain', label: 'rain intensity', min: 0, max: 1, step: 0.05, default: 0.75 },
      { kind: 'slider', key: 'wetness', label: 'wetness', min: 0, max: 1, step: 0.05, default: 0.9 },
      { kind: 'toggle', key: 'reflections', label: 'reflections', default: true },
      {
        kind: 'select', key: 'cameraMode', label: 'camera',
        options: [
          { value: 'dolly', label: 'dolly (spline)' },
          { value: 'free', label: 'free-fly' },
        ],
        default: 'dolly',
      },
      { kind: 'slider', key: 'flySpeed', label: 'fly speed', min: 2, max: 80, step: 1, default: 18, unit: 'm/s' },
      { kind: 'toggle', key: 'dof', label: 'depth of field', default: true },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.65 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.3, max: 2.5, step: 0.05, default: 1.4 },
    ],
    presets: [
      {
        name: 'downpour',
        values: { rain: 1, wetness: 1, traffic: 0.55, bloom: 1.05, exposure: 1.05 },
      },
      {
        name: 'light drizzle',
        values: { rain: 0.35, wetness: 0.75, traffic: 0.8, bloom: 0.9, exposure: 1.15 },
      },
      {
        name: 'after the rain',
        values: { rain: 0, wetness: 1, traffic: 1, bloom: 0.8, exposure: 1.2 },
      },
    ],
  };

  private ctx!: DemoContext;

  // permanent systems (ctx.tracker)
  private shared!: SharedUniforms;
  private streetU!: StreetUniforms;
  private refl!: PlanarReflection;
  private sky!: Sky;
  private shafts!: LightShafts;
  private dof!: DofPass;
  private rain!: Rain;
  private droplets!: Droplets;
  private atlas!: Texture;
  private puddle!: Texture;

  // per-world systems (own tracker, rebuilt on reseed)
  private worldTracker: ResourceTracker | null = null;
  private worldGroup: Group | null = null;
  private layout!: CityLayout;
  private buildings!: CityBuildings;
  private streets!: Streets;
  private traffic!: Traffic;
  private ripples!: Ripples;
  private lamps!: StreetLamps;

  private readonly rig = new CityRig();
  private seed = 0;

  // param state (reapplied to each rebuilt world)
  private density = 0.8;
  private rainAmount = 0.75;
  private reflOn = true;
  private dofOn = true;

  // quality state
  private shaftTaps = 12;
  private dofActive = false;

  // viewport state
  private width = 0;
  private height = 0;
  private aspect = 1;

  private hint: HTMLDivElement | null = null;
  private dragging = false;

  // visibility lists for the pre-passes (rebuilt per world, zero per-frame alloc)
  private overlays: Object3D[] = [];
  private reflHide: Object3D[] = [];
  private maskHide: Object3D[] = [];

  /* --------------------------------- init -------------------------------- */

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    this.rig.keys.clear(); // module-level singleton: drop stale state

    ctx.camera.near = 0.3;
    ctx.camera.far = 4000;
    ctx.camera.updateProjectionMatrix();
    ctx.scene.background = new Color(0.003, 0.004, 0.009);

    this.shared = createSharedUniforms();
    this.streetU = createStreetUniforms();
    this.refl = new PlanarReflection(ctx.tracker);
    // the street materials sample the reflection through these shared entries
    this.streetU.tReflect = this.refl.texEntry;
    this.streetU.uReflMatrix = this.refl.matrixEntry;

    this.atlas = createWindowAtlas(ctx.tracker, ctx.rng.fork(0xa11a5));
    this.puddle = createPuddleMap(ctx.tracker, ctx.rng.fork(0x9dd13));

    this.sky = new Sky(ctx.tracker, this.shared);
    ctx.scene.add(this.sky.mesh);
    this.shafts = new LightShafts(ctx.tracker);
    ctx.scene.add(this.shafts.composite);
    this.dof = new DofPass(ctx.tracker);
    ctx.scene.add(this.dof.quad);
    this.rain = new Rain(ctx.tracker, this.shared, ctx.rng.fork(0xaa11));
    ctx.scene.add(this.rain.mesh);
    this.droplets = new Droplets(ctx.tracker, this.shared);
    ctx.scene.add(this.droplets.mesh);
    this.overlays = [this.shafts.composite, this.dof.quad, this.droplets.mesh];

    // this demo is the bloom showcase: threshold just under the window HDR,
    // wide radius so towers bleed into the haze
    const post = ctx.post.settings;
    post.bloom.threshold = 0.78;
    post.bloom.radius = 0.6;
    post.grain.intensity = 0.012;
    post.vignette.darkness = 0.38;

    this.seed = ctx.rng.int(1, 0x7fffffff);
    this.buildWorld(this.seed);

    // quality-derived state (onQualityChange won't fire for the mount level)
    const q = CITY_QUALITY[ctx.quality];
    this.shaftTaps = q.shaftTaps;
    this.rain.setLevel(q.rain);
    this.ripples.setLevel(q.ripples);
    this.applyWorldParams();

    // input: free-fly keys + drag look (die with ctx.signal)
    window.addEventListener('keydown', this.onKeyDown, { signal: ctx.signal });
    window.addEventListener('keyup', this.onKeyUp, { signal: ctx.signal });
    const canvas = ctx.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown, { signal: ctx.signal });
    canvas.addEventListener('pointermove', this.onPointerMove, { signal: ctx.signal });
    canvas.addEventListener('pointerup', this.onPointerUp, { signal: ctx.signal });
    canvas.addEventListener('pointercancel', this.onPointerUp, { signal: ctx.signal });

    // free-fly hint overlay (shell aesthetic: near-black glass + mono)
    const app = canvas.parentElement;
    if (app !== null) {
      this.hint = document.createElement('div');
      this.hint.className = 'chrome';
      this.hint.textContent = 'WASD move · Q/E down/up · Shift boost · drag to look';
      this.hint.style.cssText =
        'position:absolute;left:12px;bottom:12px;padding:6px 10px;' +
        'font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fg);' +
        'background:rgba(14,14,18,0.72);border:1px solid rgba(255,255,255,0.09);' +
        'border-radius:6px;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);' +
        'display:none;z-index:9;pointer-events:none;';
      app.append(this.hint);
    }

    // debug hook (e2e + screenshots)
    window.__city = {
      state: () => this.debugState(),
      setT: (t) => this.rig.setT(t),
      setPose: (x, y, z, yaw, pitch) => {
        this.rig.teleport(this.ctx.camera, x, y, z, yaw, pitch);
        this.syncHint();
      },
      roadCam: () => {
        let best: CityLayout['roads'][number] | null = null;
        for (const r of this.layout.roads) {
          if (best === null || r.width * (r.q1 - r.q0) > best.width * (best.q1 - best.q0)) best = r;
        }
        if (best === null) return [0, 3, 0, 0, -0.06];
        const dx = best.x1 - best.x0;
        const dz = best.z1 - best.z0;
        const len = Math.max(1e-3, Math.hypot(dx, dz));
        const ux = dx / len;
        const uz = dz / len;
        // stand a fifth along the corridor, look down its length
        const x = best.x0 + ux * len * 0.22;
        const z = best.z0 + uz * len * 0.22;
        const yaw = Math.atan2(-ux, -uz);
        return [x, 3.1, z, yaw, -0.06];
      },
      setMode: (mode) => {
        if (mode === 'dolly' || mode === 'free') {
          this.rig.setMode(mode, this.ctx.camera);
          this.syncHint();
        }
      },
      regen: () => this.regen(),
    };

    // apply current params
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /* ------------------------------ world build ---------------------------- */

  private buildWorld(seed: number): void {
    // tear down the previous world completely (leak test counts ±0)
    if (this.worldGroup !== null) {
      this.ctx.scene.remove(this.worldGroup);
      this.worldGroup = null;
    }
    this.worldTracker?.dispose();

    const layout = generateCity(seed);
    this.layout = layout;
    const wt = new ResourceTracker();
    this.worldTracker = wt;
    const group = new Group();
    this.worldGroup = group;

    this.buildings = new CityBuildings(wt, layout, this.atlas, this.shared, WIN_INTENSITY);
    group.add(...this.buildings.meshes);

    this.streets = new Streets(wt, layout, this.shared, this.streetU, this.puddle);
    group.add(this.streets.road, this.streets.ground);

    this.traffic = new Traffic(wt, layout, this.shared, MAX_CARS, seed ^ 0x7a11c);
    group.add(this.traffic.streaks, this.traffic.sprites);

    this.ripples = new Ripples(wt, layout.roads, this.shared, new Rng(seed ^ 0x1e99));
    group.add(this.ripples.mesh);

    this.lamps = new StreetLamps(wt, layout, this.shared, seed ^ 0x5a1d);
    group.add(this.lamps.mesh);

    // street-level camera tour (fallback: a high circle, should never happen)
    if (layout.splinePoints.length >= 4) {
      this.rig.setSpline(layout.splinePoints, layout.towers);
    } else {
      const pts: [number, number, number][] = [];
      const r = layout.size * 0.28;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        pts.push([Math.cos(a) * r, 60, Math.sin(a) * r]);
      }
      this.rig.setSpline(pts);
    }

    this.ctx.scene.add(group);

    // pre-pass visibility lists (road/ground/rain/etc. hidden per pass type)
    this.reflHide = [
      this.streets.road,
      this.streets.ground,
      this.rain.mesh,
      this.ripples.mesh,
      this.traffic.sprites,
      ...this.overlays,
    ];
    this.maskHide = [this.rain.mesh, this.ripples.mesh, ...this.overlays];

    this.applyWorldParams();
  }

  /** push param + quality state into the (possibly freshly rebuilt) world */
  private applyWorldParams(): void {
    const q = CITY_QUALITY[this.ctx.quality];
    this.traffic.setActive(Math.min(MAX_CARS, Math.round(q.cars * this.density)));
    this.ripples.setIntensity(this.rainAmount);
    this.rain.setIntensity(this.rainAmount);
    this.streetU.uRain.value = this.rainAmount;
    this.applyDof();
  }

  private regen(): void {
    this.seed = randomSeed();
    this.buildWorld(this.seed);
  }

  private applyDof(): void {
    this.dofActive = this.dofOn && CITY_QUALITY[this.ctx.quality].dof;
    this.dof.setEnabled(this.dofActive);
  }

  /* --------------------------------- input ------------------------------- */

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    this.rig.keys.add(e.code);
    if (this.rig.mode === 'free' && (e.code === 'Space' || e.code.startsWith('Arrow'))) {
      e.preventDefault();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.rig.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.rig.mode !== 'free') return;
    this.dragging = true;
    (e.target as Element | null)?.setPointerCapture?.(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.rig.look(e.movementX, e.movementY);
  };

  private onPointerUp = (): void => {
    this.dragging = false;
  };

  private syncHint(): void {
    if (this.hint !== null) {
      this.hint.style.display = this.rig.mode === 'free' ? '' : 'none';
    }
  }

  /* --------------------------------- frame ------------------------------- */

  update(dt: number, elapsed: number, _frame: number): void {
    const { camera, renderer, scene } = this.ctx;
    this.rig.update(dt, elapsed, camera);
    this.traffic.update(dt);

    this.shared.uTime.value = elapsed;
    this.shared.uCamPos.value.copy(camera.position);
    this.rain.setAltitude(camera.position.y);
    this.sky.follow(camera.position.x, camera.position.y, camera.position.z);

    // 1. planar reflection (roads/ground and the wet-world overlays hidden)
    if (this.reflOn && camera.position.y > 0.6) {
      for (const m of this.reflHide) m.visible = false;
      this.refl.render(renderer, scene, camera);
      for (const m of this.reflHide) m.visible = true;
      this.streetU.uReflStrength.value = 1.15;
    } else {
      this.streetU.uReflStrength.value = 0;
    }

    // 2. light shafts: quarter-res emissive mask is the occlusion pass
    if (this.shaftTaps > 0) {
      for (const m of this.maskHide) m.visible = false;
      this.shafts.update(renderer, scene, camera, this.layout.towers, this.shaftTaps, dt);
      for (const m of this.maskHide) m.visible = true;
    }

    // 3. DoF pre-render (the combine quad composites inside the scene)
    if (this.dofActive) {
      for (const m of this.overlays) m.visible = false;
      this.dof.update(renderer, scene, camera, this.rig.focusDistance);
      for (const m of this.overlays) m.visible = true;
    }

    // 4. lens droplets only when flying low
    const altFade = Math.max(0, Math.min(1, 1 - (camera.position.y - 5) / 28));
    this.droplets.set(this.rainAmount * 0.6 * altFade, this.aspect);
  }

  resize(w: number, h: number, _dpr: number): void {
    this.width = w;
    this.height = h;
    this.aspect = w / Math.max(1, h);
    const q = CITY_QUALITY[this.ctx.quality];
    this.refl.setSize(w * q.reflScale, h * q.reflScale);
    this.shafts.setSize(w, h);
    this.dof.setSize(w, h);
  }

  /* -------------------------------- params ------------------------------- */

  onParamChange(key: string, value: unknown): void {
    switch (key) {
      case 'regen':
        this.regen();
        break;
      case 'traffic':
        this.density = Number(value);
        this.traffic.setActive(Math.min(MAX_CARS, Math.round(CITY_QUALITY[this.ctx.quality].cars * this.density)));
        break;
      case 'rain':
        this.rainAmount = Number(value);
        this.rain.setIntensity(this.rainAmount);
        this.ripples.setIntensity(this.rainAmount);
        this.streetU.uRain.value = this.rainAmount;
        break;
      case 'wetness':
        this.streetU.uWet.value = Number(value);
        break;
      case 'reflections':
        this.reflOn = Boolean(value);
        break;
      case 'cameraMode':
        this.rig.setMode(value as CityCameraMode, this.ctx.camera);
        this.syncHint();
        break;
      case 'flySpeed':
        this.rig.speed = Number(value);
        break;
      case 'dof':
        this.dofOn = Boolean(value);
        this.applyDof();
        break;
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      default:
        break;
    }
  }

  onQualityChange(level: QualityLevel): void {
    const q = CITY_QUALITY[level];
    this.shaftTaps = q.shaftTaps;
    this.rain.setLevel(q.rain);
    this.ripples.setLevel(q.ripples);
    this.traffic.setActive(Math.min(MAX_CARS, Math.round(q.cars * this.density)));
    this.applyDof();
    // rebuild the reflection RT at the new scale
    this.refl.setSize(this.width * q.reflScale, this.height * q.reflScale);
  }

  /* --------------------------------- misc -------------------------------- */

  private debugState(): CityDebugState {
    const q = CITY_QUALITY[this.ctx.quality];
    return {
      seed: this.seed,
      buildings: this.layout.buildings.length,
      instances: this.buildings.totalInstances,
      cars: this.traffic.active,
      car0: this.traffic.carPos(0),
      rainDrops: Math.round(q.rain * this.rainAmount),
      ripples: Math.round(q.ripples * this.rainAmount),
      reflW: this.refl.width,
      reflH: this.refl.height,
      reflOn: this.reflOn,
      camera: this.rig.mode,
      splineT: this.rig.splineT(),
      focus: this.rig.focusDistance,
      dof: this.dofActive,
      shaftTaps: this.shaftTaps,
    };
  }

  hudLines(): string[] {
    const q = CITY_QUALITY[this.ctx.quality];
    return [
      `buildings ${this.layout.buildings.length} · instances ${this.buildings.totalInstances} · cars ${this.traffic.active} · rain ${Math.round(q.rain * this.rainAmount)} · lamps ${this.lamps.count}`,
      `reflection ${this.reflOn ? `${this.refl.width}×${this.refl.height}` : 'off'} · shafts ${this.shaftTaps} taps · dof ${this.dofActive ? 'on' : 'off'}`,
      `camera ${this.rig.mode} · spline t ${this.rig.splineT().toFixed(3)} · focus ${this.rig.focusDistance.toFixed(0)} m · seed ${this.seed}`,
    ];
  }

  dispose(): void {
    this.hint?.remove();
    this.hint = null;
    if (window.__city !== undefined) delete window.__city;
    // per-world resources die with their own tracker; everything else hangs
    // off ctx.tracker / ctx.signal (runtime disposes both)
    this.worldTracker?.dispose();
    this.worldTracker = null;
  }
}

export const cityDemo = new CityDemo();
