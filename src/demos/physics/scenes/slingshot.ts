/**
 * Scene 4 — Slingshot. A fork with a pouch ball held asleep between the
 * tips: grab the ball, drag it back (elastic band + predicted ballistic arc
 * render live), release to launch into a 10-pin triangle. The release
 * velocity is the slingshot override: (pouch - ball) * K, capped — the arc
 * integrates the SAME velocity the release would produce with the LIVE
 * gravity, so what you see is what you get. launch() fires a solved flat
 * shot into the pins.
 */
import {
  Color,
  CylinderGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { InstancedSet, SceneResources, bandColor, bodyMaterial, makeGround } from '../render';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

const BALL_R = 0.22;
const POUCH = new Vector3(0, 1.9, 0);
const TIP_L = new Vector3(-0.45, 2.1, 0);
const TIP_R = new Vector3(0.45, 2.1, 0);
const HANDLE_BASE = new Vector3(0, 0, 0);
const HANDLE_TOP = new Vector3(0, 1.32, 0);
const LAUNCH_K = 10; // 1/s — release velocity per meter of stretch
const MAX_SPEED = 30;
const ARC_DT = 0.045;
const ARC_POINTS = 44;
const PIN_Z = -9.5;

interface PinSpawn {
  x: number;
  z: number;
}

// module scratch (segmentTransform runs per frame while dragging)
const segDir = new Vector3();
const Y_AXIS = new Vector3(0, 1, 0);

/** mid + quat mapping the unit Y axis onto a->b; returns |a->b| */
function segmentTransform(
  a: Vector3,
  b: Vector3,
  outMid: Vector3,
  outQuat: Quaternion,
): number {
  segDir.subVectors(b, a);
  const len = segDir.length();
  outMid.addVectors(a, b).multiplyScalar(0.5);
  outQuat.setFromUnitVectors(Y_AXIS, segDir.normalize());
  return len;
}

export class SlingshotScene implements PhysicsScene {
  readonly name = 'slingshot';
  readonly cameraHint = {
    target: [0, 1.6, -3.4] as [number, number, number],
    radius: 10.5,
    theta: 0.35,
    phi: 1.18,
  };

  private b!: SceneBuild;
  private res!: SceneResources;
  private ball!: RAPIER.RigidBody;
  private pins!: InstancedSet;
  private pinBodies: RAPIER.RigidBody[] = [];
  private pinSpawns: PinSpawn[] = [];
  private ballMesh!: Mesh;

  private bandL!: Mesh;
  private bandR!: Mesh;
  private arcDots!: InstancedMesh;
  private dragging = false;

  private color = new Color();
  private tmpV = new Vector3();
  private tmpV2 = new Vector3();
  private tmpQ = new Quaternion();
  private tmpM = new Matrix4();
  private static readonly IDENT_Q = new Quaternion();
  private static readonly DOT_SCALE = new Vector3(1, 1, 1);

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    const sim = b.sim;
    const api = sim.api;
    makeGround(b.ctx, this.res, sim);

    const wood = this.res.material(
      new MeshStandardMaterial({ color: 0x7a5230, roughness: 0.8, metalness: 0.02 }),
    );

    // handle + two forks (fixed statics; the ball sleeps between the tips
    // as if pouch-held — grabbing or launching it wakes it)
    const addStaticSegment = (a: Vector3, c: Vector3, radius: number): void => {
      const mid = new Vector3();
      const quat = new Quaternion();
      const len = segmentTransform(a, c, mid, quat);
      const body = sim.world.createRigidBody(
        api.RigidBodyDesc.fixed()
          .setTranslation(mid.x, mid.y, mid.z)
          .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }),
      );
      sim.world.createCollider(
        api.ColliderDesc.cylinder(len / 2, radius).setFriction(0.6),
        body,
      );
      const mesh = new Mesh(
        this.res.geometry(new CylinderGeometry(radius, radius, len, 10)),
        wood,
      );
      mesh.position.copy(mid);
      mesh.quaternion.copy(quat);
      mesh.castShadow = true;
      this.res.object(mesh);
    };
    addStaticSegment(HANDLE_BASE, HANDLE_TOP, 0.055);
    addStaticSegment(HANDLE_TOP, TIP_L, 0.042);
    addStaticSegment(HANDLE_TOP, TIP_R, 0.042);

    this.ball = sim.world.createRigidBody(
      api.RigidBodyDesc.dynamic()
        .setTranslation(POUCH.x, POUCH.y, POUCH.z)
        .setSleeping(true)
        .setLinearDamping(0.02)
        .setAngularDamping(0.15)
        .setCcdEnabled(true),
    );
    sim.world.createCollider(
      api.ColliderDesc.ball(BALL_R)
        .setDensity(1.1)
        .setFriction(0.55)
        .setRestitution(0.25)
        .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
      this.ball,
    );
    sim.track(this.ball, 'ball');
    this.ballMesh = new Mesh(
      this.res.geometry(new SphereGeometry(BALL_R, 24, 16)),
      this.res.material(
        new MeshStandardMaterial({ color: 0xd84848, roughness: 0.45, metalness: 0.05 }),
      ),
    );
    this.ballMesh.castShadow = true;
    this.ballMesh.position.copy(POUCH);
    this.res.object(this.ballMesh);

    // pins: 10 in a triangle, one InstancedMesh (slightly tapered cylinders)
    this.pins = new InstancedSet(
      this.res.geometry(new CylinderGeometry(0.085, 0.115, 0.74, 12)),
      bodyMaterial(this.res),
      10,
    );
    this.res.object(this.pins.mesh);
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i <= row; i++) {
        const x = (i - row / 2) * 0.3;
        const z = PIN_Z - row * 0.42;
        const body = sim.world.createRigidBody(
          api.RigidBodyDesc.dynamic()
            .setTranslation(x, 0.37, z)
            .setSleeping(true)
            .setLinearDamping(0.05)
            .setAngularDamping(0.1),
        );
        sim.world.createCollider(
          api.ColliderDesc.cylinder(0.37, 0.1)
            .setDensity(1.3)
            .setFriction(0.55)
            .setRestitution(0.15)
            .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
          body,
        );
        sim.track(body);
        bandColor(0.02, 0.01, b.rng, this.color);
        this.pins.add(body, 1, 1, 1, this.color);
        this.pinBodies.push(body);
        this.pinSpawns.push({ x, z });
      }
    }

    // elastic band: two thin stretched cylinders, hidden until dragged
    const bandMat = this.res.material(
      new MeshStandardMaterial({ color: 0xc23b2e, roughness: 0.6, metalness: 0 }),
    );
    this.bandL = new Mesh(this.res.geometry(new CylinderGeometry(0.016, 0.016, 1, 6)), bandMat);
    this.bandR = new Mesh(this.res.geometry(new CylinderGeometry(0.016, 0.016, 1, 6)), bandMat);
    this.bandL.visible = false;
    this.bandR.visible = false;
    this.res.object(this.bandL);
    this.res.object(this.bandR);

    // predicted trajectory arc: dotted line of small unlit spheres along the
    // analytic ballistic path (an InstancedMesh — plain THREE.Line survives
    // neither the post chain nor readback at 1px)
    this.arcDots = new InstancedMesh(
      this.res.geometry(new SphereGeometry(0.032, 8, 6)),
      this.res.material(new MeshBasicMaterial({ color: 0xffe08a })),
      ARC_POINTS,
    );
    this.arcDots.count = 0;
    this.arcDots.frustumCulled = false;
    this.res.object(this.arcDots);
  }

  /** only the ball can be grabbed */
  onDragStart(body: RAPIER.RigidBody): boolean {
    return body.handle === this.ball.handle;
  }

  onDragUpdate(): void {
    this.dragging = true;
  }

  onDragEnd(): { x: number; y: number; z: number } | null {
    this.dragging = false;
    this.updateBandAndArc(); // hides band + arc
    const p = this.ball.translation();
    return this.launchVelocity(p.x, p.y, p.z);
  }

  /** release velocity the slingshot produces from a ball position */
  private launchVelocity(bx: number, by: number, bz: number): { x: number; y: number; z: number } {
    const vx = (POUCH.x - bx) * LAUNCH_K;
    const vy = (POUCH.y - by) * LAUNCH_K;
    const vz = (POUCH.z - bz) * LAUNCH_K;
    const v = Math.hypot(vx, vy, vz);
    const s = v > MAX_SPEED ? MAX_SPEED / v : 1;
    return { x: vx * s, y: vy * s, z: vz * s };
  }

  /** solved flat shot into the pin triangle (uses the live gravity) */
  launch(): void {
    const sim = this.b.sim;
    this.dragging = false; // a launch supersedes any held drag
    this.updateBandAndArc();
    this.ball.setTranslation({ x: POUCH.x, y: POUCH.y, z: POUCH.z }, false);
    this.ball.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
    this.ball.setAngvel({ x: 0, y: 0, z: 0 }, false);
    const g = Math.abs(sim.world.gravity.y);
    const targetY = 0.4;
    const pocketX = 0.12; // 1-2 pocket, not the head pin dead-on
    const dist = POUCH.z - PIN_Z; // 9.5
    const sh = 20; // horizontal speed
    const t = dist / sh;
    const vy = g > 0.01 ? (targetY - POUCH.y + 0.5 * g * t * t) / t : targetY - POUCH.y;
    const vx = g > 0.01 ? pocketX / t : 0;
    this.ball.setLinvel({ x: vx, y: vy, z: -sh }, false);
    this.ball.wakeUp();
    sim.capture(this.ball);
  }

  /** stretch the band to the ball and re-trace the predicted arc */
  private updateBandAndArc(): void {
    const p = this.ball.translation();
    const bp = this.tmpV.set(p.x, p.y, p.z);
    for (const [mesh, tip] of [
      [this.bandL, TIP_L],
      [this.bandR, TIP_R],
    ] as const) {
      if (!this.dragging) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      const len = segmentTransform(tip, bp, this.tmpV2, this.tmpQ);
      mesh.position.copy(this.tmpV2);
      mesh.quaternion.copy(this.tmpQ);
      mesh.scale.set(1, len, 1);
    }

    if (!this.dragging) {
      this.arcDots.count = 0;
      return;
    }
    const v = this.launchVelocity(p.x, p.y, p.z);
    const g = this.b.sim.world.gravity;
    let n = 0;
    for (let i = 1; i <= ARC_POINTS; i++) {
      const t = i * ARC_DT;
      const x = p.x + v.x * t;
      const y = p.y + v.y * t + 0.5 * g.y * t * t;
      const z = p.z + v.z * t + 0.5 * g.z * t * t;
      if (y < BALL_R * 0.5 && v.y + g.y * t < 0) break; // arc hit the ground
      this.tmpV2.set(x, y, z);
      this.tmpM.compose(this.tmpV2, SlingshotScene.IDENT_Q, SlingshotScene.DOT_SCALE);
      this.arcDots.setMatrixAt(n++, this.tmpM);
    }
    this.arcDots.count = n;
    this.arcDots.instanceMatrix.needsUpdate = true;
  }

  sync(alpha: number): void {
    const sim = this.b.sim;
    sim.lerp(this.ball, alpha, this.ballMesh.position, this.ballMesh.quaternion);
    this.pins.sync(sim, alpha);
    if (this.dragging) this.updateBandAndArc();
  }

  stats(): SceneStats {
    let pinsDown = 0;
    for (let i = 0; i < this.pinBodies.length; i++) {
      const body = this.pinBodies[i];
      const spawn = this.pinSpawns[i];
      if (body === undefined || spawn === undefined) continue;
      const q = body.rotation();
      const upY = 1 - 2 * (q.x * q.x + q.z * q.z); // world-up Y of the pin's +Y axis
      const t = body.translation();
      const moved = Math.hypot(t.x - spawn.x, t.z - spawn.z);
      if (upY < 0.6 || moved > 0.5) pinsDown++;
    }
    return {
      bodies: this.pinBodies.length + 5, // pins + ball + 3 segments + ground
      extra: { pinsDown, band: this.dragging ? 1 : 0 },
    };
  }

  dispose(): void {
    this.pins.dispose();
    this.arcDots.dispose(); // instanceMatrix GL buffer lives on the mesh
    this.res.dispose();
  }
}
