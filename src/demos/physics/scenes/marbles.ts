/**
 * Scene 6 — Marbles. Up to 800 spheres (quality-scaled) rained into a square
 * hopper, guided by a chute onto a railed ramp, and flung into a flared
 * basin. Funnel walls are four overlapping flat plates (fixed cuboids) —
 * overlaps seal the mitre corners, so the hopper is watertight for r=0.09
 * marbles. Spawn offsets are precomputed from the seeded rng at build time,
 * so the pattern is identical for a given seed; marbles sleep in the basin
 * once settled (watch the awake count drop). One InstancedMesh, colors by
 * spawn index.
 */
import { BoxGeometry, Color, Matrix4, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3 } from 'three';
import { InstancedSet, SceneResources, bandColor, bodyMaterial, makeGround } from '../render';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

const MARBLE_R = 0.09;
const MAX_MARBLES = 800;
const SPAWN_PER_STEP = 4;
const TARGETS: Record<string, number> = { low: 300, medium: 500, high: 800, ultra: 800 };

const HOPPER_X = -3.2;
const HOPPER_TOP_Y = 6.6;
const HOPPER_BOT_Y = 4.5;
const HOPPER_TOP_R = 2.2;
const HOPPER_BOT_R = 0.5;

const BASIN_X = 1.2;
const BASIN_A = 2.0; // inner half-extent

const STATIC_COUNT = 16; // 4 hopper + 4 chute + ramp + 2 rails + 4 basin + ground

export class MarblesScene implements PhysicsScene {
  readonly name = 'marbles';
  readonly cameraHint = {
    target: [-0.4, 2.6, 0] as [number, number, number],
    radius: 13.5,
    theta: 0.45,
    phi: 1.14,
  };

  private b!: SceneBuild;
  private res!: SceneResources;
  private set!: InstancedSet;
  private target = 300;
  private spawned = 0;
  private spawnPos = new Float32Array(0);
  private spawnColors = new Float32Array(0);
  private color = new Color();
  private dark!: MeshStandardMaterial;

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    makeGround(b.ctx, this.res, this.b.sim);
    this.dark = this.res.material(
      new MeshStandardMaterial({ color: 0x2c313a, roughness: 0.5, metalness: 0.35 }),
    );

    this.buildHopper();
    this.buildRamp();
    this.buildBasin();

    this.target = TARGETS[b.quality] ?? 300;
    this.spawnPos = new Float32Array(this.target * 3);
    this.spawnColors = new Float32Array(this.target * 3);
    for (let i = 0; i < this.target; i++) {
      const angle = b.rng.next() * Math.PI * 2;
      const rr = 1.55 * Math.sqrt(b.rng.next());
      this.spawnPos[i * 3] = HOPPER_X + Math.cos(angle) * rr;
      this.spawnPos[i * 3 + 1] = 7.7 + (i % 7) * 0.25;
      this.spawnPos[i * 3 + 2] = Math.sin(angle) * rr;
      // colors are precomputed too: the rng stream must not depend on how
      // many substeps happen to run before a given marble spawns
      bandColor(i / Math.max(1, this.target - 1), 0.03, b.rng, this.color);
      this.spawnColors[i * 3] = this.color.r;
      this.spawnColors[i * 3 + 1] = this.color.g;
      this.spawnColors[i * 3 + 2] = this.color.b;
    }

    this.set = new InstancedSet(
      this.res.geometry(new SphereGeometry(MARBLE_R, 12, 8)),
      bodyMaterial(this.res),
      MAX_MARBLES,
    );
    this.res.object(this.set.mesh);
  }

  private addBox(
    halfX: number, halfY: number, halfZ: number,
    pos: Vector3, quat: Quaternion,
    friction = 0.25,
  ): void {
    const sim = this.b.sim;
    const api = sim.api;
    const body = sim.world.createRigidBody(
      api.RigidBodyDesc.fixed()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }),
    );
    sim.world.createCollider(
      api.ColliderDesc.cuboid(halfX, halfY, halfZ).setFriction(friction).setRestitution(0.1),
      body,
    );
    const mesh = new Mesh(
      this.res.geometry(new BoxGeometry(halfX * 2, halfY * 2, halfZ * 2)),
      this.dark,
    );
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.res.object(mesh);
  }

  /** four overlapping tilted plates forming a square pyramid hopper + chute */
  private buildHopper(): void {
    const dr = HOPPER_TOP_R - HOPPER_BOT_R; // 1.7
    const dy = HOPPER_TOP_Y - HOPPER_BOT_Y; // 2.1
    const slopeLen = Math.hypot(dr, dy); // ~2.70
    const xAxis = new Vector3();
    const yAxis = new Vector3();
    const zAxis = new Vector3();
    const m = new Matrix4();
    const q = new Quaternion();
    const pos = new Vector3();

    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      // slope direction: bottom-inner edge -> top-outer edge
      xAxis.set(ox * dr, dy, oz * dr).normalize();
      zAxis.set(-oz, 0, ox); // along the rim
      yAxis.crossVectors(zAxis, xAxis).normalize(); // inward-up plate normal
      m.makeBasis(xAxis, yAxis, zAxis);
      q.setFromRotationMatrix(m);
      const midR = (HOPPER_TOP_R + HOPPER_BOT_R) / 2;
      pos.set(HOPPER_X + ox * midR, (HOPPER_TOP_Y + HOPPER_BOT_Y) / 2, oz * midR);
      // rim half-length overruns the corners: overlaps seal the mitres
      this.addBox(slopeLen / 2, 0.05, HOPPER_TOP_R + 0.4, pos, q, 0.12);

      // chute: vertical plate below the throat
      const identity = new Quaternion();
      pos.set(
        HOPPER_X + ox * (HOPPER_BOT_R + 0.05),
        HOPPER_BOT_Y - 0.25,
        oz * (HOPPER_BOT_R + 0.05),
      );
      const hx = Math.abs(ox) > 0.5 ? 0.05 : HOPPER_BOT_R + 0.1;
      const hz = Math.abs(oz) > 0.5 ? 0.05 : HOPPER_BOT_R + 0.1;
      this.addBox(hx, 0.3, hz, pos, identity, 0.12);
    }
  }

  /** inclined ramp from below the chute to above the basin, with side rails */
  private buildRamp(): void {
    const top = new Vector3(-3.3, 3.55, 0);
    const bot = new Vector3(0.3, 1.45, 0);
    const dir = new Vector3().subVectors(bot, top);
    const len = dir.length();
    dir.normalize();
    const normal = new Vector3(-dir.y, dir.x, 0).normalize(); // up-facing
    const width = new Vector3(0, 0, 1);
    const m = new Matrix4().makeBasis(dir, normal, width);
    const q = new Quaternion().setFromRotationMatrix(m);
    const center = new Vector3().addVectors(top, bot).multiplyScalar(0.5);
    this.addBox(len / 2, 0.05, 0.55, center, q, 0.15);

    for (const side of [-1, 1]) {
      const pos = center
        .clone()
        .addScaledVector(normal, 0.05 + 0.18)
        .addScaledVector(width, side * 0.52);
      this.addBox(len / 2, 0.18, 0.03, pos, q, 0.15);
    }
  }

  /** flared square basin the marbles land in */
  private buildBasin(): void {
    const tilt = (20 * Math.PI) / 180;
    for (let side = 0; side < 4; side++) {
      const ang = (side * Math.PI) / 2;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const pos = new Vector3(BASIN_X + ox * (BASIN_A + 0.06), 0.55, oz * (BASIN_A + 0.06));
      // lean the top outward around the rim axis
      const rimAxis = new Vector3(-oz, 0, ox);
      const q = new Quaternion().setFromAxisAngle(rimAxis, -tilt);
      const hx = Math.abs(ox) > 0.5 ? 0.07 : BASIN_A + 0.3;
      const hz = Math.abs(oz) > 0.5 ? 0.07 : BASIN_A + 0.3;
      this.addBox(hx, 0.75, hz, pos, q, 0.4);
    }
  }

  /** spawner: SPAWN_PER_STEP marbles per substep until the target is met */
  preStep(): void {
    if (this.spawned >= this.target) return;
    const sim = this.b.sim;
    const api = sim.api;
    const n = Math.min(SPAWN_PER_STEP, this.target - this.spawned);
    for (let k = 0; k < n; k++) {
      const i = this.spawned;
      const x = this.spawnPos[i * 3] as number;
      const y = this.spawnPos[i * 3 + 1] as number;
      const z = this.spawnPos[i * 3 + 2] as number;
      const body = sim.world.createRigidBody(
        api.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinvel(0, -1, 0)
          .setLinearDamping(0.02)
          .setAngularDamping(0.1),
      );
      sim.world.createCollider(
        api.ColliderDesc.ball(MARBLE_R)
          .setDensity(1.1)
          .setFriction(0.35)
          .setRestitution(0.12)
          .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS),
        body,
      );
      sim.track(body);
      this.color.setRGB(
        this.spawnColors[i * 3] as number,
        this.spawnColors[i * 3 + 1] as number,
        this.spawnColors[i * 3 + 2] as number,
      );
      this.set.add(body, 1, 1, 1, this.color);
      this.spawned++;
    }
  }

  /** reset: clear every marble and let the spawner rain them again */
  launch(): void {
    const sim = this.b.sim;
    for (let i = 0; i < this.set.size; i++) {
      const body = this.set.bodyAt(i);
      if (body !== null) {
        sim.untrack(body);
        sim.world.removeRigidBody(body);
      }
    }
    this.set.clear();
    this.spawned = 0;
  }

  sync(alpha: number): void {
    this.set.sync(this.b.sim, alpha);
  }

  stats(): SceneStats {
    return {
      bodies: STATIC_COUNT + this.spawned,
      extra: { spawned: this.spawned, target: this.target },
    };
  }

  dispose(): void {
    this.set.dispose();
    this.res.dispose();
  }
}
