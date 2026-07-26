/**
 * Scene 1 — Stack. An n x n x n cube wall of boxes (n by quality level)
 * plus a launchable projectile (mass + speed params). Boxes start asleep in
 * perfect equilibrium; the impact wakes them. One InstancedMesh, per-instance
 * colors by height band.
 */
import { BoxGeometry, Color, Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { InstancedSet, SceneResources, bandColor, bodyMaterial, makeGround } from '../render';
import { ProjectilePool } from './projectile';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

const BOX = 0.34; // full edge length
const QUALITY_CUBES: Record<string, number> = { low: 8, medium: 10, high: 12, ultra: 12 };

export class StackScene implements PhysicsScene {
  readonly name = 'stack';
  readonly cameraHint = { target: [0, 1.7, 0] as [number, number, number], radius: 12, theta: 0.55, phi: 1.16 };

  private b!: SceneBuild;
  private res!: SceneResources;
  private wall!: InstancedSet;
  private pool!: ProjectilePool;
  private bodyCount = 0;
  private fireDir = new Vector3();
  private fireFrom = new Vector3();

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    const sim = b.sim;
    const api = sim.api;
    makeGround(b.ctx, this.res, sim);

    const n = QUALITY_CUBES[b.quality] ?? 8;
    const span = n * BOX;
    const color = new Color();
    this.wall = new InstancedSet(
      this.res.geometry(new BoxGeometry(1, 1, 1)),
      bodyMaterial(this.res),
      n * n * n,
    );
    this.res.object(this.wall.mesh);

    for (let iy = 0; iy < n; iy++) {
      for (let iz = 0; iz < n; iz++) {
        for (let ix = 0; ix < n; ix++) {
          const x = (ix - (n - 1) / 2) * BOX;
          const y = BOX / 2 + iy * BOX;
          const z = (iz - (n - 1) / 2) * BOX;
          const body = sim.world.createRigidBody(
            api.RigidBodyDesc.dynamic()
              .setTranslation(x, y, z)
              .setSleeping(true)
              .setLinearDamping(0.05)
              .setAngularDamping(0.1),
          );
          sim.world.createCollider(
            api.ColliderDesc.cuboid(BOX / 2, BOX / 2, BOX / 2)
              .setDensity(2.2)
              .setFriction(0.72)
              .setRestitution(0.02)
              .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
            body,
          );
          const isTop = iy === n - 1 && ix === (n - 1) >> 1 && iz === (n - 1) >> 1;
          sim.track(body, isTop ? 'topbox' : null);
          bandColor(iy / Math.max(1, n - 1), 0.015, b.rng, color);
          this.wall.add(body, BOX, BOX, BOX, color);
          this.bodyCount++;
        }
      }
    }

    this.pool = new ProjectilePool(this.res, sim);
    this.res.object(this.pool.mesh);
    // launcher placement relative to the cube center
    this.fireFrom.set(span * 0.25, span * 0.62, span + 7.5);
    this.fireDir.set(-span * 0.1, span * 0.42 - this.fireFrom.y, -(span + 7.5)).normalize();
    this.bodyCount += 1; // ground
  }

  launch(): void {
    const mass = Number(this.b.params['projectileMass'] ?? 14);
    const speed = Number(this.b.params['projectileSpeed'] ?? 38);
    this.pool.fire(this.fireFrom, this.fireDir, mass, speed);
  }

  sync(alpha: number): void {
    this.wall.sync(this.b.sim, alpha);
    this.pool.sync(this.b.sim, alpha);
  }

  stats(): SceneStats {
    return { bodies: this.bodyCount + this.pool.liveCount };
  }

  dispose(): void {
    this.wall.dispose();
    this.pool.dispose();
    this.res.dispose();
  }
}
