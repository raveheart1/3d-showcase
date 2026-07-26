/**
 * DEMO 10 rain — three systems, all stateless GPU-side:
 *
 *   - Rain: up to 20k instanced velocity-aligned streak quads. Drops live in
 *     a box that wraps around the camera via mod() in the vertex shader, so
 *     there is zero per-frame CPU work and no popping when the camera moves.
 *     Intensity = active fraction (uCount) + per-streak alpha (uIntensity).
 *
 *   - Ripples: instanced flat quads on the road surface at hashed positions;
 *     the ring radius/fade is a pure function of time (aRip.w phase,
 *     aRip2.y rate). uRipCount scales the active fraction.
 *
 *   - Droplets: a fullscreen lens overlay (procedural droplet rings + glints
 *     + mist grain), faded in only when the camera flies low (uAmount is
 *     driven from camera altitude each frame).
 */
import {
  AdditiveBlending,
  BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import type { Rng } from '../../core/rng';
import type { RoadSeg } from './layout';
import type { SharedUniforms } from './atmosphere';
import { fullscreenGeometry } from './atmosphere';
import rainVert from './shaders/rain.vert.glsl';
import rainFrag from './shaders/rain.frag.glsl';
import rippleVert from './shaders/ripple.vert.glsl';
import rippleFrag from './shaders/ripple.frag.glsl';
import dropletFrag from './shaders/droplet.frag.glsl';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';

export const RAIN_MAX = 20000;
export const RIPPLE_MAX = 1024;

/** base vertical quad: x across [-0.5,0.5], y along [0,1] */
function streakQuad(): InstancedBufferGeometry {
  const geo = new InstancedBufferGeometry();
  geo.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3),
  );
  geo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}

/** flat ground quad: x,z in [-0.5,0.5] */
function groundQuad(): InstancedBufferGeometry {
  const geo = new InstancedBufferGeometry();
  geo.setAttribute(
    'position',
    new BufferAttribute(
      new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]),
      3,
    ),
  );
  geo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}

export class Rain {
  readonly mesh: Mesh;
  private readonly mat: ShaderMaterial;
  private levelFrac = 1;
  private intensity = 0.8;
  private altFade = 1;

  constructor(tracker: ResourceTracker, shared: SharedUniforms, rng: Rng) {
    const geo = tracker.geometry(streakQuad());
    const box = new Vector3(150, 90, 150);
    const drop = new Float32Array(RAIN_MAX * 4);
    const rand = new Float32Array(RAIN_MAX * 3);
    for (let i = 0; i < RAIN_MAX; i++) {
      drop[i * 4] = rng.next() * box.x;
      drop[i * 4 + 1] = rng.next() * box.y;
      drop[i * 4 + 2] = rng.next() * box.z;
      drop[i * 4 + 3] = 26 + rng.next() * 16; // fall speed m/s
      rand[i * 3] = rng.next(); // visibility hash
      rand[i * 3 + 1] = 0.35 + rng.next() * 0.55; // streak length
      rand[i * 3 + 2] = rng.next(); // width wobble
    }
    geo.setAttribute('aDrop', new InstancedBufferAttribute(drop, 4));
    geo.setAttribute('aRand', new InstancedBufferAttribute(rand, 3));
    geo.instanceCount = RAIN_MAX;

    this.mat = tracker.material(
      new ShaderMaterial({
        vertexShader: rainVert,
        fragmentShader: rainFrag,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        uniforms: {
          uCamPos: shared.uCamPos,
          uTime: shared.uTime,
          uBox: { value: box },
          uWind: { value: new Vector2(1.2, 0.45) },
          uCount: { value: 1 },
          uIntensity: { value: this.intensity },
        },
      }),
    );
    this.mesh = new Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.apply();
  }

  /** quality level scales the pool; intensity is the user param (0..1) */
  setLevel(maxDrops: number): void {
    this.levelFrac = Math.min(1, Math.max(0, maxDrops / RAIN_MAX));
    this.apply();
  }

  setIntensity(v: number): void {
    this.intensity = v;
    this.apply();
  }

  /**
   * The rain volume wraps the camera; from high above, nearby drops read as
   * huge white streaks crossing the frame. Thin the system out as the
   * camera climbs so aerial views stay clean (rain is a near-ground effect).
   */
  setAltitude(y: number): void {
    const t = Math.min(1, Math.max(0, (y - 60) / 100));
    this.altFade = 1 - t * t * (3 - 2 * t);
    this.apply();
  }

  private apply(): void {
    const u = this.mat.uniforms;
    u['uCount']!.value = this.levelFrac * this.intensity * this.altFade;
    u['uIntensity']!.value = this.intensity;
    (u['uWind']!.value as Vector2).set(1.2, 0.45).multiplyScalar(0.3 + this.intensity);
  }
}

export class Ripples {
  readonly mesh: Mesh;
  private readonly mat: ShaderMaterial;
  private levelFrac = 1;
  private intensity = 0.8;

  constructor(tracker: ResourceTracker, roads: readonly RoadSeg[], shared: SharedUniforms, rng: Rng) {
    const geo = tracker.geometry(groundQuad());
    const rip = new Float32Array(RIPPLE_MAX * 4);
    const rip2 = new Float32Array(RIPPLE_MAX * 2);
    for (let i = 0; i < RIPPLE_MAX; i++) {
      const r = roads[Math.floor(rng.next() * roads.length)] as RoadSeg;
      const dx = r.x1 - r.x0;
      const dz = r.z1 - r.z0;
      const len = Math.max(1e-3, Math.hypot(dx, dz));
      const t = rng.next();
      const lat = (rng.next() * 2 - 1) * (r.width / 2 - 0.6);
      rip[i * 4] = r.x0 + dx * t + (-dz / len) * lat;
      rip[i * 4 + 1] = 0.06;
      rip[i * 4 + 2] = r.z0 + dz * t + (dx / len) * lat;
      rip[i * 4 + 3] = rng.next(); // phase
      rip2[i * 2] = 0.5 + rng.next() * 0.9; // max radius
      rip2[i * 2 + 1] = 0.5 + rng.next() * 0.6; // rate (Hz)
    }
    geo.setAttribute('aRip', new InstancedBufferAttribute(rip, 4));
    geo.setAttribute('aRip2', new InstancedBufferAttribute(rip2, 2));
    geo.instanceCount = RIPPLE_MAX;

    this.mat = tracker.material(
      new ShaderMaterial({
        vertexShader: rippleVert,
        fragmentShader: rippleFrag,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        uniforms: {
          uTime: shared.uTime,
          uRipCount: { value: 1 },
          uIntensity: { value: this.intensity },
        },
      }),
    );
    this.mesh = new Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.apply();
  }

  setLevel(maxRipples: number): void {
    this.levelFrac = Math.min(1, Math.max(0, maxRipples / RIPPLE_MAX));
    this.apply();
  }

  setIntensity(v: number): void {
    this.intensity = v;
    this.apply();
  }

  private apply(): void {
    this.mat.uniforms['uRipCount']!.value = this.levelFrac * this.intensity;
    this.mat.uniforms['uIntensity']!.value = this.intensity;
  }
}

export class Droplets {
  readonly mesh: Mesh;
  private readonly mat: ShaderMaterial;

  constructor(tracker: ResourceTracker, shared: SharedUniforms) {
    this.mat = tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: dropletFrag,
        transparent: true,
        blending: AdditiveBlending, // lens droplets scatter light, never darken
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uTime: shared.uTime,
          uAmount: { value: 0 },
          uAspect: { value: 1 },
        },
      }),
    );
    this.mesh = new Mesh(fullscreenGeometry(tracker), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9700; // above the shaft composite + DoF combine
  }

  set(amount: number, aspect: number): void {
    this.mat.uniforms['uAmount']!.value = amount;
    this.mat.uniforms['uAspect']!.value = aspect;
  }
}
