/**
 * Shared projectile pool — a small ring of CCD cannonballs used by the
 * stack and fracture scenes. Slots are fixed; retiring a body parks its
 * slot invisible until it is refilled.
 */
import { Color, SphereGeometry, Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsSim } from '../sim';
import { InstancedSet, SceneResources, bodyMaterial } from '../render';

const RADIUS = 0.34;

export class ProjectilePool {
  private set: InstancedSet;
  private sim: PhysicsSim;
  private live: { body: RAPIER.RigidBody; slot: number }[] = [];
  private color = new Color();
  private hue = 0.02;

  constructor(res: SceneResources, sim: PhysicsSim, capacity = 10) {
    this.sim = sim;
    this.set = new InstancedSet(
      res.geometry(new SphereGeometry(1, 24, 16)),
      bodyMaterial(res),
      capacity,
    );
    this.set.mesh.count = capacity;
  }

  get mesh(): InstancedSet['mesh'] {
    return this.set.mesh;
  }

  get liveCount(): number {
    return this.live.length;
  }

  /** fire from `from` along `dir` (normalized internally) */
  fire(from: Vector3, dir: Vector3, mass: number, speed: number): void {
    const api = this.sim.api;
    const d = dir.clone().normalize();
    const body = this.sim.world.createRigidBody(
      api.RigidBodyDesc.dynamic()
        .setTranslation(from.x, from.y, from.z)
        .setLinvel(d.x * speed, d.y * speed, d.z * speed)
        .setCcdEnabled(true)
        .setAngularDamping(0.1),
    );
    this.sim.world.createCollider(
      api.ColliderDesc.ball(RADIUS)
        .setMass(mass)
        .setRestitution(0.12)
        .setFriction(0.55)
        .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
      body,
    );
    this.sim.track(body, 'projectile');

    let slot: number;
    if (this.live.length >= this.set.capacity) {
      const oldest = this.live.shift();
      if (oldest !== undefined) {
        this.sim.untrack(oldest.body);
        this.sim.world.removeRigidBody(oldest.body);
        slot = oldest.slot;
      } else {
        slot = 0;
      }
    } else {
      slot = this.live.length;
    }
    this.hue = (this.hue + 0.09) % 1;
    this.color.setHSL(this.hue, 0.7, 0.55);
    this.set.set(slot, body, RADIUS, RADIUS, RADIUS, this.color);
    this.live.push({ body, slot });
  }

  sync(sim: PhysicsSim, alpha: number): void {
    this.set.sync(sim, alpha);
  }

  /** free the InstancedMesh's instance GL buffers (see InstancedSet.dispose) */
  dispose(): void {
    this.set.dispose();
  }

  /** rough per-ball position sample for the e2e hook */
  positions(): number[][] {
    return this.live.map(({ body }) => {
      const p = body.translation();
      return [p.x, p.y, p.z];
    });
  }
}
