/**
 * First-person player: pointer-lock look, WASD + jump/sneak/fly, and swept
 * AABB collision against the voxel grid.
 *
 * Collision is resolved ONE AXIS AT A TIME (X, then Y, then Z) against the
 * block AABBs overlapping the swept bounds, sub-stepping when the per-frame
 * displacement exceeds 0.4 blocks. Walking off a ledge keeps a 100 ms coyote
 * window where jumping still works; bumping a one-block ledge while grounded
 * steps up without a jump. Water swaps gravity for buoyant sink + swim-up.
 */
import { Vector3 } from 'three';

export interface PlayerWorld {
  isSolid(x: number, y: number, z: number): boolean;
  isLiquid(x: number, y: number, z: number): boolean;
}

export interface PlayerOptions {
  canvas: HTMLElement;
  signal: AbortSignal;
  world: PlayerWorld;
  /** fired on double-tap space (fly toggle) etc.; purely cosmetic hook */
  onLockChange?(locked: boolean): void;
}

const HALF = 0.3; // half width/depth (0.6 × 1.8 × 0.6 box)
const HEIGHT = 1.8;
const EYE = 1.62;
const EYE_SNEAK = 1.5;
const WALK_SPEED = 4.3;
const SNEAK_SPEED = 1.8;
const FLY_SPEED = 10;
const SWIM_SPEED = 3.2;
const GRAVITY = 24;
const WATER_GRAVITY = 5;
const JUMP_VEL = 8.4;
const MAX_FALL = 40;
const COYOTE_MS = 100;
const STEP_HEIGHT = 1.05;
const SUBSTEP_MAX = 0.4;
const EPS = 1e-4;
const LOOK_SENS = 0.0022;

/** keys the demo owns while the pointer is locked (shell never sees them) */
const GAME_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
]);

export class Player {
  readonly pos = new Vector3(); // feet center
  readonly vel = new Vector3();
  yaw = 0;
  pitch = 0;
  fly = false;
  onGround = false;
  sneaking = false;
  inWater = false;
  locked = false;

  private readonly keys = new Set<string>();
  private readonly world: PlayerWorld;
  private lastGroundMs = -1000;
  private lastSpaceMs = -1000;
  /** hotbar digit pressed while locked (1..9), consumed by the demo */
  digitPressed = -1;

  constructor(opts: PlayerOptions) {
    this.world = opts.world;
    const { canvas, signal } = opts;

    canvas.addEventListener(
      'pointerdown',
      () => {
        if (this.locked) return;
        try {
          const p = canvas.requestPointerLock() as unknown;
          if (p instanceof Promise) p.catch(() => {});
        } catch {
          /* headless / denied — the debug camera hooks still work */
        }
      },
      { signal },
    );
    document.addEventListener(
      'pointerlockchange',
      () => {
        this.locked = document.pointerLockElement === canvas;
        if (!this.locked) this.keys.clear();
        opts.onLockChange?.(this.locked);
      },
      { signal },
    );
    document.addEventListener(
      'mousemove',
      (e) => {
        if (!this.locked) return;
        this.yaw -= e.movementX * LOOK_SENS;
        this.pitch = Math.max(
          -Math.PI / 2 + 0.001,
          Math.min(Math.PI / 2 - 0.001, this.pitch - e.movementY * LOOK_SENS),
        );
      },
      { signal },
    );

    // capture phase + stopImmediatePropagation: while locked, game keys must
    // not reach the shell bindings ('s' = screenshot, digits = demo switch)
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.locked) return;
        if (!GAME_CODES.has(e.code)) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === 'Space') {
          const now = performance.now();
          if (now - this.lastSpaceMs < 300) {
            this.fly = !this.fly;
            this.vel.y = 0;
            this.lastSpaceMs = -1000;
          } else {
            this.lastSpaceMs = now;
          }
        }
        if (e.code.startsWith('Digit')) {
          this.digitPressed = Number(e.code.slice(5));
        }
        this.keys.add(e.code);
      },
      { signal, capture: true },
    );
    window.addEventListener(
      'keyup',
      (e) => {
        this.keys.delete(e.code);
      },
      { signal, capture: true },
    );
    window.addEventListener(
      'blur',
      () => {
        this.keys.clear();
      },
      { signal },
    );
  }

  eyeHeight(): number {
    return this.sneaking && !this.fly ? EYE_SNEAK : EYE;
  }

  eyePos(out: Vector3): Vector3 {
    return out.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z);
  }

  /** camera-space forward on the ground plane + pitch, from yaw/pitch */
  lookDir(out: Vector3): Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  update(dt: number, nowMs: number): void {
    const k = this.keys;
    this.sneaking = !this.fly && (k.has('ShiftLeft') || k.has('ShiftRight'));

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    let wx = 0;
    let wz = 0;
    if (k.has('KeyW')) {
      wx += -sin;
      wz += -cos;
    }
    if (k.has('KeyS')) {
      wx += sin;
      wz += cos;
    }
    if (k.has('KeyA')) {
      wx += -cos;
      wz += sin;
    }
    if (k.has('KeyD')) {
      wx += cos;
      wz += -sin;
    }
    const wl = Math.hypot(wx, wz);
    if (wl > 0) {
      wx /= wl;
      wz /= wl;
    }

    const feetLiquid = this.world.isLiquid(
      Math.floor(this.pos.x),
      Math.floor(this.pos.y + 0.4),
      Math.floor(this.pos.z),
    );
    this.inWater = feetLiquid;

    if (this.fly) {
      const speed = FLY_SPEED;
      this.vel.x = wx * speed;
      this.vel.z = wz * speed;
      this.vel.y = (k.has('Space') ? speed : 0) - (this.sneaking || k.has('ShiftLeft') || k.has('ShiftRight') ? speed : 0);
      this.moveCollide(dt, nowMs);
      this.onGround = false;
      return;
    }

    const speed = this.sneaking ? SNEAK_SPEED : feetLiquid ? SWIM_SPEED : WALK_SPEED;
    this.vel.x = wx * speed;
    this.vel.z = wz * speed;

    if (feetLiquid) {
      this.vel.y -= WATER_GRAVITY * dt;
      this.vel.y = Math.max(this.vel.y, -3);
      if (k.has('Space')) this.vel.y = 3.4;
    } else {
      this.vel.y -= GRAVITY * dt;
      this.vel.y = Math.max(this.vel.y, -MAX_FALL);
      const grounded = this.onGround || nowMs - this.lastGroundMs <= COYOTE_MS;
      if (k.has('Space') && grounded) {
        this.vel.y = JUMP_VEL;
        this.onGround = false;
        this.lastGroundMs = -1000;
      }
    }

    this.moveCollide(dt, nowMs);
  }

  /* ---------------------------- swept AABB ------------------------------ */

  private moveCollide(dt: number, nowMs: number): void {
    const dx = this.vel.x * dt;
    const dy = this.vel.y * dt;
    const dz = this.vel.z * dt;
    const steps = Math.max(
      1,
      Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / SUBSTEP_MAX),
    );
    let wasGrounded = this.onGround;
    this.onGround = false;
    for (let i = 0; i < steps; i++) {
      this.moveAxis(0, dx / steps, wasGrounded, nowMs);
      this.moveAxis(1, dy / steps, wasGrounded, nowMs);
      this.moveAxis(2, dz / steps, wasGrounded, nowMs);
      wasGrounded = this.onGround;
    }
    if (this.onGround) this.lastGroundMs = nowMs;
  }

  private moveAxis(axis: 0 | 1 | 2, amount: number, wasGrounded: boolean, nowMs: number): void {
    if (amount === 0) return;
    const before = this.pos.clone();
    this.pos.setComponent(axis, this.pos.getComponent(axis) + amount);
    const hit = this.clampAxis(axis, amount);
    if (!hit || axis === 1 || this.fly) return;

    // horizontal hit while grounded: try stepping up a one-block ledge
    if (!(wasGrounded || nowMs - this.lastGroundMs <= COYOTE_MS)) return;
    this.pos.copy(before);
    this.pos.y += STEP_HEIGHT;
    if (this.collides()) {
      this.pos.copy(before);
      return;
    }
    this.pos.setComponent(axis, this.pos.getComponent(axis) + amount);
    if (this.collides()) {
      this.pos.copy(before);
      this.pos.setComponent(axis, this.pos.getComponent(axis) + amount);
      this.clampAxis(axis, amount);
      return;
    }
    // land back down on the ledge top
    this.pos.y -= STEP_HEIGHT;
    for (let i = 0; i < 12 && this.collides(); i++) this.pos.y += STEP_HEIGHT / 12;
    if (this.collides()) {
      this.pos.copy(before);
      this.pos.setComponent(axis, this.pos.getComponent(axis) + amount);
      this.clampAxis(axis, amount);
      return;
    }
    this.onGround = true;
  }

  /** resolve overlaps along one axis after a move; true if anything clamped */
  private clampAxis(axis: 0 | 1 | 2, amount: number): boolean {
    const box = this.aabb();
    const x0 = Math.floor(box.min.x);
    const y0 = Math.floor(box.min.y);
    const z0 = Math.floor(box.min.z);
    const x1 = Math.floor(box.max.x);
    const y1 = Math.floor(box.max.y);
    const z1 = Math.floor(box.max.z);
    // tightest clamp over every overlapped solid block
    let clamp = Number.NaN;
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        for (let bx = x0; bx <= x1; bx++) {
          if (!this.world.isSolid(bx, by, bz)) continue;
          const c =
            axis === 0
              ? amount > 0
                ? bx - HALF - EPS
                : bx + 1 + HALF + EPS
              : axis === 1
                ? amount > 0
                  ? by - HEIGHT - EPS
                  : by + 1 + EPS
                : amount > 0
                  ? bz - HALF - EPS
                  : bz + 1 + HALF + EPS;
          clamp = Number.isNaN(clamp) ? c : amount > 0 ? Math.min(clamp, c) : Math.max(clamp, c);
        }
      }
    }
    if (Number.isNaN(clamp)) return false;
    if (axis === 0) {
      this.pos.x = clamp;
      this.vel.x = 0;
    } else if (axis === 1) {
      this.pos.y = clamp;
      if (amount < 0) this.onGround = true;
      this.vel.y = 0;
    } else {
      this.pos.z = clamp;
      this.vel.z = 0;
    }
    return true;
  }

  private aabb(): { min: Vector3; max: Vector3 } {
    return {
      min: new Vector3(this.pos.x - HALF, this.pos.y, this.pos.z - HALF),
      max: new Vector3(this.pos.x + HALF, this.pos.y + HEIGHT, this.pos.z + HALF),
    };
  }

  private collides(): boolean {
    const box = this.aabb();
    const x0 = Math.floor(box.min.x);
    const y0 = Math.floor(box.min.y);
    const z0 = Math.floor(box.min.z);
    const x1 = Math.floor(box.max.x);
    const y1 = Math.floor(box.max.y);
    const z1 = Math.floor(box.max.z);
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        for (let bx = x0; bx <= x1; bx++) {
          if (this.world.isSolid(bx, by, bz)) return true;
        }
      }
    }
    return false;
  }
}
