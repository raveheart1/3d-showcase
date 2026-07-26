/**
 * DEMO 5 — Flight. A low-poly aircraft with a real aerodynamic model over
 * infinite procedural terrain.
 *
 * Flight model: 6-DOF, quaternion orientation (never Euler — gimbal lock),
 * 240 Hz fixed-step accumulator with render interpolation. Lift curve has a
 * real stall break; control torques scale with dynamic pressure (mushy slow,
 * stiff fast); weathervane stability yawing/pitching into the relative wind.
 * The model is a pure-TS module (model.ts) shared with the unit tests.
 *
 * Terrain: 4 LOD rings of tiles (each ring 2× coarser) around the aircraft,
 * generated in a worker pool from the SAME height function the main thread
 * uses for collision (heightfield.ts — one implementation, no drift),
 * LRU-cached, skirted against LOD cracks, with hashed instanced trees/rocks
 * on the fine rings. Fog color == sky horizon color (shared instance).
 *
 * Extras: chase/cockpit/cinematic cameras, full HUD instruments (attitude
 * indicator, tapes, VSI, heading, throttle, G), audible+visual stall
 * warning, wingtip contrails above 3 G, a ring course with best time in
 * localStorage, crash detection with screen shake and respawn.
 */
import {
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { Demo, DemoContext, ParamSchema } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { Aircraft } from './aircraft';
import { CameraRig, type CameraMode } from './cameras';
import { Contrail } from './contrail';
import { createHeightField, WATER_LEVEL, type HeightField } from './heightfield';
import { FlightHud, StallBeeper, type HudData } from './hud';
import {
  copyState,
  createState,
  eulerFromState,
  FlightModel,
  quatNorm,
  type ControlInput,
  type FlightState,
} from './model';
import { RingCourse, type RingsState } from './rings';
import { ScatterField } from './scatter';
import { Sky } from './sky';
import { TerrainManager, TERRAIN_QUALITY } from './TerrainManager';
import { Water } from './water';

const ACCENT = '#ffc76a';
const STEP = 1 / 240;
const MAX_STEPS = 12;
const SPAWN_HEADING = 0;
const SPAWN_SPEED = 65; // m/s
const DEG = Math.PI / 180;

/* -------------------------------- debug hook ----------------------------- */

export interface FlightDebugState {
  pos: [number, number, number];
  quatNorm: number;
  altitude: number;
  terrainH: number;
  airspeed: number;
  alpha: number;
  g: number;
  stalled: boolean;
  crashed: boolean;
  tilesLoaded: number;
  tilesPending: number;
  ringGrids: string;
  fogFar: number;
  trees: number;
  rocks: number;
  nextRing: number;
  camera: string;
}

export interface FlightDebug {
  state(): FlightDebugState;
  setControls(c: Partial<ControlInput>): void;
  clearControls(): void;
  teleport(x: number, y: number, z: number, heading: number, speed: number): boolean;
  respawn(): void;
}

declare global {
  interface Window {
    __flight?: FlightDebug;
  }
}

/* --------------------------------- demo ---------------------------------- */

export class FlightDemo implements Demo {
  readonly id = 'flight';
  readonly title = 'Flight';
  readonly blurb = 'A low-poly aircraft with a real aerodynamic model over infinite procedural terrain.';
  readonly tags = ['flight', 'terrain', 'procedural', 'worker', 'simulation'] as const;
  readonly requires = ['webgl2'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly help = {
    description:
      'The aircraft is a true 6-DOF rigid body: orientation is a quaternion integrated at ' +
      '240 Hz with exact axis-angle composition (no Euler angles, no renormalization drift). ' +
      'Each step computes angle of attack and sideslip from body-frame velocity, dynamic ' +
      'pressure from an exponential atmosphere, a lift curve with a real stall break ' +
      '(Cl = Cl0 + 2πα up to 15°, decaying smoothly to 0.6·peak past it), induced+parasite ' +
      'drag (Cd0 + Cl²/πARe), and control-surface torques that scale with dynamic pressure — ' +
      'mushy when slow, stiff when fast — plus weathervane stability. Terrain is infinite: ' +
      '4 LOD rings of skirted tiles generated in a worker pool from the same seeded height ' +
      'field the collision code uses, with hashed instanced trees and rocks, a fresnel water ' +
      'plane, and fog matched exactly to the sky horizon color.',
    source: 'src/demos/flight/model.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'slider', key: 'mass', label: 'mass', min: 800, max: 2000, step: 10, default: 1200, unit: 'kg' },
      { kind: 'slider', key: 'wingArea', label: 'wing area', min: 10, max: 24, step: 0.1, default: 16, unit: 'm²' },
      { kind: 'slider', key: 'maxThrust', label: 'thrust', min: 2000, max: 12000, step: 50, default: 6000, unit: 'N' },
      { kind: 'slider', key: 'cd0', label: 'Cd0', min: 0.015, max: 0.08, step: 0.001, default: 0.03 },
      { kind: 'slider', key: 'stallAngle', label: 'stall angle', min: 8, max: 22, step: 0.5, default: 15, unit: '°' },
      { kind: 'slider', key: 'controlAuthority', label: 'control authority', min: 0.2, max: 3, step: 0.05, default: 1, unit: '×' },
      {
        kind: 'select', key: 'camera', label: 'camera',
        options: [
          { value: 'chase', label: 'chase' },
          { value: 'cockpit', label: 'cockpit' },
          { value: 'cinematic', label: 'cinematic' },
        ],
        default: 'chase',
      },
      { kind: 'toggle', key: 'contrails', label: 'contrails', default: true },
      { kind: 'toggle', key: 'rings', label: 'ring course', default: true },
      { kind: 'toggle', key: 'hud', label: 'hud', default: true },
      { kind: 'slider', key: 'sunAzimuth', label: 'sun azimuth', min: 0, max: 360, step: 1, default: 130, unit: '°' },
      { kind: 'slider', key: 'sunElevation', label: 'sun elevation', min: 5, max: 80, step: 1, default: 32, unit: '°' },
      { kind: 'button', key: 'respawn', label: 'respawn' },
      { kind: 'button', key: 'resetRings', label: 'reset rings' },
    ],
    presets: [
      {
        name: 'trainer',
        values: { controlAuthority: 1.3, stallAngle: 18, cd0: 0.035, maxThrust: 5500 },
      },
      {
        name: 'stunt',
        values: { mass: 950, maxThrust: 10000, controlAuthority: 1.6, cd0: 0.028 },
      },
      {
        name: 'glider',
        values: { maxThrust: 2800, wingArea: 20, cd0: 0.022, mass: 1100 },
      },
    ],
  };

  private ctx!: DemoContext;
  private hf!: HeightField;
  private model!: FlightModel;
  private ctl: ControlInput = { elevator: 0, aileron: 0, rudder: 0, throttle: 0.25 };
  private debugCtl: ControlInput | null = null;
  private keys = new Set<string>();
  private prev: FlightState = createState();
  private acc = 0;
  private crashed = false;
  private elapsed = 0;

  private aircraft!: Aircraft;
  private rig = new CameraRig();
  private terrain!: TerrainManager;
  private scatter!: ScatterField;
  private sky!: Sky;
  private water!: Water;
  private contrailL!: Contrail;
  private contrailR!: Contrail;
  private rings!: RingCourse;
  private hud!: FlightHud;
  private beeper!: StallBeeper;
  private sunLight!: DirectionalLight;
  private sunDir = new Vector3(0, 1, 0);
  private spawn = new Vector3();
  private ringsState: RingsState | null = null;
  private emitAcc = 0;

  // scratch objects (no per-frame allocation)
  private prevPos = new Vector3();
  private currPos = new Vector3();
  private prevQuat = new Quaternion();
  private currQuat = new Quaternion();
  private renderPos = new Vector3();
  private renderQuat = new Quaternion();
  private tmpV = new Vector3();

  /* --------------------------------- init -------------------------------- */

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    const worldSeed = ctx.rng.int(1, 0x7fffffff);
    this.hf = createHeightField(worldSeed);

    // --- palette: fog color is THE horizon color, shared with sky + water
    const fogColor = new Color(0.6, 0.67, 0.74);
    const zenith = new Color(0.14, 0.28, 0.53);
    const sunColor = new Color(1.0, 0.82, 0.58);
    ctx.scene.background = fogColor;
    const fogFar0 = TERRAIN_QUALITY[ctx.quality].fogFar;
    ctx.scene.fog = new Fog(fogColor, fogFar0 * 0.3, fogFar0);

    // --- camera: the world is kilometers wide
    ctx.camera.near = 0.1;
    ctx.camera.far = 32000;
    ctx.camera.updateProjectionMatrix();

    // --- lights
    this.sunLight = new DirectionalLight(sunColor, 2.4);
    ctx.scene.add(this.sunLight);
    ctx.scene.add(this.sunLight.target);
    const hemi = new HemisphereLight(new Color(0.38, 0.46, 0.56), new Color(0.2, 0.16, 0.12), 0.7);
    ctx.scene.add(hemi);

    // --- sky + water
    this.sky = new Sky(ctx.tracker, { zenith, horizon: fogColor, sunDir: this.sunDir, sunColor });
    ctx.scene.add(this.sky.mesh);
    this.water = new Water(ctx.tracker, {
      deep: new Color(0.018, 0.05, 0.075),
      sky: fogColor,
      sunDir: this.sunDir,
      sunColor,
    });
    ctx.scene.add(this.water.mesh);

    // --- terrain
    const terrainMat = ctx.tracker.material(
      new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0 }),
    );
    this.scatter = new ScatterField(ctx.tracker, {
      treeCapacity: 3072,
      rockCapacity: 1536,
      sunDir: this.sunDir,
      sunColor: sunColor.clone().multiplyScalar(1.6),
      skyColor: new Color(0.4, 0.48, 0.58),
      groundColor: new Color(0.22, 0.18, 0.14),
    });
    ctx.scene.add(this.scatter.trees, this.scatter.rocks);
    this.terrain = new TerrainManager(ctx, this.hf, this.scatter, terrainMat, worldSeed);
    this.terrain.elapsedNow = () => this.elapsed;
    ctx.scene.add(this.terrain.group);

    // --- spawn: above the highest ground near the origin
    const groundMax = this.hf.maxHeightNear(0, 0, 2500);
    const spawnAlt = Math.max(480, groundMax + 380);
    this.spawn.set(0, spawnAlt, 0);

    // --- flight model
    this.model = new FlightModel({
      mass: 1200,
      wingArea: 16,
      maxThrust: 6000,
      cd0: 0.03,
      stallAngle: 15 * DEG,
      controlAuthority: 1,
    });
    this.model.setTrimmedFlight(this.spawn.x, this.spawn.y, this.spawn.z, SPAWN_HEADING, SPAWN_SPEED);
    this.ctl.elevator = this.model.trimElevator;
    this.ctl.throttle = this.model.trimThrottle;

    // --- aircraft + cameras
    this.aircraft = new Aircraft(ctx.tracker);
    ctx.scene.add(this.aircraft.group);
    this.rig.snapTo(this.spawn, new Quaternion());

    // --- contrails
    const trailColor = new Color(0.92, 0.94, 0.97);
    this.contrailL = new Contrail(ctx.tracker, 200, trailColor);
    this.contrailR = new Contrail(ctx.tracker, 200, trailColor);
    ctx.scene.add(this.contrailL.mesh, this.contrailR.mesh);

    // --- ring course ahead of spawn
    this.rings = new RingCourse(ctx.tracker, ctx.rng.fork(0x7177), {
      start: this.spawn,
      heading: SPAWN_HEADING,
      count: 12,
      accent: new Color(ACCENT),
      minY: (x, z) => this.hf.height(x, z),
    });
    ctx.scene.add(this.rings.group);

    // --- HUD + stall beeper (DOM under #app, dies with dispose)
    const app = ctx.renderer.domElement.parentElement;
    if (app !== null) {
      this.hud = new FlightHud(app);
    }
    this.beeper = new StallBeeper(ctx.signal);

    // --- input
    window.addEventListener('keydown', this.onKeyDown, { signal: ctx.signal });
    window.addEventListener('keyup', this.onKeyUp, { signal: ctx.signal });

    // --- debug hook (e2e + screenshots)
    window.__flight = {
      state: () => this.debugState(),
      setControls: (c) => {
        this.debugCtl = {
          elevator: c.elevator ?? this.ctl.elevator,
          aileron: c.aileron ?? this.ctl.aileron,
          rudder: c.rudder ?? this.ctl.rudder,
          throttle: c.throttle ?? this.ctl.throttle,
        };
      },
      clearControls: () => {
        this.debugCtl = null;
      },
      teleport: (x, y, z, heading, speed) => {
        const ok = this.model.setTrimmedFlight(x, y, z, heading, speed);
        if (ok) {
          this.crashed = false;
          this.ctl.elevator = this.model.trimElevator;
          this.ctl.throttle = this.model.trimThrottle;
          copyState(this.prev, this.model.state);
          this.contrailL.breakStreak();
          this.contrailR.breakStreak();
          this.rig.shakeAmp = 0;
          this.tmpV.set(x, y, z);
          this.currQuat.set(
            this.model.state.qx, this.model.state.qy, this.model.state.qz, this.model.state.qw,
          );
          this.rig.snapTo(this.tmpV, this.currQuat);
        }
        return ok;
      },
      respawn: () => this.respawn(),
    };

    // --- first terrain around spawn (rest streams in)
    await this.terrain.warmup(this.spawn.x, this.spawn.z);
    if (ctx.signal.aborted) return;

    // --- apply current params
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
    this.updateSun();
  }

  /* -------------------------------- input -------------------------------- */

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'Space') {
      e.preventDefault();
      if (this.crashed) this.respawn();
    } else if (e.code === 'KeyC') {
      // cycle camera internally (ctx.params is read-only from the demo side;
      // the panel select stays as mounted, the mode itself follows the key)
      const order: CameraMode[] = ['chase', 'cockpit', 'cinematic'];
      const next = order[(order.indexOf(this.rig.mode) + 1) % order.length] as CameraMode;
      this.onParamChange('camera', next);
    } else if (e.code.startsWith('Arrow')) {
      e.preventDefault();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  /** keyboard -> smoothed control state (or the debug override) */
  private updateControls(dt: number): void {
    if (this.debugCtl !== null) {
      this.ctl.elevator = this.debugCtl.elevator;
      this.ctl.aileron = this.debugCtl.aileron;
      this.ctl.rudder = this.debugCtl.rudder;
      this.ctl.throttle = this.debugCtl.throttle;
      return;
    }
    const k = this.keys;
    const pitchIn = (k.has('ArrowDown') ? 1 : 0) - (k.has('ArrowUp') ? 1 : 0);
    const rollIn = (k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0);
    const yawIn = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const rate = Math.min(1, dt * 5);
    this.ctl.elevator += (pitchIn - this.ctl.elevator) * rate;
    this.ctl.aileron += (rollIn - this.ctl.aileron) * rate;
    this.ctl.rudder += (yawIn - this.ctl.rudder) * rate;
    const thrIn = (k.has('KeyW') || k.has('Equal') || k.has('ShiftLeft') ? 1 : 0) -
      (k.has('KeyX') || k.has('Minus') || k.has('ControlLeft') ? 1 : 0);
    if (thrIn !== 0) {
      this.ctl.throttle = Math.min(1, Math.max(0, this.ctl.throttle + thrIn * dt * 0.45));
    }
  }

  /* --------------------------------- frame ------------------------------- */

  update(dt: number, elapsed: number, _frame: number): void {
    this.elapsed = elapsed;
    const s = this.model.state;

    this.updateControls(dt);

    if (!this.crashed) {
      copyState(this.prev, s);
      this.acc = Math.min(this.acc + dt, MAX_STEPS * STEP);
      while (this.acc >= STEP) {
        this.model.step(this.ctl, STEP);
        this.acc -= STEP;
      }
      // crash check against the SAME height function that built the terrain
      const ground = this.hf.height(s.px, s.pz);
      if (s.py < ground + 1.2 || s.py < WATER_LEVEL + 0.25) this.crash();
    }
    const alpha = this.acc / STEP;

    // interpolated render transform
    const p = this.prev;
    this.prevPos.set(p.px, p.py, p.pz);
    this.currPos.set(s.px, s.py, s.pz);
    this.prevQuat.set(p.qx, p.qy, p.qz, p.qw);
    this.currQuat.set(s.qx, s.qy, s.qz, s.qw);
    this.renderPos.lerpVectors(this.prevPos, this.currPos, alpha);
    this.renderQuat.slerpQuaternions(this.prevQuat, this.currQuat, alpha);
    this.aircraft.group.position.copy(this.renderPos);
    this.aircraft.group.quaternion.copy(this.renderQuat);
    this.aircraft.setDeflections(this.ctl.elevator, this.ctl.aileron, this.ctl.rudder);
    this.aircraft.updateProp(dt, this.ctl.throttle, s.airspeed);

    // world systems follow the aircraft
    this.terrain.update(s.px, s.pz, elapsed);
    this.scatter.update(dt);
    this.sky.follow(this.ctx.camera.position.x, this.ctx.camera.position.y, this.ctx.camera.position.z);
    this.water.update(
      this.ctx.camera.position.x,
      this.ctx.camera.position.z,
      this.ctx.camera.position.y,
      elapsed,
    );
    this.sunLight.position.copy(this.renderPos).addScaledVector(this.sunDir, 900);
    this.sunLight.target.position.copy(this.renderPos);

    // contrails: emit above 3 G from the wingtips
    if (Math.abs(s.loadFactor) > 3 && !this.crashed && s.airspeed > 20) {
      this.emitAcc += dt;
      if (this.emitAcc >= 1 / 60) {
        this.emitAcc = 0;
        if (this.contrailsEnabled) {
          this.tmpV.set(-5.0, 0.82, 1.1).applyQuaternion(this.renderQuat).add(this.renderPos);
          this.contrailL.emit(this.tmpV.x, this.tmpV.y, this.tmpV.z, elapsed);
          this.tmpV.set(5.0, 0.82, 1.1).applyQuaternion(this.renderQuat).add(this.renderPos);
          this.contrailR.emit(this.tmpV.x, this.tmpV.y, this.tmpV.z, elapsed);
        }
      }
    }
    this.contrailL.update(this.ctx.camera.position, elapsed);
    this.contrailR.update(this.ctx.camera.position, elapsed);

    // rings
    if (this.ringsEnabled) this.ringsState = this.rings.update(dt, this.renderPos, elapsed);

    // stall warning: visual (HUD) + audible (beeper)
    const stalling = s.stalled && !this.crashed;
    this.beeper.setActive(stalling);

    // camera (+ buffet shake in a stall, big shake after a crash)
    const buffet = stalling ? 0.1 : Math.max(0, Math.abs(s.loadFactor) - 4.5) * 0.04;
    this.rig.update(dt, this.renderPos, this.renderQuat, this.ctx.camera, this.crashed ? 0 : buffet);

    // cockpit panel at ~15 Hz
    if (this.rig.mode === 'cockpit' && _frame % 4 === 0) {
      const eu = eulerFromState(s);
      this.aircraft.drawPanel(s.airspeed, s.py, eu.yaw, eu.roll, eu.pitch);
    }

    this.updateHud(s);
  }

  private contrailsEnabled = true;
  private ringsEnabled = true;

  private updateHud(s: FlightState): void {
    if (this.hud === undefined) return;
    const eu = eulerFromState(s);
    const rs = this.ringsState ?? this.rings.state;
    const data: HudData = {
      ias: s.airspeed,
      alt: s.py,
      vsi: s.vy,
      hdg: eu.yaw,
      roll: eu.roll,
      pitch: eu.pitch,
      throttle: this.ctl.throttle,
      g: s.loadFactor,
      stalled: s.stalled && !this.crashed,
      crashed: this.crashed,
      ringNext: rs.next + 1,
      ringTotal: rs.total,
      ringTime: rs.time,
      ringBest: rs.best,
      cameraMode: this.rig.mode,
    };
    this.hud.update(data);
  }

  resize(_w: number, _h: number, dpr: number): void {
    this.hud?.setDpr(dpr);
  }

  /* -------------------------------- params ------------------------------- */

  onParamChange(key: string, value: unknown): void {
    const cfg = this.model.config;
    switch (key) {
      case 'mass':
        cfg.mass = Number(value);
        break;
      case 'wingArea':
        cfg.wingArea = Number(value);
        break;
      case 'maxThrust':
        cfg.maxThrust = Number(value);
        break;
      case 'cd0':
        cfg.cd0 = Number(value);
        break;
      case 'stallAngle':
        cfg.stallAngle = Number(value) * DEG;
        break;
      case 'controlAuthority':
        cfg.controlAuthority = Number(value);
        break;
      case 'camera': {
        const mode = value as CameraMode;
        // only re-seed the spring on an actual switch — at init the rig is
        // already snapped behind the aircraft and ctx.camera is still at the
        // runtime's default transform
        if (mode !== this.rig.mode) this.rig.snapFrom(this.ctx.camera);
        this.rig.mode = mode;
        const cockpit = mode === 'cockpit';
        this.aircraft.setPanelVisible(cockpit);
        this.aircraft.setShellVisible(!cockpit);
        break;
      }
      case 'contrails':
        this.contrailsEnabled = Boolean(value);
        this.contrailL.mesh.visible = this.contrailsEnabled;
        this.contrailR.mesh.visible = this.contrailsEnabled;
        break;
      case 'rings':
        this.ringsEnabled = Boolean(value);
        this.rings.group.visible = this.ringsEnabled;
        break;
      case 'hud':
        this.hud?.setVisible(Boolean(value));
        break;
      case 'sunAzimuth':
      case 'sunElevation':
        this.updateSun();
        break;
      case 'respawn':
        this.respawn();
        break;
      case 'resetRings':
        this.rings.reset();
        break;
      default:
        break;
    }
  }

  private updateSun(): void {
    const az = Number(this.ctx.params['sunAzimuth'] ?? 130) * DEG;
    const el = Number(this.ctx.params['sunElevation'] ?? 32) * DEG;
    this.sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
  }

  onQualityChange(level: QualityLevel): void {
    this.terrain.setQuality(level);
    const fogFar = TERRAIN_QUALITY[level].fogFar;
    const fog = this.ctx.scene.fog;
    if (fog instanceof Fog) {
      fog.far = fogFar;
      fog.near = fogFar * 0.3;
    }
  }

  /* ------------------------------- crash etc ----------------------------- */

  private crash(): void {
    this.crashed = true;
    this.rig.shakeAmp = 1.4;
    this.beeper.setActive(false);
  }

  private respawn(): void {
    this.model.setTrimmedFlight(this.spawn.x, this.spawn.y, this.spawn.z, SPAWN_HEADING, SPAWN_SPEED);
    this.ctl = {
      elevator: this.model.trimElevator,
      aileron: 0,
      rudder: 0,
      throttle: this.model.trimThrottle,
    };
    this.debugCtl = null;
    this.crashed = false;
    this.acc = 0;
    copyState(this.prev, this.model.state);
    this.contrailL.breakStreak();
    this.contrailR.breakStreak();
    this.rig.shakeAmp = 0;
    this.currQuat.set(
      this.model.state.qx, this.model.state.qy, this.model.state.qz, this.model.state.qw,
    );
    this.rig.snapTo(this.spawn, this.currQuat);
    this.rings.reset();
  }

  /* --------------------------------- misc -------------------------------- */

  private debugState(): FlightDebugState {
    const s = this.model.state;
    return {
      pos: [s.px, s.py, s.pz],
      quatNorm: quatNorm(s),
      altitude: s.py,
      terrainH: this.hf.height(s.px, s.pz),
      airspeed: s.airspeed,
      alpha: s.alpha,
      g: s.loadFactor,
      stalled: s.stalled,
      crashed: this.crashed,
      tilesLoaded: this.terrain.loaded,
      tilesPending: this.terrain.pending,
      ringGrids: this.terrain.ringGrids.join(','),
      fogFar: TERRAIN_QUALITY[this.ctx.quality].fogFar,
      trees: this.scatter.counts.trees,
      rocks: this.scatter.counts.rocks,
      nextRing: this.rings.state.next,
      camera: this.rig.mode,
    };
  }

  hudLines(): string[] {
    const s = this.model.state;
    const rs = this.ringsState ?? this.rings.state;
    const counts = this.scatter.counts;
    return [
      `ias ${s.airspeed.toFixed(0)} m/s · alt ${s.py.toFixed(0)} m · α ${(s.alpha / DEG).toFixed(1)}° · g ${s.loadFactor.toFixed(1)}${s.stalled ? ' · STALL' : ''}`,
      `tiles ${this.terrain.loaded}+${this.terrain.pending} · trees ${counts.trees} · rocks ${counts.rocks}`,
      `rings ${Math.min(rs.next + 1, rs.total)}/${rs.total} · ${rs.time.toFixed(1)}s · best ${rs.best === null ? '—' : rs.best.toFixed(1) + 's'}`,
    ];
  }

  dispose(): void {
    this.hud?.dispose();
    if (window.__flight !== undefined) delete window.__flight;
    // pool termination, key listeners, beeper teardown hang off ctx.signal;
    // all GPU resources die with ctx.tracker
  }
}

export const flightDemo = new FlightDemo();
