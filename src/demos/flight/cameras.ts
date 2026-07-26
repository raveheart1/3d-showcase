/**
 * DEMO 5 camera rig — three modes:
 *   chase     critically-damped spring on position + slerp on orientation,
 *             tuned loose so hard maneuvers feel weighty
 *   cockpit   rigidly mounted at the pilot's head (instrument panel visible)
 *   cinematic slow orbit around the aircraft
 * Plus a decaying screen-shake channel (crash / stall buffet).
 */
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';

export type CameraMode = 'chase' | 'cockpit' | 'cinematic';

const CHASE_OFFSET = new Vector3(0, 2.7, -10.5);
const COCKPIT_OFFSET = new Vector3(0, 0.72, 0.95);
const SPRING_OMEGA = 3.6; // critically damped
/** three.js cameras look down local −z; the aircraft nose is +z — turn around */
const Y_180 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

export class CameraRig {
  mode: CameraMode = 'chase';
  shakeAmp = 0;

  private pos = new Vector3();
  private vel = new Vector3();
  private quat = new Quaternion();
  private orbit = 0.8;
  private shakeT = 0;
  private tmpV = new Vector3();
  private tmpV2 = new Vector3();
  private tmpQ = new Quaternion();
  private tmpM = new Matrix4();

  /** seamless handoff: start the spring from the current camera transform */
  snapFrom(camera: PerspectiveCamera): void {
    this.pos.copy(camera.position);
    this.vel.set(0, 0, 0);
    this.quat.copy(camera.quaternion);
  }

  /** hard place (spawn/respawn): behind the aircraft, no spring transient */
  snapTo(aircraftPos: Vector3, aircraftQuat: Quaternion): void {
    this.tmpV.copy(CHASE_OFFSET).applyQuaternion(aircraftQuat);
    this.pos.copy(aircraftPos).add(this.tmpV);
    this.vel.set(0, 0, 0);
    this.lookQuat(this.pos, aircraftPos, aircraftQuat, this.quat);
  }

  private lookQuat(out_pos: Vector3, targetPos: Vector3, targetQuat: Quaternion, out: Quaternion): void {
    // aim slightly ahead of the aircraft
    this.tmpV.set(0, 0.6, 7).applyQuaternion(targetQuat).add(targetPos);
    this.tmpM.lookAt(out_pos, this.tmpV, this.tmpV2.set(0, 1, 0));
    out.setFromRotationMatrix(this.tmpM);
  }

  update(
    dt: number,
    aircraftPos: Vector3,
    aircraftQuat: Quaternion,
    camera: PerspectiveCamera,
    buffet: number,
  ): void {
    this.shakeT += dt * 30;

    if (this.mode === 'chase') {
      const goal = this.tmpV.copy(CHASE_OFFSET).applyQuaternion(aircraftQuat).add(aircraftPos);
      // critically damped spring: x'' = w²(g−x) − 2w·x'
      const w = SPRING_OMEGA;
      this.vel.x += ((goal.x - this.pos.x) * w * w - 2 * w * this.vel.x) * dt;
      this.vel.y += ((goal.y - this.pos.y) * w * w - 2 * w * this.vel.y) * dt;
      this.vel.z += ((goal.z - this.pos.z) * w * w - 2 * w * this.vel.z) * dt;
      this.pos.addScaledVector(this.vel, dt);
      this.lookQuat(this.pos, aircraftPos, aircraftQuat, this.tmpQ);
      this.quat.slerp(this.tmpQ, 1 - Math.exp(-dt * 5.5));
    } else if (this.mode === 'cockpit') {
      this.pos.copy(COCKPIT_OFFSET).applyQuaternion(aircraftQuat).add(aircraftPos);
      this.tmpQ.copy(aircraftQuat).multiply(Y_180); // face the nose, not the tail
      this.quat.slerp(this.tmpQ, 1 - Math.exp(-dt * 30));
    } else {
      // cinematic orbit
      this.orbit += dt * 0.1;
      const r = 30;
      const goal = this.tmpV.set(
        aircraftPos.x + Math.sin(this.orbit) * r,
        aircraftPos.y + 9,
        aircraftPos.z + Math.cos(this.orbit) * r,
      );
      this.pos.lerp(goal, 1 - Math.exp(-dt * 2.0));
      this.lookQuat(this.pos, aircraftPos, aircraftQuat, this.tmpQ);
      this.quat.slerp(this.tmpQ, 1 - Math.exp(-dt * 3.5));
    }

    // shake: crash hits + aerodynamic buffet, three incommensurate sines
    const amp = this.shakeAmp + buffet;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    if (amp > 0.001) {
      sx = amp * 0.25 * (Math.sin(this.shakeT * 1.31) + 0.6 * Math.sin(this.shakeT * 2.71 + 1.3));
      sy = amp * 0.22 * (Math.sin(this.shakeT * 1.73 + 0.7) + 0.6 * Math.sin(this.shakeT * 3.13 + 2.1));
      sz = amp * 0.18 * Math.sin(this.shakeT * 2.23 + 4.2);
    }
    this.shakeAmp *= Math.exp(-dt * 1.5);

    camera.position.set(this.pos.x + sx, this.pos.y + sy, this.pos.z + sz);
    camera.quaternion.copy(this.quat);
  }
}
