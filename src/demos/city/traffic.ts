/**
 * DEMO 10 traffic — cars drive the road graph (the intersection-split edges
 * from layout.ts, connected by construction) with right-hand lane offsets,
 * hashed per-car speeds and deterministic turn choices (own mulberry32
 * stream — no Math.random anywhere).
 *
 * Rendering is two instanced draws:
 *   - streaks: one horizontal quad per car, stretched along the lane with
 *     speed (long-exposure look) — white-yellow head / red tail gradient in
 *     the fragment shader, additive, HDR-bright so bloom picks them up;
 *   - sprites: one camera-facing billboard at each car's head position —
 *     the headlight glow, faded when seen from behind.
 * Per frame the CPU writes only the active cars' matrices + head attributes
 * (a few hundred — no per-frame allocation, typed-array writes only).
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import { mulberry32, type RngFn } from '../../core/rng';
import type { CityLayout, GraphEdge } from './layout';
import type { SharedUniforms } from './atmosphere';
import streakVert from './shaders/traffic_streak.vert.glsl';
import streakFrag from './shaders/traffic_streak.frag.glsl';
import spriteVert from './shaders/traffic_sprite.vert.glsl';
import spriteFrag from './shaders/traffic_sprite.frag.glsl';

/** cruise speed (m/s) per road level: arterials fast, alleys slow */
const LEVEL_SPEED = [16, 13, 11, 9, 9, 9, 9] as const;
const STREAK_Y = 0.32;
const HEAD_Y = 0.55;

interface Car {
  edge: number;
  /** +1 travels a->b, -1 travels b->a */
  dir: number;
  /** distance along the edge from the travel-direction origin */
  s: number;
  /** per-car speed multiplier */
  jitter: number;
  bright: number;
}

function nodeKey(x: number, z: number): string {
  return `${Math.round(x * 100)},${Math.round(z * 100)}`;
}

/** flat quad on the ground plane, local x = along (uv.x tail->head) */
function streakGeometry(): BufferGeometry {
  const geo = new BufferGeometry();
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

export class Traffic {
  readonly streaks: InstancedMesh;
  readonly sprites: Mesh;
  readonly maxCars: number;
  active = 0;

  private readonly edges: GraphEdge[];
  private readonly adj = new Map<string, number[]>();
  private readonly cars: Car[] = [];
  private readonly rng: RngFn;
  private readonly spriteGeo: InstancedBufferGeometry;
  private readonly aHead: InstancedBufferAttribute;
  private readonly aDir: InstancedBufferAttribute;
  private readonly aBrightSprite: InstancedBufferAttribute;

  constructor(
    tracker: ResourceTracker,
    layout: CityLayout,
    shared: SharedUniforms,
    maxCars: number,
    seed: number,
  ) {
    this.edges = layout.edges;
    this.maxCars = maxCars;
    this.rng = mulberry32(seed >>> 0);

    // adjacency: node key -> edge indices
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i] as GraphEdge;
      const ka = nodeKey(e.ax, e.az);
      const kb = nodeKey(e.bx, e.bz);
      (this.adj.get(ka) ?? this.adj.set(ka, []).get(ka)!).push(i);
      (this.adj.get(kb) ?? this.adj.set(kb, []).get(kb)!).push(i);
    }

    // spawn: uniform over edges, hashed lane side progress
    for (let i = 0; i < maxCars; i++) {
      const edge = Math.floor(this.rng() * this.edges.length);
      const e = this.edges[edge] as GraphEdge;
      this.cars.push({
        edge,
        dir: this.rng() < 0.5 ? 1 : -1,
        s: this.rng() * e.length,
        jitter: 0.75 + this.rng() * 0.5,
        bright: 0.7 + this.rng() * 0.6,
      });
    }

    /* ---- streaks: InstancedMesh, matrices written per frame ---- */
    const sGeo = tracker.geometry(streakGeometry());
    const bright = new Float32Array(maxCars);
    for (let i = 0; i < maxCars; i++) bright[i] = (this.cars[i] as Car).bright;
    sGeo.setAttribute('aBright', new InstancedBufferAttribute(bright, 1));
    const sMat = tracker.material(
      new ShaderMaterial({
        vertexShader: streakVert,
        fragmentShader: streakFrag,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        uniforms: {
          uCamPos: shared.uCamPos,
          uFogLow: shared.uFogLow,
          uFogHigh: shared.uFogHigh,
          uFogDensity: shared.uFogDensity,
          uFogFalloff: shared.uFogFalloff,
        },
      }),
    );
    this.streaks = new InstancedMesh(sGeo, sMat, maxCars);
    this.streaks.instanceMatrix.setUsage(DynamicDrawUsage);
    this.streaks.frustumCulled = false;

    /* ---- headlight sprites: instanced billboards, attributes per frame ---- */
    const plane = new PlaneGeometry(1, 1);
    this.spriteGeo = new InstancedBufferGeometry();
    this.spriteGeo.index = plane.index;
    this.spriteGeo.setAttribute('position', plane.getAttribute('position'));
    this.spriteGeo.setAttribute('uv', plane.getAttribute('uv'));
    this.aHead = new InstancedBufferAttribute(new Float32Array(maxCars * 3), 3);
    this.aDir = new InstancedBufferAttribute(new Float32Array(maxCars * 2), 2);
    this.aBrightSprite = new InstancedBufferAttribute(new Float32Array(maxCars), 1);
    this.aHead.setUsage(DynamicDrawUsage);
    this.aDir.setUsage(DynamicDrawUsage);
    this.aBrightSprite.setUsage(DynamicDrawUsage);
    this.spriteGeo.setAttribute('aHead', this.aHead);
    this.spriteGeo.setAttribute('aDir', this.aDir);
    this.spriteGeo.setAttribute('aBright', this.aBrightSprite);
    this.spriteGeo.instanceCount = 0;
    tracker.geometry(this.spriteGeo);
    const spMat = tracker.material(
      new ShaderMaterial({
        vertexShader: spriteVert,
        fragmentShader: spriteFrag,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        uniforms: { uCamPos: shared.uCamPos },
      }),
    );
    this.sprites = new Mesh(this.spriteGeo, spMat);
    this.sprites.frustumCulled = false;

    this.setActive(maxCars);
  }

  setActive(n: number): void {
    this.active = Math.max(0, Math.min(this.maxCars, Math.round(n)));
    this.streaks.count = this.active;
    this.spriteGeo.instanceCount = this.active;
  }

  /** world-space position of car i (debug hook / e2e) */
  carPos(i: number): [number, number, number] {
    const m = this.streaks.instanceMatrix.array;
    const o = i * 16;
    return [m[o + 12] as number, m[o + 13] as number, m[o + 14] as number];
  }

  update(dt: number): void {
    const mat = this.streaks.instanceMatrix.array;
    const head = this.aHead.array as Float32Array;
    const hdir = this.aDir.array as Float32Array;
    const hbri = this.aBrightSprite.array as Float32Array;

    for (let i = 0; i < this.active; i++) {
      const car = this.cars[i] as Car;
      let e = this.edges[car.edge] as GraphEdge;
      const speed = (LEVEL_SPEED[Math.min(e.level, LEVEL_SPEED.length - 1)] as number) * car.jitter;
      car.s += speed * dt;

      if (car.s >= e.length) {
        // arrive at a node; pick a connecting edge (u-turn only at dead ends)
        const arriveKey = car.dir > 0 ? nodeKey(e.bx, e.bz) : nodeKey(e.ax, e.az);
        const options = this.adj.get(arriveKey) ?? [];
        const leftover = car.s - e.length;
        if (options.length === 0) {
          car.dir = -car.dir; // isolated edge: bounce
          car.s = e.length - leftover;
        } else {
          let next = car.edge;
          if (options.length === 1) {
            next = options[0] as number;
          } else {
            const r = Math.floor(this.rng() * options.length);
            next = options[r] as number;
            if (next === car.edge) next = options[(r + 1) % options.length] as number;
          }
          const ne = this.edges[next] as GraphEdge;
          car.dir = nodeKey(ne.ax, ne.az) === arriveKey ? 1 : -1;
          car.edge = next;
          car.s = Math.min(leftover, ne.length * 0.999);
          e = ne;
        }
      }

      // position along the edge from the travel origin
      const ox = car.dir > 0 ? e.ax : e.bx;
      const oz = car.dir > 0 ? e.az : e.bz;
      let dx = (e.bx - e.ax) * car.dir;
      let dz = (e.bz - e.az) * car.dir;
      const len = Math.max(1e-3, Math.hypot(dx, dz));
      dx /= len;
      dz /= len;
      // right-hand traffic: offset to the right of the travel direction
      const lane = Math.min(Math.max(e.width / 4 - 0.7, 0.7), 5.5);
      const x = ox + dx * car.s + dz * lane;
      const z = oz + dz * car.s - dx * lane;

      // velocity-stretched streak: yaw matrix, local +x = travel direction
      const sx = Math.min(Math.max(speed * 0.85, 4), 16);
      const sz = 0.42;
      const c = dx;
      const s = -dz;
      const o = i * 16;
      mat[o] = c * sx;
      mat[o + 1] = 0;
      mat[o + 2] = -s * sx;
      mat[o + 3] = 0;
      mat[o + 4] = 0;
      mat[o + 5] = 1;
      mat[o + 6] = 0;
      mat[o + 7] = 0;
      mat[o + 8] = s * sz;
      mat[o + 9] = 0;
      mat[o + 10] = c * sz;
      mat[o + 11] = 0;
      mat[o + 12] = x;
      mat[o + 13] = STREAK_Y;
      mat[o + 14] = z;
      mat[o + 15] = 1;

      head[i * 3] = x + dx * sx * 0.5;
      head[i * 3 + 1] = HEAD_Y;
      head[i * 3 + 2] = z + dz * sx * 0.5;
      hdir[i * 2] = dx;
      hdir[i * 2 + 1] = dz;
      hbri[i] = car.bright;
    }

    this.streaks.instanceMatrix.needsUpdate = true;
    this.aHead.needsUpdate = true;
    this.aDir.needsUpdate = true;
    this.aBrightSprite.needsUpdate = true;
  }
}
