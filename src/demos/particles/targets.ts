/**
 * TargetLibrary — owns the two RGBA32F DataTextures that hold per-particle
 * morph targets, and the WorkerPool that fills them. Morph flow:
 *
 *   settled:  the velocity shader samples frontTex for BOTH endpoints
 *   beginMorph(data): new points uploaded into the back slot; the shader
 *             samples frontTex (source) and backTex (destination)
 *   settleMorph():    front = back; the shader samples frontTex twice again
 *
 * The demo's velocity shader lerps A -> B with a per-particle delay, so this
 * class never touches GL state beyond texture uploads. Both textures are
 * tracked by the demo's ResourceTracker; the pool is terminated via
 * terminate() (hung off ctx.signal by the demo).
 */
import {
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
  type Texture,
} from 'three';
import type { DemoContext } from '../../core/contract';
import { WorkerPool } from '../../core/workers';
import type { ShapeKind, ShapeReply, ShapeRequest } from './shapes.worker';

export class TargetLibrary {
  private ctx: DemoContext;
  private pool: WorkerPool;
  private slots: [DataTexture, DataTexture];
  private front = 0;
  /** texture edge length; count = size * size */
  size: number;

  constructor(ctx: DemoContext, size: number) {
    this.ctx = ctx;
    this.size = size;
    this.pool = new WorkerPool(
      () => new Worker(new URL('./shapes.worker.ts', import.meta.url), { type: 'module' }),
      1,
    );
    this.slots = [this.makeTexture(size), this.makeTexture(size)];
  }

  /** the settled target — morph source during a morph, both endpoints when settled */
  get frontTex(): Texture {
    return this.slots[this.front] as DataTexture;
  }

  /** the freshly uploaded morph destination — valid after beginMorph */
  get backTex(): Texture {
    return this.slots[1 - this.front] as DataTexture;
  }

  private makeTexture(size: number): DataTexture {
    const tex = new DataTexture(
      new Float32Array(size * size * 4),
      size,
      size,
      RGBAFormat,
      FloatType,
    );
    tex.minFilter = NearestFilter;
    tex.magFilter = NearestFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return this.ctx.tracker.texture(tex);
  }

  /** Worker round-trip; resolves to the packed (x,y,z,1) points or null. */
  async cook(shape: ShapeKind, text: string, seed: number): Promise<Float32Array | null> {
    const req: ShapeRequest = { shape, count: this.size * this.size, seed, text };
    try {
      const reply = await this.pool.exec<ShapeReply>(req);
      if (reply.ok) return reply.data;
      console.warn(`[particles] shape generation failed: ${reply.error}`);
      return null;
    } catch (err) {
      if (!this.ctx.signal.aborted) console.warn('[particles] shape worker error', err);
      return null;
    }
  }

  /** Fill both slots with the same data (initial state / quality rebuild). */
  loadSettled(data: Float32Array): void {
    this.upload(this.slots[this.front] as DataTexture, data);
  }

  /** Upload data into the back slot; sample morphA/morphB until settleMorph. */
  beginMorph(data: Float32Array): void {
    this.upload(this.slots[1 - this.front] as DataTexture, data);
  }

  /** Morph finished: the back slot becomes the settled front. */
  settleMorph(): void {
    this.front = 1 - this.front;
  }

  private upload(tex: DataTexture, data: Float32Array): void {
    const img = tex.image as { data: Float32Array; width: number; height: number };
    img.data = data;
    tex.needsUpdate = true;
  }

  /** Quality change: recreate both slots at the new edge length. */
  setSize(size: number): void {
    if (size === this.size) return;
    for (const tex of this.slots) {
      this.ctx.tracker.release(tex);
      tex.dispose();
    }
    this.size = size;
    this.slots = [this.makeTexture(size), this.makeTexture(size)];
    this.front = 0;
  }

  terminate(): void {
    this.pool.terminate();
  }
}
