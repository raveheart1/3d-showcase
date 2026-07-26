/**
 * DemoRuntime — the mount harness shared by the main view and the gallery
 * poster generator. Owns: scene, camera, tracker, abort controller, param
 * values, seeded RNG, and a fresh PostStack per mount (its render targets
 * die with the demo).
 */
import { PerspectiveCamera, Scene, type WebGLRenderer } from 'three';
import type {
  AudioAnalyser,
  Demo,
  DemoContext,
  ParamValue,
  ParamValues,
} from './contract';
import { paramDefaults, withPatch } from './params';
import { PostStack } from '../post/PostStack';
import { Rng } from './rng';
import { ResourceTracker } from './tracker';
import type { QualityLevel } from './quality';

export interface RuntimeOptions {
  demo: Demo;
  renderer: WebGLRenderer;
  quality: QualityLevel;
  seed: number;
  /** URL-provided param overrides (already schema-coerced) */
  params?: ParamValues;
  audio: AudioAnalyser;
  width: number;
  height: number;
  dpr: number;
}

export class DemoRuntime {
  readonly demo: Demo;
  readonly seed: number;
  readonly ctx: DemoContext;
  readonly post: PostStack;
  readonly params: ParamValues;

  private abort = new AbortController();
  private tracker = new ResourceTracker();
  private disposed = false;

  private constructor(opts: RuntimeOptions) {
    this.demo = opts.demo;
    this.seed = opts.seed >>> 0;
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, opts.width / Math.max(1, opts.height), 0.05, 500);
    this.post = new PostStack(opts.renderer, opts.width, opts.height, opts.quality);
    this.params = withPatch(paramDefaults(opts.demo.params), opts.params ?? {});

    this.ctx = {
      renderer: opts.renderer,
      scene,
      camera,
      post: this.post,
      quality: opts.quality,
      audio: opts.audio,
      rng: new Rng(this.seed),
      signal: this.abort.signal,
      tracker: this.tracker,
      params: this.params,
    };
  }

  static async mount(opts: RuntimeOptions): Promise<DemoRuntime> {
    const runtime = new DemoRuntime(opts);
    await opts.demo.init(runtime.ctx);
    return runtime;
  }

  update(dt: number, elapsed: number, frame: number): void {
    if (this.disposed) return;
    this.demo.update(dt, elapsed, frame);
  }

  /** Render the scene through the post chain. `time` drives grain animation. */
  render(time: number): void {
    if (this.disposed) return;
    this.post.render(this.ctx.scene, this.ctx.camera, time);
  }

  resize(w: number, h: number, dpr: number): void {
    if (this.disposed) return;
    this.post.setSize(w, h);
    this.ctx.camera.aspect = w / Math.max(1, h);
    this.ctx.camera.updateProjectionMatrix();
    this.demo.resize(w, h, dpr);
  }

  setQuality(level: QualityLevel): void {
    if (this.disposed) return;
    this.ctx.quality = level;
    this.post.setQuality(level);
    this.demo.onQualityChange?.(level);
  }

  /** Shell entry point for edits: mutate value, notify demo. */
  applyParam(key: string, value: ParamValue): void {
    if (this.disposed) return;
    const def = this.demo.params.params.find((d) => d.key === key);
    if (def === undefined || def.kind === 'button') {
      // buttons are stateless: just fire
      this.demo.onParamChange(key, value);
      return;
    }
    this.params[key] = Array.isArray(value) ? [...value] : value;
    this.demo.onParamChange(key, value);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    this.demo.dispose();
    this.tracker.dispose();
    this.post.dispose();
  }
}
