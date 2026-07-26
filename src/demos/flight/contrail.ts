/**
 * DEMO 5 wingtip contrail — a camera-facing ribbon rebuilt every frame from
 * a ring buffer of emission points. Emitted above 3 G; each segment widens
 * and fades with age (per-vertex alpha), so the trail dies out a few seconds
 * after the pull ends.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  Vector3,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import contrailVert from './shaders/contrail.vert.glsl';
import contrailFrag from './shaders/contrail.frag.glsl';

const MAX_AGE = 4.5; // seconds a segment lives

interface Sample {
  x: number;
  y: number;
  z: number;
  t: number;
}

export class Contrail {
  readonly mesh: Mesh;
  private samples: Sample[] = [];
  private positions: Float32Array;
  private alphas: Float32Array;
  private posAttr: BufferAttribute;
  private alphaAttr: BufferAttribute;
  private readonly capacity: number;

  constructor(tracker: ResourceTracker, capacity: number, color: Color) {
    this.capacity = capacity;
    const geo = tracker.geometry(new BufferGeometry());
    this.positions = new Float32Array(capacity * 2 * 3);
    this.alphas = new Float32Array(capacity * 2);
    this.posAttr = new BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(DynamicDrawUsage);
    this.alphaAttr = new BufferAttribute(this.alphas, 1);
    this.alphaAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    const index = new Uint32Array((capacity - 1) * 6);
    for (let i = 0; i < capacity - 1; i++) {
      const o = i * 6;
      const a = i * 2;
      index[o] = a;
      index[o + 1] = a + 2;
      index[o + 2] = a + 1;
      index[o + 3] = a + 1;
      index[o + 4] = a + 2;
      index[o + 5] = a + 3;
    }
    geo.setIndex(new BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);

    const mat = tracker.material(
      new ShaderMaterial({
        vertexShader: contrailVert,
        fragmentShader: contrailFrag,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        fog: true,
        uniforms: { ...UniformsLib.fog, uColor: { value: color } },
      }),
    );
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  /** push an emission point (called at a fixed rate while G is high) */
  emit(x: number, y: number, z: number, t: number): void {
    const last = this.samples[this.samples.length - 1];
    if (last !== undefined) {
      const dx = x - last.x;
      const dy = y - last.y;
      const dz = z - last.z;
      if (dx * dx + dy * dy + dz * dz < 1.0) return; // min 1 m spacing
    }
    this.samples.push({ x, y, z, t });
    if (this.samples.length > this.capacity) this.samples.shift();
  }

  /** mark all future samples as a new streak (teleport/respawn) */
  breakStreak(): void {
    this.samples = [];
  }

  /** rebuild the camera-facing strip */
  update(camPos: Vector3, now: number): void {
    // drop dead samples
    while (this.samples.length > 0 && now - (this.samples[0] as Sample).t > MAX_AGE) {
      this.samples.shift();
    }
    const n = this.samples.length;
    if (n < 2) {
      this.mesh.geometry.setDrawRange(0, 0);
      return;
    }
    const side = new Vector3();
    const dir = new Vector3();
    const toCam = new Vector3();
    const p = new Vector3();
    for (let i = 0; i < n; i++) {
      const s = this.samples[i] as Sample;
      const prev = this.samples[Math.max(0, i - 1)] as Sample;
      const next = this.samples[Math.min(n - 1, i + 1)] as Sample;
      dir.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
      dir.normalize();
      toCam.set(camPos.x - s.x, camPos.y - s.y, camPos.z - s.z).normalize();
      side.crossVectors(dir, toCam);
      if (side.lengthSq() < 1e-8) side.set(0, 1, 0);
      side.normalize();
      const age = now - s.t;
      const k = 1 - age / MAX_AGE;
      const width = 0.12 + age * 0.3;
      const alpha = k * k * 0.45;
      p.set(s.x, s.y, s.z);
      const o = i * 6;
      this.positions[o] = p.x + side.x * width;
      this.positions[o + 1] = p.y + side.y * width;
      this.positions[o + 2] = p.z + side.z * width;
      this.positions[o + 3] = p.x - side.x * width;
      this.positions[o + 4] = p.y - side.y * width;
      this.positions[o + 5] = p.z - side.z * width;
      this.alphas[i * 2] = alpha;
      this.alphas[i * 2 + 1] = alpha;
    }
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, (n - 1) * 6);
  }
}
