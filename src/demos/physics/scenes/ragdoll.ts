/**
 * Scene 3 — Ragdoll. 11 bodies (pelvis, torso, head, 2x upper arm /
 * forearm / thigh / shin) with anatomically-limited joints: spherical for
 * spine / neck / shoulders / hips, limited revolute hinges for elbows and
 * knees. launch() re-poses it three meters up and lets go; every limb is
 * draggable.
 */
import { BoxGeometry, CapsuleGeometry, Color, SphereGeometry, Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { InstancedSet, SceneResources, bodyMaterial, makeGround } from '../render';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

interface PartDef {
  kind: 'box' | 'capsule' | 'ball';
  hx: number; // box half-x | capsule half-height | ball radius
  hy: number; // box half-y | capsule radius
  hz: number; // box half-z
  pos: [number, number, number];
  color: number;
  tag: string | null;
}

// standing pose, feet on the ground
const PARTS: PartDef[] = [
  { kind: 'box', hx: 0.14, hy: 0.09, hz: 0.09, pos: [0, 0.82, 0], color: 0.0, tag: 'pelvis' },
  { kind: 'box', hx: 0.16, hy: 0.18, hz: 0.1, pos: [0, 1.09, 0], color: 0.06, tag: 'torso' },
  { kind: 'ball', hx: 0.11, hy: 0, hz: 0, pos: [0, 1.38, 0], color: 0.12, tag: 'head' },
  { kind: 'capsule', hx: 0.09, hy: 0.045, hz: 0, pos: [-0.23, 1.075, 0], color: 0.55, tag: null },
  { kind: 'capsule', hx: 0.09, hy: 0.045, hz: 0, pos: [0.23, 1.075, 0], color: 0.55, tag: null },
  { kind: 'capsule', hx: 0.09, hy: 0.04, hz: 0, pos: [-0.23, 0.81, 0], color: 0.62, tag: 'handL' },
  { kind: 'capsule', hx: 0.09, hy: 0.04, hz: 0, pos: [0.23, 0.81, 0], color: 0.62, tag: null },
  { kind: 'capsule', hx: 0.13, hy: 0.055, hz: 0, pos: [-0.09, 0.545, 0], color: 0.3, tag: null },
  { kind: 'capsule', hx: 0.13, hy: 0.055, hz: 0, pos: [0.09, 0.545, 0], color: 0.3, tag: null },
  { kind: 'capsule', hx: 0.13, hy: 0.05, hz: 0, pos: [-0.09, 0.18, 0], color: 0.38, tag: null },
  { kind: 'capsule', hx: 0.13, hy: 0.05, hz: 0, pos: [0.09, 0.18, 0], color: 0.38, tag: 'footR' },
];

const PELVIS = 0;
const TORSO = 1;
const HEAD = 2;
const UARM_L = 3;
const UARM_R = 4;
const FARM_L = 5;
const FARM_R = 6;
const THIGH_L = 7;
const THIGH_R = 8;
const SHIN_L = 9;
const SHIN_R = 10;

interface JointDef {
  a: number;
  b: number;
  anchorA: [number, number, number];
  anchorB: [number, number, number];
  kind: 'spherical' | 'revolute';
  axis?: [number, number, number];
  limits?: [number, number];
}

const JOINTS: JointDef[] = [
  { a: PELVIS, b: TORSO, anchorA: [0, 0.09, 0], anchorB: [0, -0.18, 0], kind: 'spherical' },
  { a: TORSO, b: HEAD, anchorA: [0, 0.18, 0], anchorB: [0, -0.11, 0], kind: 'spherical' },
  { a: TORSO, b: UARM_L, anchorA: [-0.16, 0.12, 0], anchorB: [0, 0.135, 0], kind: 'spherical' },
  { a: TORSO, b: UARM_R, anchorA: [0.16, 0.12, 0], anchorB: [0, 0.135, 0], kind: 'spherical' },
  // elbows: hinge about local X, flexion forward only
  { a: UARM_L, b: FARM_L, anchorA: [0, -0.135, 0], anchorB: [0, 0.13, 0], kind: 'revolute', axis: [1, 0, 0], limits: [-2.65, -0.02] },
  { a: UARM_R, b: FARM_R, anchorA: [0, -0.135, 0], anchorB: [0, 0.13, 0], kind: 'revolute', axis: [1, 0, 0], limits: [-2.65, -0.02] },
  { a: PELVIS, b: THIGH_L, anchorA: [-0.09, -0.09, 0], anchorB: [0, 0.185, 0], kind: 'spherical' },
  { a: PELVIS, b: THIGH_R, anchorA: [0.09, -0.09, 0], anchorB: [0, 0.185, 0], kind: 'spherical' },
  // knees: hinge about local X, flexion backward only
  { a: THIGH_L, b: SHIN_L, anchorA: [0, -0.185, 0], anchorB: [0, 0.18, 0], kind: 'revolute', axis: [1, 0, 0], limits: [0.02, 2.65] },
  { a: THIGH_R, b: SHIN_R, anchorA: [0, -0.185, 0], anchorB: [0, 0.18, 0], kind: 'revolute', axis: [1, 0, 0], limits: [0.02, 2.65] },
];

const DROP_HEIGHT = 3.2;

export class RagdollScene implements PhysicsScene {
  readonly name = 'ragdoll';
  readonly cameraHint = { target: [0, 1.1, 0] as [number, number, number], radius: 6.5, theta: 0.65, phi: 1.18 };

  private b!: SceneBuild;
  private res!: SceneResources;
  private sets: InstancedSet[] = [];
  private bodies: RAPIER.RigidBody[] = [];
  private color = new Color();

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    const sim = b.sim;
    const api = sim.api;
    makeGround(b.ctx, this.res, sim);

    const boxes = new InstancedSet(this.res.geometry(new BoxGeometry(1, 1, 1)), bodyMaterial(this.res), 2);
    const balls = new InstancedSet(this.res.geometry(new SphereGeometry(1, 20, 14)), bodyMaterial(this.res), 1);
    const capsules = new InstancedSet(this.res.geometry(new CapsuleGeometry(1, 2, 4, 12)), bodyMaterial(this.res), 8);
    this.sets = [boxes, balls, capsules];
    this.res.object(boxes.mesh);
    this.res.object(balls.mesh);
    this.res.object(capsules.mesh);

    for (let i = 0; i < PARTS.length; i++) {
      const def = PARTS[i] as PartDef;
      const body = sim.world.createRigidBody(
        api.RigidBodyDesc.dynamic()
          .setTranslation(def.pos[0], def.pos[1] + DROP_HEIGHT, def.pos[2])
          .setLinearDamping(0.06)
          .setAngularDamping(0.22),
      );
      let collider: RAPIER.ColliderDesc;
      if (def.kind === 'box') {
        collider = api.ColliderDesc.cuboid(def.hx, def.hy, def.hz);
      } else if (def.kind === 'ball') {
        collider = api.ColliderDesc.ball(def.hx);
      } else {
        collider = api.ColliderDesc.capsule(def.hx, def.hy);
      }
      sim.world.createCollider(
        collider
          .setDensity(1.4)
          .setFriction(0.7)
          .setRestitution(0.05)
          .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
        body,
      );
      sim.track(body, def.tag);
      this.color.setHSL(def.color, 0.5, 0.55);
      if (def.kind === 'box') {
        boxes.add(body, def.hx * 2, def.hy * 2, def.hz * 2, this.color);
      } else if (def.kind === 'ball') {
        balls.add(body, def.hx, def.hx, def.hx, this.color);
      } else {
        capsules.add(body, def.hy, (def.hx + def.hy) / 2, def.hy, this.color);
      }
      this.bodies.push(body);
    }

    for (const j of JOINTS) {
      const bodyA = this.bodies[j.a];
      const bodyB = this.bodies[j.b];
      if (bodyA === undefined || bodyB === undefined) continue;
      let data: RAPIER.JointData;
      if (j.kind === 'spherical') {
        data = api.JointData.spherical(
          { x: j.anchorA[0], y: j.anchorA[1], z: j.anchorA[2] },
          { x: j.anchorB[0], y: j.anchorB[1], z: j.anchorB[2] },
        );
      } else {
        data = api.JointData.revolute(
          { x: j.anchorA[0], y: j.anchorA[1], z: j.anchorA[2] },
          { x: j.anchorB[0], y: j.anchorB[1], z: j.anchorB[2] },
          { x: j.axis?.[0] ?? 1, y: j.axis?.[1] ?? 0, z: j.axis?.[2] ?? 0 },
        );
        if (j.limits !== undefined) {
          data.limitsEnabled = true;
          data.limits = [j.limits[0], j.limits[1]];
        }
      }
      sim.world.createImpulseJoint(data, bodyA, bodyB, true);
    }

    // everything above was positioned at DROP_HEIGHT — sync interpolation state
    for (const body of this.bodies) sim.capture(body);
  }

  /** drop: re-pose at height, zero velocities */
  launch(): void {
    const sim = this.b.sim;
    for (let i = 0; i < PARTS.length; i++) {
      const def = PARTS[i] as PartDef;
      const body = this.bodies[i];
      if (body === undefined) continue;
      body.setTranslation({ x: def.pos[0], y: def.pos[1] + DROP_HEIGHT, z: def.pos[2] }, false);
      body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
      body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      body.wakeUp();
      sim.capture(body);
    }
  }

  sync(alpha: number): void {
    for (const set of this.sets) set.sync(this.b.sim, alpha);
  }

  stats(): SceneStats {
    return { bodies: this.bodies.length + 1 };
  }

  dispose(): void {
    for (const set of this.sets) set.dispose();
    this.res.dispose();
  }
}
