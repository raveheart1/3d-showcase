/**
 * Minimal own orbit controller (no OrbitControls): left-drag rotates, wheel
 * zooms. Critically damped smoothing. Listeners hang off the demo's
 * AbortSignal, so teardown is automatic.
 */
import { MathUtils, PerspectiveCamera, Vector3 } from 'three';

export interface OrbitOptions {
  target?: Vector3;
  radius?: number;
  theta?: number; // azimuth, radians
  phi?: number; // polar from +Y, radians
  minRadius?: number;
  maxRadius?: number;
  signal: AbortSignal;
}

export class OrbitCamera {
  readonly camera: PerspectiveCamera;
  target: Vector3;
  radius: number;
  theta: number;
  phi: number;
  minRadius: number;
  maxRadius: number;

  private goalRadius: number;
  private goalTheta: number;
  private goalPhi: number;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(camera: PerspectiveCamera, dom: HTMLElement, opts: OrbitOptions) {
    this.camera = camera;
    this.target = opts.target?.clone() ?? new Vector3();
    this.radius = opts.radius ?? 4;
    this.theta = opts.theta ?? 0.6;
    this.phi = opts.phi ?? 1.1;
    this.minRadius = opts.minRadius ?? 1.5;
    this.maxRadius = opts.maxRadius ?? 20;
    this.goalRadius = this.radius;
    this.goalTheta = this.theta;
    this.goalPhi = this.phi;

    const signal = opts.signal;
    dom.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        dom.setPointerCapture(e.pointerId);
      },
      { signal },
    );
    dom.addEventListener(
      'pointermove',
      (e) => {
        if (!this.dragging) return;
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        this.goalTheta -= dx * 0.006;
        this.goalPhi = MathUtils.clamp(this.goalPhi - dy * 0.006, 0.05, Math.PI - 0.05);
      },
      { signal },
    );
    dom.addEventListener(
      'pointerup',
      (e) => {
        this.dragging = false;
        if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
      },
      { signal },
    );
    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const scale = Math.exp(e.deltaY * 0.001);
        this.goalRadius = MathUtils.clamp(
          this.goalRadius * scale,
          this.minRadius,
          this.maxRadius,
        );
      },
      { signal, passive: false },
    );
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 12);
    this.theta += (this.goalTheta - this.theta) * k;
    this.phi += (this.goalPhi - this.phi) * k;
    this.radius += (this.goalRadius - this.radius) * k;

    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.radius * sinPhi * Math.sin(this.theta),
      this.target.y + this.radius * Math.cos(this.phi),
      this.target.z + this.radius * sinPhi * Math.cos(this.theta),
    );
    this.camera.lookAt(this.target);
  }

  /** teleport the orbit (current + goal) — scene switches call this */
  snapTo(target: Vector3, radius: number, theta: number, phi: number): void {
    this.target.copy(target);
    this.radius = radius;
    this.theta = theta;
    this.phi = phi;
    this.goalRadius = radius;
    this.goalTheta = theta;
    this.goalPhi = phi;
    this.update(0);
  }
}
