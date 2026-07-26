/**
 * Ball choreography for the metaballs demo.
 *
 * - every ball follows its own Lissajous path: per-axis amplitude, frequency
 *   and phase drawn from the seeded Rng at init (never Math.random)
 * - "repel" mode: balls keep a spring toward their Lissajous anchor and add
 *   pairwise soft-core repulsion, integrated with damping — they push each
 *   other around instead of crossing
 * - beat balls: short-lived extra balls injected on audio beats, sized by a
 *   sine envelope so they pop in and melt away
 * - the mouse ball rides the pointer ray unprojected onto the camera's focal
 *   plane (FocalPlaneCamera below)
 */
import { Vector2, Vector3 } from 'three';
import { OrbitCamera } from '../../core/controls';
import type { Rng } from '../../core/rng';

export const MAX_BALLS = 24;
export const MAX_BEAT_BALLS = 6;
export const BEAT_TTL = 1.6;

/** how far the Lissajous paths may wander from the origin (field domain 1.5) */
const AMP_LIMIT = 0.72;

export type MotionMode = 'lissajous' | 'repel';

interface Lissajous {
  ax: number;
  ay: number;
  az: number;
  fx: number;
  fy: number;
  fz: number;
  px: number;
  py: number;
  pz: number;
}

export class BallChoreography {
  private paths: Lissajous[] = [];
  /** per-ball base-radius jitter multiplier (0.8..1.2) */
  private radiusJitter: number[] = [];
  /** repel-mode integration state */
  private pos: Vector3[] = [];
  private vel: Vector3[] = [];
  private motionTime = 0;
  private readonly anchor = new Vector3();
  private readonly tmp = new Vector3();

  constructor(rng: Rng) {
    this.reseed(rng);
  }

  reseed(rng: Rng): void {
    this.paths = [];
    this.radiusJitter = [];
    this.pos = [];
    this.vel = [];
    for (let i = 0; i < MAX_BALLS; i++) {
      this.paths.push({
        ax: rng.range(0.35, AMP_LIMIT),
        ay: rng.range(0.35, AMP_LIMIT),
        az: rng.range(0.35, AMP_LIMIT),
        fx: rng.range(0.14, 0.42),
        fy: rng.range(0.14, 0.42),
        fz: rng.range(0.14, 0.42),
        px: rng.range(0, Math.PI * 2),
        py: rng.range(0, Math.PI * 2),
        pz: rng.range(0, Math.PI * 2),
      });
      this.radiusJitter.push(rng.range(0.8, 1.2));
      this.pos.push(new Vector3());
      this.vel.push(new Vector3());
    }
    this.motionTime = 0;
    this.syncToAnchors(MAX_BALLS);
  }

  private anchorAt(i: number, out: Vector3): Vector3 {
    const p = this.paths[i] as Lissajous;
    const t = this.motionTime;
    return out.set(
      p.ax * Math.sin(p.fx * t + p.px),
      p.ay * Math.sin(p.fy * t + p.py),
      p.az * Math.sin(p.fz * t + p.pz),
    );
  }

  private syncToAnchors(count: number): void {
    for (let i = 0; i < count; i++) {
      this.anchorAt(i, this.pos[i] as Vector3);
      (this.vel[i] as Vector3).set(0, 0, 0);
    }
  }

  /**
   * Advance the choreography and pack the first `count` balls into `out` as
   * (x, y, z, signedRadius) quads. Returns the number of balls written.
   * `radiusScale` carries the audio bass boost (1 = silent).
   */
  pack(
    dt: number,
    mode: MotionMode,
    count: number,
    speed: number,
    radius: number,
    radiusScale: number,
    carve: boolean,
    out: Float32Array,
  ): number {
    this.motionTime += dt * speed;
    const n = Math.min(count, MAX_BALLS);

    if (mode === 'repel') {
      const kAnchor = 6;
      const damping = Math.exp(-2.2 * dt);
      for (let i = 0; i < n; i++) {
        const p = this.pos[i] as Vector3;
        const v = this.vel[i] as Vector3;
        // spring toward the moving Lissajous anchor
        this.anchorAt(i, this.anchor).sub(p);
        v.addScaledVector(this.anchor, kAnchor * dt);
        // pairwise soft-core repulsion
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          this.tmp.copy(p).sub(this.pos[j] as Vector3);
          const d = this.tmp.length();
          if (d > 1e-4 && d < 0.85) {
            const push = ((0.85 - d) / 0.85) ** 2;
            v.addScaledVector(this.tmp.normalize(), push * 3.2 * dt);
          }
        }
        v.multiplyScalar(damping);
      }
      for (let i = 0; i < n; i++) {
        (this.pos[i] as Vector3).addScaledVector(this.vel[i] as Vector3, dt);
      }
    } else {
      // lissajous mode tracks the anchors exactly; keep repel state warm so
      // switching modes starts from the current shape, not a stale one
      this.syncToAnchors(n);
    }

    for (let i = 0; i < n; i++) {
      const p = this.pos[i] as Vector3;
      const o = i * 4;
      let r = radius * (this.radiusJitter[i] as number) * radiusScale;
      r = Math.min(r, 0.6);
      out[o] = p.x;
      out[o + 1] = p.y;
      out[o + 2] = p.z;
      out[o + 3] = carve && i % 3 === 2 ? -r : r;
    }
    return n;
  }
}

/* -------------------------------- beat balls ----------------------------- */

export interface BeatBall {
  pos: Vector3;
  age: number;
  radius: number;
}

export class BeatBallPool {
  private balls: BeatBall[] = [];

  /** active count */
  get size(): number {
    return this.balls.length;
  }

  spawn(rng: Rng, radius: number): void {
    if (this.balls.length >= MAX_BEAT_BALLS) this.balls.shift();
    const dir = new Vector3(rng.signed(), rng.signed(), rng.signed());
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
    this.balls.push({
      pos: dir.normalize().multiplyScalar(rng.range(0.1, 0.55)),
      age: 0,
      radius,
    });
  }

  /**
   * Advance envelopes and append live beat balls into `out` starting at quad
   * index `start`. Returns the number appended.
   */
  pack(dt: number, start: number, out: Float32Array): number {
    let written = 0;
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i] as BeatBall;
      b.age += dt;
      if (b.age >= BEAT_TTL) {
        this.balls.splice(i, 1);
        continue;
      }
      const env = Math.sin(Math.PI * (b.age / BEAT_TTL));
      const o = (start + written) * 4;
      out[o] = b.pos.x;
      out[o + 1] = b.pos.y;
      out[o + 2] = b.pos.z;
      out[o + 3] = b.radius * env;
      written++;
    }
    return written;
  }

  clear(): void {
    this.balls = [];
  }
}

/* --------------------------- focal-plane pointer ------------------------- */

/** OrbitCamera + unprojection of pointer NDC onto the target's focal plane. */
export class FocalPlaneCamera extends OrbitCamera {
  private readonly ndc3 = new Vector3();
  private readonly planeNormal = new Vector3();
  private readonly origin = new Vector3();

  /**
   * Intersect the pointer ray with the plane through the orbit target,
   * perpendicular to the view direction. Returns false when parallel/behind.
   */
  unprojectToFocalPlane(ndc: Vector2, out: Vector3): boolean {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this.origin.setFromMatrixPosition(cam.matrixWorld);
    this.ndc3.set(ndc.x, ndc.y, 0.5).unproject(cam).sub(this.origin).normalize();
    this.planeNormal.copy(this.target).sub(this.origin).normalize();
    const denom = this.ndc3.dot(this.planeNormal);
    if (Math.abs(denom) < 1e-6) return false;
    const t = this.planeNormal.dot(this.tmpSub(this.target, this.origin)) / denom;
    if (t <= 0) return false;
    out.copy(this.origin).addScaledVector(this.ndc3, t);
    return true;
  }

  private readonly scratch = new Vector3();
  private tmpSub(a: Vector3, b: Vector3): Vector3 {
    return this.scratch.copy(a).sub(b);
  }
}
