/**
 * Quality ladder: low | medium | high | ultra.
 * - First load: ~500ms micro-benchmark (heavy fragment shader at fixed
 *   resolution) picks the starting level, persisted in localStorage.
 * - A manual override sticks forever (never auto-changed again).
 * - Adaptive fallback: 2s rolling-average FPS < 40 steps down one level
 *   (hysteresis: never steps up, at most one step down per 10s).
 */
import {
  ShaderMaterial,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import { FullscreenPass } from '../post/fullscreen';
import benchmarkFrag from '../shaders/benchmark.frag.glsl';
import fullscreenVert from '../shaders/post/fullscreen.vert.glsl';

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export const QUALITY_LEVELS: readonly QualityLevel[] = ['low', 'medium', 'high', 'ultra'];

/** devicePixelRatio cap per level */
export const DPR_CAPS: Readonly<Record<QualityLevel, number>> = {
  low: 1.0,
  medium: 1.5,
  high: 2.0,
  ultra: 2.0,
};

const STORAGE_KEY = 'showcase.quality.v1';

interface StoredQuality {
  level: QualityLevel;
  manual: boolean;
}

function readStored(): StoredQuality | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredQuality;
    if (QUALITY_LEVELS.includes(parsed.level)) return parsed;
  } catch {
    /* storage unavailable or corrupt */
  }
  return null;
}

function writeStored(entry: StoredQuality): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    /* private mode etc. — non-fatal */
  }
}

/** Render the benchmark shader for ~500ms at 320x180, return measured FPS. */
function measureBenchmarkFps(renderer: WebGLRenderer): Promise<number> {
  const W = 320;
  const H = 180;
  const DURATION_MS = 500;
  const target = new WebGLRenderTarget(W, H, { depthBuffer: false });
  const material = new ShaderMaterial({
    vertexShader: fullscreenVert,
    fragmentShader: benchmarkFrag,
    depthTest: false,
    depthWrite: false,
  });
  const pass = new FullscreenPass();

  return new Promise((resolve) => {
    let frames = 0;
    let start = 0;
    const tick = (now: number) => {
      if (start === 0) start = now;
      pass.render(renderer, material, target);
      frames++;
      const elapsed = now - start;
      // run at least a few frames even if each is very slow
      if (elapsed >= DURATION_MS && frames >= 4) {
        renderer.setRenderTarget(null);
        pass.dispose();
        material.dispose();
        target.dispose();
        resolve((frames / elapsed) * 1000);
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
}

function levelForFps(fps: number): QualityLevel {
  if (fps >= 50) return 'ultra';
  if (fps >= 30) return 'high';
  if (fps >= 15) return 'medium';
  return 'low';
}

export class QualityManager {
  level: QualityLevel;
  /** manual override: never auto-changed again */
  private _manual: boolean;
  private lastStepDownAt = Number.NEGATIVE_INFINITY;

  private constructor(level: QualityLevel, manual: boolean) {
    this.level = level;
    this._manual = manual;
  }

  get manual(): boolean {
    return this._manual;
  }

  static async detect(renderer: WebGLRenderer): Promise<QualityManager> {
    const stored = readStored();
    if (stored) return new QualityManager(stored.level, stored.manual);
    const fps = await measureBenchmarkFps(renderer);
    const level = levelForFps(fps);
    writeStored({ level, manual: false });
    return new QualityManager(level, false);
  }

  /** User picked a level — this sticks and disables all auto changes. */
  setManualLevel(level: QualityLevel): void {
    this.level = level;
    this._manual = true;
    writeStored({ level, manual: true });
  }

  /**
   * Adaptive step-down. Returns the new level if a step happened, else null.
   * Caller supplies the 2s rolling-average FPS and a timestamp.
   */
  tryAdaptiveStepDown(avgFps: number, nowMs: number): QualityLevel | null {
    if (this.manual) return null;
    if (avgFps >= 40) return null;
    if (nowMs - this.lastStepDownAt < 10_000) return null;
    const idx = QUALITY_LEVELS.indexOf(this.level);
    if (idx <= 0) return null;
    this.lastStepDownAt = nowMs;
    const next = QUALITY_LEVELS[idx - 1] as QualityLevel;
    this.level = next;
    writeStored({ level: next, manual: false });
    return next;
  }
}
