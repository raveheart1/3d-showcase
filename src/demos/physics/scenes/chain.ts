/**
 * Scene 2 — Chain. 24 capsules linked by revolute joints with alternating
 * hinge axes (so the swing is not confined to a plane), anchored at the top.
 * Drag any link to swing it; launch() kicks the middle link sideways.
 */
import { CapsuleGeometry, Color, Mesh, MeshStandardMaterial, SphereGeometry } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { InstancedSet, SceneResources, bandColor, bodyMaterial, makeGround } from '../render';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

const LINKS = 24;
const HH = 0.1; // capsule cylinder half-height
const R = 0.05;
const HALF = HH + R; // capsule half length overall
const PITCH = HALF * 2;
const ANCHOR_Y = 7.4;

export class ChainScene implements PhysicsScene {
  readonly name = 'chain';
  readonly cameraHint = { target: [0, 3.4, 0] as [number, number, number], radius: 11, theta: 0.7, phi: 1.22 };

  private b!: SceneBuild;
  private res!: SceneResources;
  private links!: InstancedSet;
  private bodies: RAPIER.RigidBody[] = [];
  private color = new Color();

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    const sim = b.sim;
    const api = sim.api;
    makeGround(b.ctx, this.res, sim);

    this.links = new InstancedSet(
      this.res.geometry(new CapsuleGeometry(1, 2, 4, 12)),
      bodyMaterial(this.res),
      LINKS,
    );
    this.res.object(this.links.mesh);

    // fixed anchor
    const anchor = sim.world.createRigidBody(
      api.RigidBodyDesc.fixed().setTranslation(0, ANCHOR_Y, 0),
    );
    sim.world.createCollider(api.ColliderDesc.ball(0.09), anchor);
    const anchorMesh = new Mesh(
      this.res.geometry(new SphereGeometry(0.12, 16, 12)),
      this.res.material(new MeshStandardMaterial({ color: 0xd8d8dc, roughness: 0.4, metalness: 0.4 })),
    );
    anchorMesh.position.set(0, ANCHOR_Y, 0);
    anchorMesh.castShadow = true;
    this.res.object(anchorMesh);

    let prev: RAPIER.RigidBody = anchor;
    for (let i = 0; i < LINKS; i++) {
      const y = ANCHOR_Y - HALF - i * PITCH;
      const body = sim.world.createRigidBody(
        api.RigidBodyDesc.dynamic()
          .setTranslation(0.02 * Math.sin(i * 0.9), y, 0.02 * Math.cos(i * 1.3))
          .setLinearDamping(0.04)
          .setAngularDamping(0.12),
      );
      sim.world.createCollider(
        api.ColliderDesc.capsule(HH, R)
          .setDensity(1.6)
          .setFriction(0.5)
          .setRestitution(0.05)
          .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
        body,
      );
      sim.track(body, i === LINKS - 1 ? 'tail' : null);
      bandColor(i / (LINKS - 1), 0.02, b.rng, this.color);
      // unit capsule (radius 1, cylinder length 2 -> half-height 2):
      // scale x/z to R and y so the half-height becomes HALF
      this.links.add(body, R, HALF / 2, R, this.color);
      this.bodies.push(body);

      const axis = i % 2 === 0 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
      const a1 = i === 0 ? { x: 0, y: 0, z: 0 } : { x: 0, y: -HALF, z: 0 };
      const a2 = { x: 0, y: HALF, z: 0 };
      sim.world.createImpulseJoint(
        api.JointData.revolute(a1, a2, axis),
        prev,
        body,
        true,
      );
      prev = body;
    }

    // a gentle deterministic sway so the chain is alive on mount — impulses
    // are scaled by body MASS (a 0.35 N·s kick on a 3 g capsule is a
    // catapult, not a sway)
    const mid = this.bodies[Math.floor(LINKS / 2)];
    if (mid !== undefined) {
      const m = mid.mass();
      mid.applyImpulse({ x: 1.2 * m, y: 0, z: 0.4 * m }, true);
    }
  }

  launch(): void {
    const mid = this.bodies[Math.floor(LINKS / 2)];
    if (mid !== undefined) {
      const m = mid.mass();
      mid.applyImpulse({ x: 5.5 * m, y: 1.2 * m, z: 2.4 * m }, true);
    }
  }

  sync(alpha: number): void {
    this.links.sync(this.b.sim, alpha);
  }

  stats(): SceneStats {
    return { bodies: this.bodies.length + 2 }; // links + anchor + ground
  }

  dispose(): void {
    this.links.dispose();
    this.res.dispose();
  }
}
