/**
 * DEMO 10 camera rig — two modes:
 *
 *   dolly: a closed Catmull-Rom spline routed through the street network
 *   (control points come from layout.ts — they follow road corridors, so the
 *   camera never clips buildings). Slow sinusoidal drift on the lateral
 *   offset, height and look target keeps the frame alive. The spline focus
 *   target (a point ~40 m ahead) also drives the DoF focus distance.
 *
 *   free: WASD + Q/E fly with pointer-drag look (the demo installs the
 *   listeners, hung off ctx.signal). Yaw/pitch convention: camera rotation
 *   order YXZ, yaw=0 looks down -z.
 */
import { CatmullRomCurve3, Vector3, type PerspectiveCamera } from 'three';

export type CityCameraMode = 'dolly' | 'free';

const DOLLY_SPEED = 13; // m/s along the spline
const LOOK_AHEAD = 42; // m ahead of the camera for the focus target

export class CityRig {
  mode: CityCameraMode = 'dolly';
  /** fly speed (m/s), param-driven */
  speed = 18;
  /** last focus distance (drives the DoF pass) */
  focusDistance = 30;

  private curve: CatmullRomCurve3 | null = null;
  private curveLen = 1;
  private t = 0;
  private yaw = 0;
  private pitch = 0;
  private towers: readonly { x: number; z: number; h: number }[] = [];
  readonly keys = new Set<string>();

  // scratch (no per-frame allocation)
  private readonly vPos = new Vector3();
  private readonly vAhead = new Vector3();
  private readonly vTan = new Vector3();
  private readonly vFwd = new Vector3();
  private readonly vRight = new Vector3();

  setSpline(points: readonly [number, number, number][], towers: readonly { x: number; z: number; h: number }[] = []): void {
    if (points.length >= 4) {
      this.curve = new CatmullRomCurve3(
        points.map((p) => new Vector3(p[0], p[1], p[2])),
        true,
        'centripetal',
      );
      this.curveLen = Math.max(1, this.curve.getLength());
    } else {
      this.curve = null;
    }
    this.towers = towers;
  }

  splineT(): number {
    return this.t;
  }

  setT(t: number): void {
    this.t = ((t % 1) + 1) % 1;
  }

  setMode(mode: CityCameraMode, camera: PerspectiveCamera): void {
    if (mode === this.mode) return;
    if (mode === 'free') this.adopt(camera);
    this.mode = mode;
  }

  /** take the current camera transform as the free-fly pose */
  private adopt(camera: PerspectiveCamera): void {
    camera.getWorldDirection(this.vFwd);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, this.vFwd.y)));
    this.yaw = Math.atan2(-this.vFwd.x, -this.vFwd.z);
  }

  /** debug hook: jump the free camera to an explicit pose */
  teleport(camera: PerspectiveCamera, x: number, y: number, z: number, yaw: number, pitch: number): void {
    this.mode = 'free';
    camera.position.set(x, y, z);
    this.yaw = yaw;
    this.pitch = pitch;
    this.applyFree(camera);
  }

  /** pointer-drag look delta (free mode only) */
  look(dx: number, dy: number): void {
    if (this.mode !== 'free') return;
    this.yaw -= dx * 0.0028;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy * 0.0028));
  }

  update(dt: number, elapsed: number, camera: PerspectiveCamera): void {
    if (this.mode === 'dolly' && this.curve !== null) {
      this.t = (this.t + (dt * DOLLY_SPEED) / this.curveLen) % 1;
      const curve = this.curve;
      curve.getPoint(this.t, this.vPos);
      const aheadT = (this.t + LOOK_AHEAD / this.curveLen) % 1;
      curve.getPoint(aheadT, this.vAhead);
      curve.getTangent(this.t, this.vTan);

      // slow drift: lateral sway + gentle bob
      this.vRight.set(this.vTan.z, 0, -this.vTan.x).normalize();
      this.vPos.addScaledVector(this.vRight, Math.sin(elapsed * 0.11) * 1.4);
      this.vPos.y += Math.sin(elapsed * 0.07) * 0.9;

      // gaze: mostly a tall tower in the 40..260 m band (keeps lit facades
      // in frame without staring into the nearest wall), blended with the
      // ahead point so the motion still reads as a dolly
      let tx = this.vAhead.x;
      let ty = this.vAhead.y;
      let tz = this.vAhead.z;
      let bestD = Infinity;
      let best: { x: number; z: number; h: number } | null = null;
      for (const tw of this.towers) {
        const d = (tw.x - this.vPos.x) ** 2 + (tw.z - this.vPos.z) ** 2;
        if (d < 40 * 40 || d > 260 * 260) continue;
        if (d < bestD) {
          bestD = d;
          best = tw;
        }
      }
      if (best !== null) {
        const k = 0.45;
        tx += (best.x - tx) * k;
        tz += (best.z - tz) * k;
        ty += (Math.min(best.h * 0.55, 24) - ty) * k;
      }
      this.vAhead.set(tx, ty, tz);
      this.vAhead.addScaledVector(this.vRight, Math.sin(elapsed * 0.047) * 9);
      this.vAhead.y += Math.sin(elapsed * 0.061) * 2.4;

      camera.position.copy(this.vPos);
      camera.up.set(0, 1, 0);
      camera.lookAt(this.vAhead);
      this.focusDistance = this.vPos.distanceTo(this.vAhead);
      return;
    }

    // free-fly
    const k = this.keys;
    this.vFwd.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    this.vRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
    const step = this.speed * boost * dt;
    const p = camera.position;
    if (k.has('KeyW')) p.addScaledVector(this.vFwd, step);
    if (k.has('KeyS')) p.addScaledVector(this.vFwd, -step);
    if (k.has('KeyD')) p.addScaledVector(this.vRight, step);
    if (k.has('KeyA')) p.addScaledVector(this.vRight, -step);
    if (k.has('KeyE') || k.has('Space')) p.y += step;
    if (k.has('KeyQ')) p.y -= step;
    p.y = Math.max(1.1, Math.min(600, p.y));
    p.x = Math.max(-1400, Math.min(1400, p.x));
    p.z = Math.max(-1400, Math.min(1400, p.z));
    this.applyFree(camera);
    this.focusDistance = 40;
  }

  private applyFree(camera: PerspectiveCamera): void {
    camera.rotation.order = 'YXZ';
    camera.rotation.set(this.pitch, this.yaw, 0);
    camera.up.set(0, 1, 0);
  }
}
