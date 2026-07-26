/**
 * PathTracer — owns the two RGBA32F ping-pong accumulation targets (NEAREST,
 * no depth) and the single trace pass. One step() adds sppPerFrame samples
 * per pixel into the running mean; invalidate() restarts convergence. Every
 * invalidating event in the demo funnels into invalidate() — there is no
 * other reset path. All GL resources go through the demo's ResourceTracker.
 */
import {
  ClampToEdgeWrapping,
  FloatType,
  NearestFilter,
  RGBAFormat,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  type Texture,
} from 'three';
import type { DemoContext } from '../../core/contract';
import type { QualityLevel } from '../../core/quality';
import { FullscreenPass } from '../../post/fullscreen';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import traceFrag from './shaders/trace.frag.glsl';
import type { PathScene } from './scene';

/** samples per pixel per frame */
export const SPP_PER_FRAME: Readonly<Record<QualityLevel, number>> = {
  low: 1,
  medium: 2,
  high: 4,
  ultra: 8,
};

/** path length cap (recompile define) */
export const MAX_BOUNCES: Readonly<Record<QualityLevel, number>> = {
  low: 4,
  medium: 8,
  high: 12,
  ultra: 16,
};

export interface TraceFrame {
  camPos: Vector3;
  camRight: Vector3;
  camUp: Vector3;
  camFwd: Vector3;
  tanHalfFov: number;
  aspect: number;
  aperture: number;
  focusDist: number;
  /** raw-RNG view: renders unaccumulated noise instead of tracing */
  debugRng: boolean;
}

class DoubleTarget {
  read: WebGLRenderTarget;
  write: WebGLRenderTarget;

  constructor(a: WebGLRenderTarget, b: WebGLRenderTarget) {
    this.read = a;
    this.write = b;
  }

  swap(): void {
    const t = this.read;
    this.read = this.write;
    this.write = t;
  }
}

function setV3(u: unknown, v: readonly [number, number, number]): void {
  (u as Vector3).set(v[0], v[1], v[2]);
}

export class PathTracer {
  private ctx: DemoContext;
  private pass: FullscreenPass;
  private matTrace: ShaderMaterial;
  private targets!: DoubleTarget;
  private debugSeed = 0;

  width: number;
  height: number;
  /** per-pixel samples accumulated so far */
  accumulated = 0;
  sppPerFrame: number;
  maxBounces: number;

  constructor(ctx: DemoContext, width: number, height: number, quality: QualityLevel) {
    this.ctx = ctx;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.sppPerFrame = SPP_PER_FRAME[quality];
    this.maxBounces = MAX_BOUNCES[quality];
    this.pass = ctx.tracker.track(new FullscreenPass());
    this.matTrace = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: traceFrag,
        depthTest: false,
        depthWrite: false,
        defines: { MAX_BOUNCES: this.maxBounces },
        uniforms: {
          uPrev: { value: null },
          uAccum: { value: 0 },
          uSpp: { value: 1 },
          uSeed: { value: 0 },
          uDebugRng: { value: 0 },
          uCamPos: { value: new Vector3() },
          uCamRight: { value: new Vector3(1, 0, 0) },
          uCamUp: { value: new Vector3(0, 1, 0) },
          uCamFwd: { value: new Vector3(0, 0, -1) },
          uTanHalfFov: { value: 0.466 },
          uAspect: { value: 1 },
          uAperture: { value: 0 },
          uFocusDist: { value: 2.6 },
          uLamPos: { value: new Vector3() },
          uLamColor: { value: new Vector3(0.8, 0.8, 0.8) },
          uMetPos: { value: new Vector3() },
          uMetColor: { value: new Vector3(0.85, 0.63, 0.36) },
          uMetRough: { value: 0.12 },
          uGlaPos: { value: new Vector3() },
          uGlaColor: { value: new Vector3(1, 1, 1) },
          uGlaDensity: { value: 0.8 },
          uBoxPos: { value: new Vector3() },
          uBoxAngle: { value: 0.35 },
          uBoxColor: { value: new Vector3(0.78, 0.75, 0.68) },
          uLightHalf: { value: 0.45 },
          uLightEmit: { value: new Vector3(14, 13.4, 11.8) },
        },
      }),
    );
    this.buildTargets();
  }

  get texture(): Texture {
    return this.targets.read.texture;
  }

  private makeTarget(w: number, h: number): WebGLRenderTarget {
    return this.ctx.tracker.renderTarget(
      new WebGLRenderTarget(w, h, {
        type: FloatType,
        format: RGBAFormat,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        wrapS: ClampToEdgeWrapping,
        wrapT: ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
      }),
    );
  }

  private buildTargets(): void {
    this.targets = new DoubleTarget(
      this.makeTarget(this.width, this.height),
      this.makeTarget(this.width, this.height),
    );
  }

  /** The one reset path: the next frame's mix weight becomes 1 (overwrite). */
  invalidate(): void {
    this.accumulated = 0;
  }

  resize(w: number, h: number): void {
    const nw = Math.max(1, Math.floor(w));
    const nh = Math.max(1, Math.floor(h));
    if (nw === this.width && nh === this.height) {
      this.invalidate();
      return;
    }
    this.width = nw;
    this.height = nh;
    for (const rt of [this.targets.read, this.targets.write]) {
      this.ctx.tracker.release(rt);
      rt.dispose();
    }
    this.buildTargets();
    this.invalidate();
  }

  /** Quality change: spp table + bounce-cap recompile; targets are untouched. */
  setQuality(level: QualityLevel): void {
    this.sppPerFrame = SPP_PER_FRAME[level];
    const bounces = MAX_BOUNCES[level];
    if (bounces !== this.maxBounces) {
      this.maxBounces = bounces;
      this.matTrace.defines['MAX_BOUNCES'] = bounces;
      this.matTrace.needsUpdate = true;
    }
    this.invalidate();
  }

  /** Repack the scene uniforms from a fresh PathScene. */
  setScene(s: PathScene): void {
    const u = this.matTrace.uniforms;
    setV3(u['uLamPos']!.value, s.lamPos);
    setV3(u['uLamColor']!.value, s.lamColor);
    setV3(u['uMetPos']!.value, s.metPos);
    setV3(u['uMetColor']!.value, s.metColor);
    u['uMetRough']!.value = s.metRough;
    setV3(u['uGlaPos']!.value, s.glaPos);
    setV3(u['uGlaColor']!.value, s.glaColor);
    u['uGlaDensity']!.value = s.glaDensity;
    setV3(u['uBoxPos']!.value, s.boxPos);
    u['uBoxAngle']!.value = s.boxAngle;
    setV3(u['uBoxColor']!.value, s.boxColor);
    u['uLightHalf']!.value = s.lightHalf;
    setV3(u['uLightEmit']!.value, s.lightEmit);
  }

  /** Render one accumulation frame (or one raw-RNG debug frame). */
  step(f: TraceFrame): void {
    const u = this.matTrace.uniforms;
    (u['uCamPos']!.value as Vector3).copy(f.camPos);
    (u['uCamRight']!.value as Vector3).copy(f.camRight);
    (u['uCamUp']!.value as Vector3).copy(f.camUp);
    (u['uCamFwd']!.value as Vector3).copy(f.camFwd);
    u['uTanHalfFov']!.value = f.tanHalfFov;
    u['uAspect']!.value = f.aspect;
    u['uAperture']!.value = f.aperture;
    u['uFocusDist']!.value = f.focusDist;
    if (f.debugRng) {
      u['uDebugRng']!.value = 1;
      u['uSeed']!.value = this.debugSeed++;
      u['uAccum']!.value = 0;
      u['uSpp']!.value = 1;
    } else {
      u['uDebugRng']!.value = 0;
      u['uSeed']!.value = 0;
      u['uAccum']!.value = this.accumulated;
      u['uSpp']!.value = this.sppPerFrame;
    }
    u['uPrev']!.value = this.targets.read.texture;
    this.pass.render(this.ctx.renderer, this.matTrace, this.targets.write);
    this.targets.swap();
    if (!f.debugRng) this.accumulated += this.sppPerFrame;
    this.ctx.renderer.setRenderTarget(null);
  }
}
