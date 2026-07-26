/**
 * DEMO 5 flight model — renderer-independent 6-DOF aerodynamics in pure
 * TypeScript (no three.js). The demo, the unit tests and the e2e debug hook
 * all drive exactly this code.
 *
 * Conventions
 *   world: +x east, +y up, +z south-ish (any horizontal heading works)
 *   body:  +x right wing, +y up, +z nose-forward
 *   orientation is ALWAYS a quaternion (body -> world); Euler angles are
 *   derived for HUD display only — no gimbal lock in the state.
 *
 * Per fixed step (intended 240 Hz, semi-implicit Euler):
 *   v_body  = q⁻¹ ⊗ v_world
 *   α       = atan2(−v_body.y, v_body.z)     β = atan2(v_body.x, v_body.z)
 *   ρ(h)    = 1.225 · exp(−h/8500)           q = ½ρ|v|²
 *   Cl      = Cl0 + 2πα  for |α| ≤ αstall, decaying smoothly toward
 *             0.6·Cl(αstall) beyond it (real stall + recovery)
 *   Cd      = Cd0 + Cl²/(π·AR·e),  AR = 6, e = 0.8
 *   forces: lift along body-up, drag opposing v, thrust along body-forward,
 *           weight −y in world
 *   torques (body, all ∝ q → mushy when slow, stiff when fast):
 *             elevator/aileron/rudder, angular damping, weathervane terms
 *             yawing/pitching the nose into the relative wind
 *
 * Integration is semi-implicit (ω then q, v then p) with the quaternion
 * advanced by exact axis-angle composition — the norm stays at 1 without
 * renormalization (verified to <1e-6 over 1e5 steps in
 * tests/flight-model.test.ts).
 */

export const GRAVITY = 9.80665;
export const RHO0 = 1.225; // sea-level air density kg/m³
export const SCALE_HEIGHT = 8500; // m
export const CL0 = 0.25; // cambered section zero-alpha lift
export const ASPECT_RATIO = 6;
export const OSWALD = 0.8;
export const CL_ALPHA = 2 * Math.PI; // thin-airfoil lift slope, per radian

/** stall curve: past the break, Cl decays smoothly toward POST_STALL·peak */
const POST_STALL = 0.6;

/* ------------------------------- tunables ------------------------------- */
/* per-axis aerodynamic moment gains — torque = q · authority · gain · input */
const G_ELEVATOR = 30;
const G_AILERON = 25;
const G_RUDDER = 20;
const G_WV_ALPHA = 45; // longitudinal static stability (weathervane into wind)
const G_WV_BETA = 30; // directional static stability
const D_PITCH = 14;
const D_YAW = 16;
const D_ROLL = 9;
/** reference inertia (kg·m²) at 1200 kg: pitch / yaw / roll */
const I_PITCH = 900;
const I_YAW = 1400;
const I_ROLL = 500;

export interface AircraftConfig {
  mass: number; // kg
  wingArea: number; // m²
  maxThrust: number; // N
  cd0: number;
  stallAngle: number; // radians
  controlAuthority: number; // dimensionless multiplier
}

export interface ControlInput {
  elevator: number; // -1..1, positive = pull (nose up)
  aileron: number; // -1..1, positive = roll right
  rudder: number; // -1..1, positive = yaw right
  throttle: number; // 0..1
}

export interface FlightState {
  // position (world) and velocity (world)
  px: number; py: number; pz: number;
  vx: number; vy: number; vz: number;
  // orientation quaternion (body -> world)
  qx: number; qy: number; qz: number; qw: number;
  // angular velocity (body frame) — pitch / yaw / roll rates
  ox: number; oy: number; oz: number;
  // derived quantities, refreshed every step for HUD/demo use
  alpha: number; // rad
  beta: number; // rad
  airspeed: number; // m/s
  dynPressure: number; // Pa
  loadFactor: number; // 1 = straight and level
  stalled: boolean;
}

export interface TrimSolution {
  alpha: number; // rad — pitch attitude above the flight path
  throttle: number; // 0..1
  elevator: number; // -1..1
  airspeed: number; // m/s (echo of the request)
}

/** exponential atmosphere */
export function airDensity(altitude: number): number {
  return RHO0 * Math.exp(-altitude / SCALE_HEIGHT);
}

/** lift coefficient: linear up to the stall break, smooth decay past it */
export function liftCoefficient(alpha: number, stallAngle: number): number {
  const aa = Math.abs(alpha);
  if (aa <= stallAngle) return CL0 + CL_ALPHA * alpha;
  const peak = CL0 + CL_ALPHA * stallAngle;
  const over = (aa - stallAngle) / stallAngle; // 0 at the break
  // 1 -> POST_STALL smoothly; exp keeps the junction kink shallow and the
  // recovery path identical (no hysteresis — fly back under αstall and the
  // wing reattaches instantly)
  const decayed = peak * (POST_STALL + (1 - POST_STALL) * Math.exp(-3 * over * over));
  return Math.sign(alpha) * decayed;
}

export function dragCoefficient(cl: number, cd0: number): number {
  return cd0 + (cl * cl) / (Math.PI * ASPECT_RATIO * OSWALD);
}

export function createState(): FlightState {
  return {
    px: 0, py: 0, pz: 0,
    vx: 0, vy: 0, vz: 0,
    qx: 0, qy: 0, qz: 0, qw: 1,
    ox: 0, oy: 0, oz: 0,
    alpha: 0, beta: 0, airspeed: 0, dynPressure: 0, loadFactor: 1, stalled: false,
  };
}

export function copyState(dst: FlightState, src: FlightState): void {
  dst.px = src.px; dst.py = src.py; dst.pz = src.pz;
  dst.vx = src.vx; dst.vy = src.vy; dst.vz = src.vz;
  dst.qx = src.qx; dst.qy = src.qy; dst.qz = src.qz; dst.qw = src.qw;
  dst.ox = src.ox; dst.oy = src.oy; dst.oz = src.oz;
  dst.alpha = src.alpha; dst.beta = src.beta;
  dst.airspeed = src.airspeed; dst.dynPressure = src.dynPressure;
  dst.loadFactor = src.loadFactor; dst.stalled = src.stalled;
}

export function quatNorm(s: FlightState): number {
  return Math.hypot(s.qx, s.qy, s.qz, s.qw);
}

/**
 * Continuous-time trim guess: level flight at `speed`, solving
 *   vertical:  L·cosα + T·sinα = W
 *   forward:   T·cosα = D + L·sinα
 *   pitch:     −G_ELEVATOR·e + G_WV_ALPHA·α = 0
 * by fixed-point iteration. Returns null when the requested speed needs more
 * than 95% of Cl(max) — below that the wing can't hold level flight.
 */
export function trimGuess(
  cfg: AircraftConfig,
  speed: number,
  altitude: number,
): TrimSolution | null {
  const q = 0.5 * airDensity(altitude) * speed * speed;
  const qS = q * cfg.wingArea;
  const W = cfg.mass * GRAVITY;
  const clMax = CL0 + CL_ALPHA * cfg.stallAngle;
  let alpha = 0;
  let thrust = 0;
  for (let i = 0; i < 8; i++) {
    const clReq = (W - thrust * Math.sin(alpha)) / qS;
    if (clReq > 0.95 * clMax) return null;
    alpha = (clReq - CL0) / CL_ALPHA;
    const cl = CL0 + CL_ALPHA * alpha;
    const cd = dragCoefficient(cl, cfg.cd0);
    thrust = (qS * (cd + cl * Math.sin(alpha))) / Math.cos(alpha);
  }
  if (thrust < 0 || thrust > cfg.maxThrust) return null;
  const elevator = (G_WV_ALPHA / G_ELEVATOR) * alpha;
  if (Math.abs(elevator) > 1) return null;
  return { alpha, throttle: thrust / cfg.maxThrust, elevator, airspeed: speed };
}

/**
 * One raw step of the discrete map with an explicit control input — exposed
 * so solveTrim can Newton-polish against the EXACT map the integrator runs
 * (a fixed point of the discrete dynamics, not just the continuous one).
 */
function rawStep(
  s: FlightState,
  ctrl: ControlInput,
  cfg: AircraftConfig,
  dt: number,
): void {
  // --- velocity into body frame (conjugate-rotate by q)
  const bw = quatConjugateRotate(s.qx, s.qy, s.qz, s.qw, s.vx, s.vy, s.vz);
  const speed = Math.hypot(s.vx, s.vy, s.vz);
  let alpha = 0;
  let beta = 0;
  if (speed > 1e-6) {
    alpha = Math.atan2(-bw.y, bw.z);
    beta = Math.atan2(bw.x, bw.z);
  }
  const q = 0.5 * airDensity(s.py) * speed * speed;
  const qA = q * cfg.controlAuthority;

  // --- aerodynamic coefficients
  const cl = liftCoefficient(alpha, cfg.stallAngle);
  const cd = dragCoefficient(cl, cfg.cd0);

  // --- forces in world space
  const up = quatRotate(s.qx, s.qy, s.qz, s.qw, 0, 1, 0);
  const fwd = quatRotate(s.qx, s.qy, s.qz, s.qw, 0, 0, 1);
  const lift = q * cfg.wingArea * cl;
  const drag = q * cfg.wingArea * cd;
  const thrust = ctrl.throttle * cfg.maxThrust;
  let fx = up.x * lift + fwd.x * thrust;
  let fy = up.y * lift + fwd.y * thrust;
  let fz = up.z * lift + fwd.z * thrust;
  if (speed > 1e-6) {
    fx -= (drag * s.vx) / speed;
    fy -= (drag * s.vy) / speed;
    fz -= (drag * s.vz) / speed;
  }
  fy -= cfg.mass * GRAVITY;

  // --- moments in body frame (all ∝ q: mushy slow, stiff fast)
  const tx =
    qA * (-G_ELEVATOR * ctrl.elevator + G_WV_ALPHA * alpha) - q * D_PITCH * s.ox;
  const ty = qA * (G_RUDDER * ctrl.rudder + G_WV_BETA * beta) - q * D_YAW * s.oy;
  const tz = -qA * G_AILERON * ctrl.aileron - q * D_ROLL * s.oz;

  // --- rotational dynamics, diagonal inertia scaled with mass
  const mi = cfg.mass / 1200;
  const ix = I_PITCH * mi;
  const iy = I_YAW * mi;
  const iz = I_ROLL * mi;
  const gx = s.oy * s.oz * (iz - iy);
  const gy = s.oz * s.ox * (ix - iz);
  const gz = s.ox * s.oy * (iy - ix);
  s.ox += ((tx - gx) / ix) * dt;
  s.oy += ((ty - gy) / iy) * dt;
  s.oz += ((tz - gz) / iz) * dt;

  // --- quaternion: exact axis-angle step in the body frame, q' = q ⊗ dq
  const w = Math.hypot(s.ox, s.oy, s.oz);
  if (w > 1e-12) {
    const half = 0.5 * w * dt;
    const k = Math.sin(half) / w;
    const dqx = s.ox * k;
    const dqy = s.oy * k;
    const dqz = s.oz * k;
    const dqw = Math.cos(half);
    quatMultiplyInPlace(s, dqx, dqy, dqz, dqw);
  }

  // --- linear dynamics (semi-implicit: a from F, then v, then p)
  const inv = dt / cfg.mass;
  s.vx += fx * inv;
  s.vy += fy * inv;
  s.vz += fz * inv;
  s.px += s.vx * dt;
  s.py += s.vy * dt;
  s.pz += s.vz * dt;

  // --- derived readouts
  s.alpha = alpha;
  s.beta = beta;
  s.airspeed = speed;
  s.dynPressure = q;
  // normal load factor: aero force (total minus weight) projected on body-up,
  // in units of weight — 1 in straight-and-level flight
  const aeroY = fy + cfg.mass * GRAVITY;
  s.loadFactor = (up.x * fx + up.y * aeroY + up.z * fz) / (cfg.mass * GRAVITY);
  s.stalled = Math.abs(alpha) > cfg.stallAngle && speed > 5;
}

export class FlightModel {
  readonly config: AircraftConfig;
  readonly state: FlightState = createState();

  constructor(config: AircraftConfig) {
    this.config = config;
  }

  /** advance one fixed step (call from a 240 Hz accumulator) */
  step(ctrl: ControlInput, dt: number): void {
    rawStep(this.state, ctrl, this.config, dt);
  }

  /**
   * Place the aircraft at a position/heading in trimmed level flight.
   * heading: radians about +y, 0 = +z, positive turns the nose toward +x.
   * Returns false when the requested speed is below the wing.
   */
  setTrimmedFlight(
    x: number,
    y: number,
    z: number,
    heading: number,
    speed: number,
  ): boolean {
    const trim = solveTrim(this.config, speed, y);
    if (trim === null) return false;
    const s = this.state;
    s.px = x; s.py = y; s.pz = z;
    // velocity: horizontal, along the heading
    s.vx = Math.sin(heading) * speed;
    s.vy = 0;
    s.vz = Math.cos(heading) * speed;
    // orientation: yaw(heading) then nose-up by α about body x.
    // nose-up = negative rotation about +x (see module header).
    const hy = quatFromAxisAngle(0, 1, 0, heading);
    const hp = quatFromAxisAngle(1, 0, 0, -trim.alpha);
    const q = quatMultiply(hy, hp);
    s.qx = q.x; s.qy = q.y; s.qz = q.z; s.qw = q.w;
    s.ox = 0; s.oy = 0; s.oz = 0;
    s.alpha = trim.alpha;
    s.beta = 0;
    s.airspeed = speed;
    s.dynPressure = 0.5 * airDensity(y) * speed * speed;
    s.loadFactor = 1;
    s.stalled = false;
    this.trimElevator = trim.elevator;
    this.trimThrottle = trim.throttle;
    return true;
  }

  /** elevator/throttle values from the last setTrimmedFlight — the demo
   *  seeds its control state from these so respawn hands off cleanly */
  trimElevator = 0;
  trimThrottle = 0.25;
}

/**
 * Newton-polish trimGuess against the discrete 240 Hz map: find (α, throttle,
 * elevator) such that one step leaves vertical velocity, pitch rate and total
 * airspeed unchanged. This kills the O(dt) equilibrium shift of the
 * semi-implicit integrator — the trimmed aircraft then holds altitude to
 * centimeters over a minute of open-loop flight.
 */
export function solveTrim(
  cfg: AircraftConfig,
  speed: number,
  altitude: number,
): TrimSolution | null {
  const guess = trimGuess(cfg, speed, altitude);
  if (guess === null) return null;

  const DT = 1 / 240;
  // state vector for the solve: [alpha, throttle, elevator]
  const u = [guess.alpha, guess.throttle, guess.elevator];

  const residuals = (v: readonly number[]): [number, number, number] => {
    const a = v[0] as number;
    const s = createState();
    s.py = altitude;
    // level flight path: velocity horizontal along +z, attitude nose-up by α
    s.vz = speed;
    const hp = quatFromAxisAngle(1, 0, 0, -a);
    s.qx = hp.x; s.qy = hp.y; s.qz = hp.z; s.qw = hp.w;
    const vy0 = s.vy;
    const sp0 = Math.hypot(s.vx, s.vy, s.vz);
    rawStep(
      s,
      { elevator: v[2] as number, aileron: 0, rudder: 0, throttle: v[1] as number },
      cfg,
      DT,
    );
    return [s.vy - vy0, s.ox, Math.hypot(s.vx, s.vy, s.vz) - sp0];
  };

  for (let iter = 0; iter < 12; iter++) {
    const r = residuals(u);
    const err = Math.max(Math.abs(r[0]), Math.abs(r[1]), Math.abs(r[2]));
    if (err < 1e-9) break;
    // finite-difference Jacobian
    const J: number[][] = [];
    const EPS = [1e-7, 1e-7, 1e-7];
    for (let c = 0; c < 3; c++) {
      const vp = [u[0] as number, u[1] as number, u[2] as number];
      vp[c] = (vp[c] as number) + (EPS[c] as number);
      const rp = residuals(vp);
      J.push([
        (rp[0] - r[0]) / (EPS[c] as number),
        (rp[1] - r[1]) / (EPS[c] as number),
        (rp[2] - r[2]) / (EPS[c] as number),
      ]);
    }
    // solve J·du = r (3x3 Gaussian elimination)
    const du = solve3(J, r);
    if (du === null) break;
    for (let c = 0; c < 3; c++) (u[c] as number) -= du[c] as number;
    u[1] = Math.min(1, Math.max(0, u[1] as number));
  }

  const alpha = u[0] as number;
  const throttle = u[1] as number;
  const elevator = u[2] as number;
  if (Math.abs(alpha) > cfg.stallAngle * 0.95) return null;
  return { alpha, throttle, elevator, airspeed: speed };
}

/** solve J·x = r with J stored as COLUMNS (J[c][row]); partial pivoting */
function solve3(J: readonly (readonly number[])[], r: readonly number[]): number[] | null {
  // build row-major augmented matrix
  const m = [
    [J[0]![0]!, J[1]![0]!, J[2]![0]!, r[0]],
    [J[0]![1]!, J[1]![1]!, J[2]![1]!, r[1]],
    [J[0]![2]!, J[1]![2]!, J[2]![2]!, r[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[piv]![col]!)) piv = row;
    }
    if (Math.abs(m[piv]![col]!) < 1e-14) return null;
    if (piv !== col) {
      const t = m[col]!;
      m[col] = m[piv]!;
      m[piv] = t;
    }
    const d = m[col]![col]!;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const f = m[row]![col]! / d;
      for (let k = col; k < 4; k++) m[row]![k] = m[row]![k]! - f * m[col]![k]!;
    }
  }
  return [m[0]![3]! / m[0]![0]!, m[1]![3]! / m[1]![1]!, m[2]![3]! / m[2]![2]!];
}

/* ------------------------- quaternion primitives ------------------------ */

interface Quat {
  x: number; y: number; z: number; w: number;
}

export function quatFromAxisAngle(ax: number, ay: number, az: number, angle: number): Quat {
  const half = angle / 2;
  const s = Math.sin(half);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(half) };
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/** s = s ⊗ d (d given in the body frame) */
function quatMultiplyInPlace(
  s: { qx: number; qy: number; qz: number; qw: number },
  dx: number,
  dy: number,
  dz: number,
  dw: number,
): void {
  const nx = s.qw * dx + s.qx * dw + s.qy * dz - s.qz * dy;
  const ny = s.qw * dy - s.qx * dz + s.qy * dw + s.qz * dx;
  const nz = s.qw * dz + s.qx * dy - s.qy * dx + s.qz * dw;
  const nw = s.qw * dw - s.qx * dx - s.qy * dy - s.qz * dz;
  s.qx = nx; s.qy = ny; s.qz = nz; s.qw = nw;
}

/** rotate vector v by q (body -> world when q is the orientation) */
export function quatRotate(
  qx: number, qy: number, qz: number, qw: number,
  vx: number, vy: number, vz: number,
): { x: number; y: number; z: number } {
  // t = 2 q_vec × v
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return {
    x: vx + qw * tx + (qy * tz - qz * ty),
    y: vy + qw * ty + (qz * tx - qx * tz),
    z: vz + qw * tz + (qx * ty - qy * tx),
  };
}

/** rotate vector v by q⁻¹ (world -> body) */
export function quatConjugateRotate(
  qx: number, qy: number, qz: number, qw: number,
  vx: number, vy: number, vz: number,
): { x: number; y: number; z: number } {
  return quatRotate(-qx, -qy, -qz, qw, vx, vy, vz);
}

/** derived Euler angles for HUD display ONLY (roll φ, pitch θ, yaw ψ) */
export function eulerFromState(s: FlightState): { roll: number; pitch: number; yaw: number } {
  const { qx, qy, qz, qw } = s;
  // pitch/yaw from where the nose points in world space
  const f = quatRotate(qx, qy, qz, qw, 0, 0, 1);
  const pitch = Math.asin(Math.max(-1, Math.min(1, f.y)));
  const yaw = Math.atan2(f.x, f.z);
  // roll: world-up rotated into the body frame, tilted about the nose axis —
  // well-defined even vertical/inverted (it's an attitude-instrument angle)
  const wb = quatConjugateRotate(qx, qy, qz, qw, 0, 1, 0);
  const roll = Math.atan2(wb.x, wb.y);
  return { roll, pitch, yaw };
}
