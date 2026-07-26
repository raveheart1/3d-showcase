/**
 * PhysicsSim — the Rapier world wrapper for DEMO 6.
 *
 * Stepping: fixed 60 Hz with an accumulator, max 5 substeps per frame (the
 * clamp discards backlog instead of spiraling). Interpolation follows the
 * Gaffer pattern: before every substep each tracked body copies its render
 * state into `prev`; after the substep the fresh physics state is captured
 * into `curr` (only for awake bodies, via forEachActiveRigidBody — sleeping
 * bodies have not moved). Rendering lerps prev -> curr with
 * alpha = accumulator / step, so the render trail is always exactly one
 * step wide regardless of how many substeps ran. Non-interpolated physics
 * judders visibly at 60 Hz; this is the whole point of the scheme.
 *
 * Also here: the kinematic drag anchor (a pointer-driven kinematic body
 * connected to the grabbed point by a critically-damped spring applied as
 * impulses, release velocity from a smoothed pointer delta), contact-force
 * event draining (fracture + debug view), the debug wireframe buffers, and
 * world lifecycle (create / free / recreate per scene switch).
 *
 * The Rapier module itself is loaded once per page (dynamic import in
 * index.ts) and cached — the WASM instance is reused across mounts, only
 * worlds are created and freed.
 */
import { Quaternion, Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';

export type RapierApi = typeof RAPIER;

export const PHYSICS_STEP = 1 / 60;
export const MAX_SUBSTEPS = 5;
const MARK_CAP = 4096;

/** live Rapier worlds — e2e asserts this returns to 1 after remounts */
export let liveWorlds = 0;

interface Tracked {
  body: RAPIER.RigidBody;
  tag: string | null;
  // previous substep state
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  // current physics state
  cx: number;
  cy: number;
  cz: number;
  cqx: number;
  cqy: number;
  cqz: number;
  cqw: number;
}

export interface ContactEventInfo {
  a: RAPIER.Collider;
  b: RAPIER.Collider;
  /** summed contact impulse over the substep, N·s */
  impulse: number;
}

export interface StepHooks {
  /** runs before each substep (drag spring, spawners, …) */
  preStep?: ((h: number) => void) | undefined;
  /** runs after each substep with the drained contact-force events */
  onContacts?: ((events: ContactEventInfo[]) => void) | undefined;
  /** collect contact points + magnitudes for the debug view */
  wantMarks?: boolean;
}

export class PhysicsSim {
  readonly api: RapierApi;
  world: RAPIER.World;
  private queue: RAPIER.EventQueue;
  private tracked = new Map<number, Tracked>();
  private order: Tracked[] = [];
  private eventBuffer: ContactEventInfo[] = [];
  private acc = 0;

  /** interpolation alpha for the current frame, acc / PHYSICS_STEP */
  alpha = 0;
  /** wall-clock ms spent stepping + draining this frame */
  physicsMs = 0;
  /** awake dynamic bodies after the last substep */
  activeCount = 0;
  /** substeps executed in the last step() call */
  stepsLastFrame = 0;

  /** contact marks for the debug view (preallocated, filled when wantMarks) */
  readonly marks = new Float32Array(MARK_CAP * 3);
  readonly markMags = new Float32Array(MARK_CAP);
  markCount = 0;

  // interpolation scratch (no per-frame allocation)
  private tmpPrevQ = new Quaternion();
  private tmpCurrQ = new Quaternion();

  constructor(api: RapierApi, gravityY: number) {
    this.api = api;
    this.world = new api.World({ x: 0, y: gravityY, z: 0 });
    this.world.timestep = PHYSICS_STEP;
    liveWorlds++;
    this.queue = new api.EventQueue(true);
  }

  /* --------------------------- body registration -------------------------- */

  /** Register a rendered body for interpolation; captures its current state. */
  track(body: RAPIER.RigidBody, tag: string | null = null): void {
    const p = body.translation();
    const q = body.rotation();
    const t: Tracked = {
      body,
      tag,
      px: p.x, py: p.y, pz: p.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w,
      cx: p.x, cy: p.y, cz: p.z, cqx: q.x, cqy: q.y, cqz: q.z, cqw: q.w,
    };
    this.tracked.set(body.handle, t);
    this.order.push(t);
  }

  untrack(body: RAPIER.RigidBody): void {
    const t = this.tracked.get(body.handle);
    if (t === undefined) return;
    this.tracked.delete(body.handle);
    const i = this.order.indexOf(t);
    if (i >= 0) this.order.splice(i, 1);
  }

  /** Re-snap prev=curr=current after a teleport (kills interpolation streaks). */
  capture(body: RAPIER.RigidBody): void {
    const t = this.tracked.get(body.handle);
    if (t === undefined) return;
    const p = body.translation();
    const q = body.rotation();
    t.px = p.x; t.py = p.y; t.pz = p.z;
    t.qx = q.x; t.qy = q.y; t.qz = q.z; t.qw = q.w;
    t.cx = p.x; t.cy = p.y; t.cz = p.z;
    t.cqx = q.x; t.cqy = q.y; t.cqz = q.z; t.cqw = q.w;
  }

  /** Interpolated render transform for a tracked body. */
  lerp(body: RAPIER.RigidBody, alpha: number, outPos: Vector3, outQuat: Quaternion): void {
    const t = this.tracked.get(body.handle);
    if (t === undefined) {
      const p = body.translation();
      const q = body.rotation();
      outPos.set(p.x, p.y, p.z);
      outQuat.set(q.x, q.y, q.z, q.w);
      return;
    }
    outPos.set(
      t.px + (t.cx - t.px) * alpha,
      t.py + (t.cy - t.py) * alpha,
      t.pz + (t.cz - t.pz) * alpha,
    );
    this.tmpPrevQ.set(t.qx, t.qy, t.qz, t.qw);
    this.tmpCurrQ.set(t.cqx, t.cqy, t.cqz, t.cqw);
    outQuat.slerpQuaternions(this.tmpPrevQ, this.tmpCurrQ, alpha);
  }

  get trackedCount(): number {
    return this.order.length;
  }

  trackedAt(index: number): RAPIER.RigidBody | null {
    return this.order[index]?.body ?? null;
  }

  /** tag -> registration index, for the debug hook */
  taggedIndices(): Record<string, number> {
    const out: Record<string, number> = {};
    for (let i = 0; i < this.order.length; i++) {
      const t = this.order[i];
      if (t !== undefined && t.tag !== null) out[t.tag] = i;
    }
    return out;
  }

  /* -------------------------------- stepping ------------------------------ */

  step(dt: number, hooks: StepHooks): void {
    const t0 = performance.now();
    this.acc = Math.min(this.acc + dt, MAX_SUBSTEPS * PHYSICS_STEP);
    this.markCount = 0;
    let steps = 0;
    while (this.acc >= PHYSICS_STEP && steps < MAX_SUBSTEPS) {
      this.capturePrev();
      hooks.preStep?.(PHYSICS_STEP);
      this.world.step(this.queue);
      this.acc -= PHYSICS_STEP;
      steps++;
      this.captureCurr();
      if (hooks.onContacts !== undefined || hooks.wantMarks === true) this.drain(hooks);
    }
    this.stepsLastFrame = steps;
    this.alpha = this.acc / PHYSICS_STEP;
    this.physicsMs = performance.now() - t0;
  }

  private capturePrev(): void {
    for (const t of this.order) {
      t.px = t.cx; t.py = t.cy; t.pz = t.cz;
      t.qx = t.cqx; t.qy = t.cqy; t.qz = t.cqz; t.qw = t.cqw;
    }
  }

  private captureCurr(): void {
    let active = 0;
    this.world.forEachActiveRigidBody((body) => {
      if (body.isDynamic()) active++;
      const t = this.tracked.get(body.handle);
      if (t === undefined) return;
      const p = body.translation();
      const q = body.rotation();
      t.cx = p.x; t.cy = p.y; t.cz = p.z;
      t.cqx = q.x; t.cqy = q.y; t.cqz = q.z; t.cqw = q.w;
    });
    this.activeCount = active;
  }

  private drain(hooks: StepHooks): void {
    this.eventBuffer.length = 0;
    this.queue.drainContactForceEvents((e) => {
      const a = this.world.getCollider(e.collider1());
      const b = this.world.getCollider(e.collider2());
      if (a === undefined || b === undefined) return;
      const impulse = e.totalForceMagnitude() * PHYSICS_STEP;
      this.eventBuffer.push({ a, b, impulse });
      if (hooks.wantMarks === true) this.addMarks(a, b, impulse);
    });
    if (hooks.onContacts !== undefined && this.eventBuffer.length > 0) {
      hooks.onContacts(this.eventBuffer);
    }
  }

  private addMarks(a: RAPIER.Collider, b: RAPIER.Collider, impulse: number): void {
    this.world.contactPair(a, b, (manifold) => {
      const n = manifold.numSolverContacts();
      for (let i = 0; i < n && this.markCount < MARK_CAP; i++) {
        const p = manifold.solverContactPoint(i);
        if (p === null) continue;
        const o = this.markCount * 3;
        this.marks[o] = p.x;
        this.marks[o + 1] = p.y;
        this.marks[o + 2] = p.z;
        this.markMags[this.markCount] = impulse;
        this.markCount++;
      }
    });
  }

  /* ------------------------------ picking etc ----------------------------- */

  /** First dynamic body along the ray, or null. */
  castPick(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist = 200,
  ): { body: RAPIER.RigidBody; x: number; y: number; z: number } | null {
    const ray = new this.api.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
    const hit = this.world.castRay(
      ray, maxDist, true,
      undefined, undefined, undefined, undefined,
      (collider) => {
        const parent = collider.parent();
        return parent !== null && parent.isDynamic();
      },
    );
    if (hit === null) return null;
    const body = hit.collider.parent();
    if (body === null) return null;
    const toi = hit.timeOfImpact;
    return { body, x: ox + dx * toi, y: oy + dy * toi, z: oz + dz * toi };
  }

  wakeAll(): void {
    this.world.forEachRigidBody((body) => {
      if (body.isDynamic()) body.wakeUp();
    });
  }

  /* ------------------------------ lifecycle ------------------------------- */

  /** Free the world and start fresh (scene switch / reset / quality change). */
  resetWorld(gravityY: number): void {
    this.world.free();
    liveWorlds--;
    this.world = new this.api.World({ x: 0, y: gravityY, z: 0 });
    this.world.timestep = PHYSICS_STEP;
    liveWorlds++;
    this.tracked.clear();
    this.order.length = 0;
    this.eventBuffer.length = 0;
    this.acc = 0;
    this.alpha = 0;
    this.activeCount = 0;
    this.markCount = 0;
  }

  free(): void {
    this.world.free();
    liveWorlds--;
    this.queue.free();
    this.tracked.clear();
    this.order.length = 0;
  }
}

/* ------------------------------- drag anchor ------------------------------ */

export interface DragHooks {
  /** per frame while held — band/arc rendering hooks live in the scene */
  onUpdate?: ((anchorX: number, anchorY: number, anchorZ: number) => void) | undefined;
  /** on release: return a velocity override (slingshot) or null for pointer velocity */
  onRelease?: ((smoothVel: Vector3) => { x: number; y: number; z: number } | null) | undefined;
}

const SPRING_K = 90; // 1/s² — stiffness per unit mass
const SPRING_C = 18; // 1/s — ~critically damped
const MAX_STRETCH = 2.6;
const MAX_ACCEL = 420;
const RELEASE_GAIN = 1.15;
const MAX_RELEASE_SPEED = 42;

/**
 * Pointer drag: a kinematic anchor body is moved on the drag plane; a
 * critically-damped spring (impulses at the grab point, so the body torques
 * naturally) pulls the grabbed body toward it. Release imparts the smoothed
 * pointer velocity as an impulse. Picking wakes sleeping bodies.
 */
export class DragController {
  private sim: PhysicsSim;
  private anchor: RAPIER.RigidBody | null = null;
  private body: RAPIER.RigidBody | null = null;
  private hooks: DragHooks = {};
  private localGrab = new Vector3();
  private target = new Vector3();
  private prevTarget = new Vector3();
  private smoothVel = new Vector3();
  private prevDamping = 0;
  active = false;

  // scratch
  private tmpQ = new Quaternion();
  private tmpV = new Vector3();
  private tmpV2 = new Vector3();
  private tmpV3 = new Vector3();

  constructor(sim: PhysicsSim) {
    this.sim = sim;
  }

  attach(
    body: RAPIER.RigidBody,
    px: number, py: number, pz: number,
    hooks: DragHooks,
  ): void {
    if (this.active) this.detach();
    const api = this.sim.api;
    body.wakeUp();
    this.body = body;
    this.prevDamping = body.angularDamping();
    body.setAngularDamping(Math.max(this.prevDamping, 2.5));

    // grab point in body-local coordinates
    const t = body.translation();
    const q = body.rotation();
    this.tmpQ.set(q.x, q.y, q.z, q.w).invert();
    this.localGrab.set(px - t.x, py - t.y, pz - t.z).applyQuaternion(this.tmpQ);

    this.anchor = this.sim.world.createRigidBody(
      api.RigidBodyDesc.kinematicPositionBased().setTranslation(px, py, pz),
    );
    this.target.set(px, py, pz);
    this.prevTarget.copy(this.target);
    this.smoothVel.set(0, 0, 0);
    this.hooks = hooks;
    this.active = true;
  }

  setTarget(x: number, y: number, z: number): void {
    this.target.set(x, y, z);
  }

  get targetPos(): Vector3 {
    return this.target;
  }

  get grabbedBody(): RAPIER.RigidBody | null {
    return this.body;
  }

  /** world-space grab point of the current drag */
  private grabWorld(out: Vector3): Vector3 {
    const body = this.body;
    if (body === null) return out.set(0, 0, 0);
    const t = body.translation();
    const q = body.rotation();
    this.tmpQ.set(q.x, q.y, q.z, q.w);
    return out.copy(this.localGrab).applyQuaternion(this.tmpQ).add(
      this.tmpV3.set(t.x, t.y, t.z),
    );
  }

  /** once per frame, before sim.step: smoothing + kinematic target */
  updateFrame(dt: number): void {
    if (!this.active) return;
    if (dt > 1e-6) {
      const k = 0.3;
      this.smoothVel.x += ((this.target.x - this.prevTarget.x) / dt - this.smoothVel.x) * k;
      this.smoothVel.y += ((this.target.y - this.prevTarget.y) / dt - this.smoothVel.y) * k;
      this.smoothVel.z += ((this.target.z - this.prevTarget.z) / dt - this.smoothVel.z) * k;
    }
    this.prevTarget.copy(this.target);
    this.anchor?.setNextKinematicTranslation({ x: this.target.x, y: this.target.y, z: this.target.z });
    this.hooks.onUpdate?.(this.target.x, this.target.y, this.target.z);
  }

  /** every substep, before world.step: the spring impulse */
  applySpring(h: number): void {
    const body = this.body;
    if (!this.active || body === null || this.anchor === null) return;
    const grab = this.grabWorld(this.tmpV);
    const stretch = this.tmpV2.copy(this.target).sub(grab);
    const len = stretch.length();
    if (len > MAX_STRETCH) stretch.multiplyScalar(MAX_STRETCH / len);
    const v = body.linvel();
    const ax = SPRING_K * stretch.x - SPRING_C * v.x;
    const ay = SPRING_K * stretch.y - SPRING_C * v.y;
    const az = SPRING_K * stretch.z - SPRING_C * v.z;
    const amag = Math.hypot(ax, ay, az);
    const scale = amag > MAX_ACCEL ? MAX_ACCEL / amag : 1;
    const m = body.mass();
    body.applyImpulseAtPoint(
      { x: ax * scale * m * h, y: ay * scale * m * h, z: az * scale * m * h },
      { x: grab.x, y: grab.y, z: grab.z },
      true,
    );
  }

  /** release with the scene override or the smoothed pointer velocity */
  release(): void {
    const body = this.body;
    if (!this.active || body === null) return;
    const override = this.hooks.onRelease?.(this.smoothVel) ?? null;
    const m = body.mass();
    if (override !== null) {
      // scene-scripted launch (slingshot): straight velocity at the center
      body.applyImpulse(
        { x: override.x * m, y: override.y * m, z: override.z * m },
        true,
      );
    } else {
      const grab = this.grabWorld(this.tmpV);
      const v = this.smoothVel.length();
      const scale = v > MAX_RELEASE_SPEED ? MAX_RELEASE_SPEED / v : 1;
      if (v > 0.02) {
        body.applyImpulseAtPoint(
          {
            x: this.smoothVel.x * scale * RELEASE_GAIN * m,
            y: this.smoothVel.y * scale * RELEASE_GAIN * m,
            z: this.smoothVel.z * scale * RELEASE_GAIN * m,
          },
          { x: grab.x, y: grab.y, z: grab.z },
          true,
        );
      }
    }
    this.detach();
  }

  /** detach without imparting velocity (scene switch / dispose) */
  detach(): void {
    if (this.body !== null) this.body.setAngularDamping(this.prevDamping);
    if (this.anchor !== null) this.sim.world.removeRigidBody(this.anchor);
    this.anchor = null;
    this.body = null;
    this.hooks = {};
    this.active = false;
  }
}
