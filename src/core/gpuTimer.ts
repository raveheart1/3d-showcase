/**
 * GPU frame timing via EXT_disjoint_timer_query_webgl2. Gracefully absent:
 * when the extension is missing, supported === false and poll() returns null.
 * Results are read back a frame late (queries are async).
 */
import type { WebGLRenderer } from 'three';

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class GpuTimer {
  readonly supported: boolean;
  private gl: WebGL2RenderingContext | null = null;
  private ext: TimerExt | null = null;
  private pending: WebGLQuery[] = [];

  constructor(renderer: WebGLRenderer) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    this.gl = gl;
    this.ext = ext;
    this.supported = ext !== null;
  }

  /** Wrap a frame's worth of GL work. No-op when unsupported. */
  beginFrame(): void {
    if (!this.supported || this.gl === null || this.ext === null) return;
    const query = this.gl.createQuery();
    if (query === null) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.pending.push(query);
  }

  endFrame(): void {
    if (!this.supported || this.gl === null || this.ext === null) return;
    if (this.pending.length === 0) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
  }

  /** ms of the oldest finished query, or null if none ready / unsupported. */
  poll(): number | null {
    if (!this.supported || this.gl === null || this.ext === null) return null;
    const query = this.pending[0];
    if (!query) return null;
    if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) return null;
    this.pending.shift();
    const ns = this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) as number;
    this.gl.deleteQuery(query);
    const disjoint = this.gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    return disjoint ? null : ns / 1e6;
  }

  dispose(): void {
    if (this.gl) {
      for (const q of this.pending) this.gl.deleteQuery(q);
    }
    this.pending = [];
  }
}
