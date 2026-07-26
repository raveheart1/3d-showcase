/**
 * Scene 5 — Fracture. A standing wall slab pre-fractured into ~120 convex
 * shards by 3D Voronoi decomposition (voronoi.ts). Every shard is a FIXED
 * body with a convex-hull collider and its own mesh (baked vertex color) —
 * the wall is watertight and nothing can separate until we say so, which is
 * exactly what makes this more robust than breakable joints.
 *
 * Breaking: contact-force events above the impulse threshold convert the
 * impacted shard to dynamic, then propagate as a decaying BFS through the
 * precomputed centroid-distance graph (edge radius r * 0.55^depth, so the
 * crack front dies out naturally and leaves a ragged crater). No joints are
 * created or removed; a body-type flip is atomic and cannot fail.
 */
import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { SceneResources, bandColor, makeGround } from '../render';
import { fractureSlab, type FractureCell } from '../voronoi';
import { ProjectilePool } from './projectile';
import type { PhysicsScene, SceneBuild, SceneStats } from './types';

const WALL_W = 7.2;
const WALL_H = 4.0;
const WALL_D = 0.5;
const WALL_Y = WALL_H / 2; // bottom of the slab rests on the ground
const SHARD_TARGETS: Record<string, number> = { low: 60, medium: 90, high: 120, ultra: 120 };
const EVENT_THRESHOLD = 4; // N·s collider-level filter (resting weight is ~0.04)
const PROP_FALLOFF = 0.55;
const PROP_MAX_DEPTH = 5;
const PROP_MAX_PER_EVENT = 64;

interface Shard {
  body: RAPIER.RigidBody;
  mesh: Mesh;
  cx: number;
  cy: number;
  cz: number;
  broken: boolean;
}

export class FractureScene implements PhysicsScene {
  readonly name = 'fracture';
  readonly cameraHint = {
    target: [0, 1.9, 0] as [number, number, number],
    radius: 11.5,
    theta: 0.4,
    phi: 1.22,
  };

  private b!: SceneBuild;
  private res!: SceneResources;
  private shards: Shard[] = [];
  private dist = new Float32Array(0); // n x n centroid distances
  private colliderToShard = new Map<number, number>();
  private pool!: ProjectilePool;
  private brokenCount = 0;
  private color = new Color();
  private fireFrom = new Vector3(2.4, 2.9, 8.5);
  private fireDir = new Vector3(-1.0 - 2.4, 1.9 - 2.9, -8.5).normalize();

  build(b: SceneBuild): void {
    this.b = b;
    this.res = new SceneResources(b.ctx);
    const sim = b.sim;
    const api = sim.api;
    makeGround(b.ctx, this.res, sim);

    const target = SHARD_TARGETS[b.quality] ?? 60;
    const cells = fractureSlab(WALL_W, WALL_H, WALL_D, target, b.rng);
    const material = this.res.material(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.04 }),
    );

    for (const cell of cells) {
      this.addShard(cell, material);
    }

    // centroid distance graph for crack propagation
    const n = this.shards.length;
    this.dist = new Float32Array(n * n);
    for (let i = 0; i < n; i++) {
      const a = this.shards[i] as Shard;
      for (let j = i + 1; j < n; j++) {
        const c = this.shards[j] as Shard;
        const d = Math.hypot(a.cx - c.cx, a.cy - c.cy, a.cz - c.cz);
        this.dist[i * n + j] = d;
        this.dist[j * n + i] = d;
      }
    }

    this.pool = new ProjectilePool(this.res, sim);
    this.res.object(this.pool.mesh);
  }

  private addShard(cell: FractureCell, material: MeshStandardMaterial): void {
    const sim = this.b.sim;
    const api = sim.api;
    const desc = api.ColliderDesc.convexHull(cell.hull);
    if (desc === null) return; // degenerate hull — drop the cell

    const wx = cell.cx;
    const wy = cell.cy + WALL_Y;
    const wz = cell.cz;
    const body = sim.world.createRigidBody(
      api.RigidBodyDesc.fixed().setTranslation(wx, wy, wz),
    );
    const collider = sim.world.createCollider(
      desc
        .setDensity(2.0)
        .setFriction(0.8)
        .setRestitution(0.05)
        .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(EVENT_THRESHOLD),
      body,
    );
    sim.track(body);

    const geo = this.res.geometry(new BufferGeometry());
    geo.setAttribute('position', new Float32BufferAttribute(cell.triangles, 3));
    const vertCount = cell.triangles.length / 3;
    const colors = new Float32Array(vertCount * 3);
    bandColor(cell.cy / WALL_H + 0.5, 0.05, this.b.rng, this.color);
    for (let i = 0; i < vertCount; i++) {
      colors[i * 3] = this.color.r;
      colors[i * 3 + 1] = this.color.g;
      colors[i * 3 + 2] = this.color.b;
    }
    geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals(); // non-indexed soup -> flat facet normals

    const mesh = new Mesh(geo, material);
    mesh.position.set(wx, wy, wz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.res.object(mesh);

    this.colliderToShard.set(collider.handle, this.shards.length);
    this.shards.push({ body, mesh, cx: wx, cy: wy, cz: wz, broken: false });
  }

  /** contact impulse above threshold -> convert + propagate */
  onContacts(events: { a: RAPIER.Collider; b: RAPIER.Collider; impulse: number }[]): void {
    const threshold = Number(this.b.params['fractureThreshold'] ?? 60);
    const radius = Number(this.b.params['fractureRadius'] ?? 0.9);
    for (const e of events) {
      if (e.impulse < threshold) continue;
      const ia = this.colliderToShard.get(e.a.handle);
      const ib = this.colliderToShard.get(e.b.handle);
      if (ia !== undefined) this.propagate(ia, radius);
      if (ib !== undefined) this.propagate(ib, radius);
    }
  }

  /** decaying BFS from shard `start`: edge (i->j) at depth d needs dist <= r * falloff^d */
  private propagate(start: number, radius: number): void {
    const n = this.shards.length;
    const first = this.shards[start];
    if (first === undefined || first.broken) return;
    let budget = PROP_MAX_PER_EVENT;
    let queue: [number, number][] = [[start, 0]];
    while (queue.length > 0 && budget > 0) {
      const next: [number, number][] = [];
      for (const [i, depth] of queue) {
        const shard = this.shards[i];
        if (shard === undefined || shard.broken) continue;
        shard.broken = true;
        shard.body.setBodyType(this.b.sim.api.RigidBodyType.Dynamic, true);
        this.brokenCount++;
        budget--;
        if (depth >= PROP_MAX_DEPTH || budget <= 0) continue;
        const r = radius * Math.pow(PROP_FALLOFF, depth);
        for (let j = 0; j < n; j++) {
          const other = this.shards[j] as Shard;
          if (other.broken) continue;
          if ((this.dist[i * n + j] as number) <= r) next.push([j, depth + 1]);
        }
      }
      queue = next;
    }
  }

  launch(): void {
    const mass = Number(this.b.params['projectileMass'] ?? 14);
    const speed = Number(this.b.params['projectileSpeed'] ?? 38);
    this.pool.fire(this.fireFrom, this.fireDir, mass, speed);
  }

  sync(alpha: number): void {
    const sim = this.b.sim;
    for (const shard of this.shards) {
      if (!shard.broken) continue;
      sim.lerp(shard.body, alpha, shard.mesh.position, shard.mesh.quaternion);
    }
    this.pool.sync(sim, alpha);
  }

  stats(): SceneStats {
    return {
      bodies: this.shards.length + this.pool.liveCount + 1,
      extra: { broken: this.brokenCount, shards: this.shards.length },
    };
  }

  dispose(): void {
    this.pool.dispose();
    this.res.dispose();
  }
}
