/**
 * DEMO 5 ring course — floating gates on a deterministic seeded course ahead
 * of the spawn point. Fly through them in order; the timer starts at the
 * first gate, stops at the last, and the best time persists in localStorage.
 */
import { Color, Group, Mesh, MeshBasicMaterial, TorusGeometry, Vector3 } from 'three';
import type { Rng } from '../../core/rng';
import type { ResourceTracker } from '../../core/tracker';

const BEST_KEY = 'showcase.flight.rings.best.v1';
const RING_RADIUS = 18;
const SPACING = 380;

export interface RingsState {
  next: number; // index of the gate to fly through next
  total: number;
  time: number; // running/final time, seconds
  best: number | null;
  running: boolean;
  finished: boolean; // finished at least once since mount
}

interface Gate {
  mesh: Mesh;
  center: Vector3;
  normal: Vector3;
  prevSide: number;
}

export class RingCourse {
  readonly group = new Group();
  private gates: Gate[] = [];
  private matNext: MeshBasicMaterial;
  private matIdle: MeshBasicMaterial;
  private next = 0;
  private time = 0;
  private running = false;
  private finished = false;
  private best: number | null = null;

  constructor(
    tracker: ResourceTracker,
    rng: Rng,
    opts: {
      start: Vector3;
      heading: number;
      count: number;
      accent: Color;
      minY: (x: number, z: number) => number;
    },
  ) {
    this.matNext = tracker.material(
      new MeshBasicMaterial({ color: opts.accent.clone().multiplyScalar(2.4) }),
    );
    this.matIdle = tracker.material(
      new MeshBasicMaterial({ color: opts.accent.clone().multiplyScalar(0.7) }),
    );
    const geo = tracker.geometry(new TorusGeometry(RING_RADIUS, 1.4, 6, 18));

    const fwd = new Vector3(Math.sin(opts.heading), 0, Math.cos(opts.heading));
    const side = new Vector3(fwd.z, 0, -fwd.x);
    for (let i = 0; i < opts.count; i++) {
      const along = (i + 1) * SPACING;
      const lateral = Math.sin(i * 0.9 + rng.next() * 0.8) * 170;
      const x = opts.start.x + fwd.x * along + side.x * lateral;
      const z = opts.start.z + fwd.z * along + side.z * lateral;
      const y = Math.max(
        opts.start.y + Math.sin(i * 0.7 + 1.2) * 140,
        opts.minY(x, z) + 90,
      );
      const center = new Vector3(x, y, z);
      // gate normal points along the course (toward the next point)
      const nextAlong = (i + 2) * SPACING;
      const nextLateral = Math.sin((i + 1) * 0.9 + 0.4) * 170;
      const ahead = new Vector3(
        opts.start.x + fwd.x * nextAlong + side.x * nextLateral - x,
        0,
        opts.start.z + fwd.z * nextAlong + side.z * nextLateral - z,
      ).normalize();
      const mesh = new Mesh(geo, i === 0 ? this.matNext : this.matIdle);
      mesh.position.copy(center);
      mesh.lookAt(center.clone().add(ahead));
      this.group.add(mesh);
      this.gates.push({ mesh, center, normal: ahead, prevSide: 1 });
    }

    try {
      const raw = localStorage.getItem(BEST_KEY);
      if (raw !== null) {
        const v = Number(raw);
        if (Number.isFinite(v) && v > 0) this.best = v;
      }
    } catch {
      /* storage unavailable */
    }
  }

  get state(): RingsState {
    return {
      next: this.next,
      total: this.gates.length,
      time: this.time,
      best: this.best,
      running: this.running,
      finished: this.finished,
    };
  }

  /** reposition every gate's pulse + check the current gate for a pass */
  update(dt: number, aircraft: Vector3, elapsed: number): RingsState {
    if (this.running) this.time += dt;
    const gate = this.gates[this.next];
    if (gate !== undefined) {
      const rel = new Vector3().subVectors(aircraft, gate.center);
      const side = rel.dot(gate.normal);
      const lateral = Math.hypot(
        rel.x - gate.normal.x * side,
        rel.y - gate.normal.y * side,
        rel.z - gate.normal.z * side,
      );
      if (gate.prevSide > 0 && side <= 0 && lateral < RING_RADIUS) {
        // through!
        if (!this.running) this.running = true;
        gate.mesh.material = this.matIdle;
        this.next++;
        const upcoming = this.gates[this.next];
        if (upcoming !== undefined) {
          upcoming.mesh.material = this.matNext;
        } else {
          // course complete
          this.running = false;
          this.finished = true;
          if (this.best === null || this.time < this.best) {
            this.best = this.time;
            try {
              localStorage.setItem(BEST_KEY, String(this.best));
            } catch {
              /* storage unavailable */
            }
          }
        }
      }
      gate.prevSide = side === 0 ? gate.prevSide : Math.sign(side);
      // pulse the active gate
      const s = 1 + 0.05 * Math.sin(elapsed * 3.2);
      gate.mesh.scale.setScalar(s);
    }
    return this.state;
  }

  /** back to gate 1, timer cleared (best persists) */
  reset(): void {
    this.next = 0;
    this.time = 0;
    this.running = false;
    this.finished = false;
    for (const g of this.gates) {
      g.mesh.material = this.matIdle;
      g.prevSide = 1;
    }
    const first = this.gates[0];
    if (first !== undefined) first.mesh.material = this.matNext;
  }
}
