/**
 * PostStack — the shared HDR post-processing chain, written from scratch.
 * Demos render into an RGBA16F target; the chain runs, in order, each stage
 * individually togglable:
 *   1. bloom   — threshold + soft knee, 6-mip 13-tap downsample, 9-tap tent
 *                upsample with additive accumulation
 *   2. tonemap — ACES filmic fit | Reinhard | none, exposure
 *   3. chromatic aberration — radial, sub-pixel
 *   4. vignette — smoothstep on radial distance
 *   5. film grain — animated, luminance-dependent
 *   6. output — single sRGB transform + 8x8 Bayer ordered dithering
 */
import {
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  ShaderMaterial,
  WebGLRenderTarget,
  type Camera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { QualityLevel } from '../core/quality';
import { FullscreenPass } from './fullscreen';
import fullscreenVert from '../shaders/post/fullscreen.vert.glsl';
import bloomDownFrag from '../shaders/post/bloom_down.frag.glsl';
import bloomUpFrag from '../shaders/post/bloom_up.frag.glsl';
import tonemapFrag from '../shaders/post/tonemap.frag.glsl';
import chromaticFrag from '../shaders/post/chromatic.frag.glsl';
import vignetteFrag from '../shaders/post/vignette.frag.glsl';
import grainFrag from '../shaders/post/grain.frag.glsl';
import outputFrag from '../shaders/post/output.frag.glsl';

export type TonemapMode = 'aces' | 'reinhard' | 'none';

export interface PostSettings {
  bloom: { enabled: boolean; threshold: number; knee: number; intensity: number; radius: number };
  tonemap: { enabled: boolean; mode: TonemapMode; exposure: number };
  chromaticAberration: { enabled: boolean; strength: number };
  vignette: { enabled: boolean; offset: number; darkness: number };
  grain: { enabled: boolean; intensity: number };
  dither: { enabled: boolean };
}

export function defaultPostSettings(): PostSettings {
  return {
    bloom: { enabled: true, threshold: 1.0, knee: 0.5, intensity: 0.7, radius: 0.85 },
    tonemap: { enabled: true, mode: 'aces', exposure: 1.0 },
    chromaticAberration: { enabled: true, strength: 0.15 },
    vignette: { enabled: true, offset: 0.62, darkness: 0.32 },
    grain: { enabled: true, intensity: 0.016 },
    dither: { enabled: true },
  };
}

const BLOOM_MIPS = 6;
const MSAA_SAMPLES: Readonly<Record<QualityLevel, number>> = {
  low: 0,
  medium: 2,
  high: 4,
  ultra: 4,
};
/** |d·r2| max (screen corner) for the CA normalization, see chromatic.frag */
const CA_RADIAL_MAX = 0.3536;

function makeHdrTarget(w: number, h: number, depth: boolean, samples = 0): WebGLRenderTarget {
  const rt = new WebGLRenderTarget(w, h, {
    type: HalfFloatType,
    format: RGBAFormat,
    colorSpace: NoColorSpace,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: depth,
    stencilBuffer: false,
  });
  if (samples > 0) rt.samples = samples;
  return rt;
}

export class PostStack {
  readonly settings: PostSettings = defaultPostSettings();

  private renderer: WebGLRenderer;
  private width: number;
  private height: number;
  private samples: number;

  private sceneTarget: WebGLRenderTarget;
  private down: WebGLRenderTarget[] = [];
  private up: WebGLRenderTarget[] = [];
  private ldrA: WebGLRenderTarget;
  private ldrB: WebGLRenderTarget;

  private pass = new FullscreenPass();
  private matPrefilter: ShaderMaterial;
  private matDown: ShaderMaterial;
  private matUp: ShaderMaterial;
  private matTonemap: ShaderMaterial;
  private matChromatic: ShaderMaterial;
  private matVignette: ShaderMaterial;
  private matGrain: ShaderMaterial;
  private matOutput: ShaderMaterial;

  constructor(renderer: WebGLRenderer, width: number, height: number, quality: QualityLevel) {
    this.renderer = renderer;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.samples = MSAA_SAMPLES[quality];

    const base = {
      vertexShader: fullscreenVert,
      depthTest: false,
      depthWrite: false,
    } as const;

    this.matPrefilter = new ShaderMaterial({
      ...base,
      fragmentShader: bloomDownFrag,
      defines: { PREFILTER: 1 },
      uniforms: {
        tSrc: { value: null },
        uTexel: { value: { x: 0, y: 0 } },
        uThreshold: { value: 1 },
        uKnee: { value: 0.5 },
      },
    });
    this.matDown = new ShaderMaterial({
      ...base,
      fragmentShader: bloomDownFrag,
      uniforms: { tSrc: { value: null }, uTexel: { value: { x: 0, y: 0 } } },
    });
    this.matUp = new ShaderMaterial({
      ...base,
      fragmentShader: bloomUpFrag,
      uniforms: {
        tHigh: { value: null },
        tLow: { value: null },
        uTexelLow: { value: { x: 0, y: 0 } },
        uRadius: { value: 0.85 },
      },
    });
    this.matTonemap = new ShaderMaterial({
      ...base,
      fragmentShader: tonemapFrag,
      uniforms: {
        tScene: { value: null },
        tBloom: { value: null },
        uBloomIntensity: { value: 0 },
        uExposure: { value: 1 },
        uMode: { value: 0 },
      },
    });
    this.matChromatic = new ShaderMaterial({
      ...base,
      fragmentShader: chromaticFrag,
      uniforms: {
        tSrc: { value: null },
        uStrength: { value: 0.15 },
        uShift: { value: { x: 0, y: 0 } },
      },
    });
    this.matVignette = new ShaderMaterial({
      ...base,
      fragmentShader: vignetteFrag,
      uniforms: {
        tSrc: { value: null },
        uOffset: { value: 0.62 },
        uDarkness: { value: 0.32 },
      },
    });
    this.matGrain = new ShaderMaterial({
      ...base,
      fragmentShader: grainFrag,
      uniforms: {
        tSrc: { value: null },
        uTime: { value: 0 },
        uIntensity: { value: 0.016 },
        uResolution: { value: { x: 1, y: 1 } },
      },
    });
    this.matOutput = new ShaderMaterial({
      ...base,
      fragmentShader: outputFrag,
      uniforms: { tSrc: { value: null }, uDither: { value: 1 } },
    });

    this.sceneTarget = makeHdrTarget(this.width, this.height, true, this.samples);
    this.ldrA = makeHdrTarget(this.width, this.height, false);
    this.ldrB = makeHdrTarget(this.width, this.height, false);
    this.buildMipChain();
  }

  private buildMipChain(): void {
    for (const rt of this.down) rt.dispose();
    for (const rt of this.up) rt.dispose();
    this.down = [];
    this.up = [];
    for (let i = 0; i < BLOOM_MIPS; i++) {
      const w = Math.max(1, this.width >> (i + 1));
      const h = Math.max(1, this.height >> (i + 1));
      this.down.push(makeHdrTarget(w, h, false));
      if (i < BLOOM_MIPS - 1) this.up.push(makeHdrTarget(w, h, false));
    }
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.sceneTarget.setSize(w, h);
    this.ldrA.setSize(w, h);
    this.ldrB.setSize(w, h);
    this.buildMipChain();
  }

  /** Re-initializes only what the level invalidates: scene-target MSAA. */
  setQuality(level: QualityLevel): void {
    const samples = MSAA_SAMPLES[level];
    if (samples === this.samples) return;
    this.samples = samples;
    this.sceneTarget.dispose();
    this.sceneTarget = makeHdrTarget(this.width, this.height, true, samples);
  }

  render(scene: Scene, camera: Camera, time: number): void {
    const r = this.renderer;
    const s = this.settings;

    // 0. scene -> HDR target (linear)
    r.setRenderTarget(this.sceneTarget);
    r.render(scene, camera);

    // 1. bloom mip chain
    let bloomTexture = this.up[0]?.texture ?? null;
    let bloomIntensity = 0;
    if (s.bloom.enabled) {
      const b = s.bloom;
      this.matPrefilter.uniforms['tSrc']!.value = this.sceneTarget.texture;
      setVec2(this.matPrefilter.uniforms['uTexel']!.value, 1 / this.width, 1 / this.height);
      this.matPrefilter.uniforms['uThreshold']!.value = b.threshold;
      this.matPrefilter.uniforms['uKnee']!.value = Math.max(b.knee, 1e-4);
      this.pass.render(r, this.matPrefilter, this.down[0] as WebGLRenderTarget);

      for (let i = 1; i < BLOOM_MIPS; i++) {
        const src = this.down[i - 1] as WebGLRenderTarget;
        const dst = this.down[i] as WebGLRenderTarget;
        this.matDown.uniforms['tSrc']!.value = src.texture;
        setVec2(this.matDown.uniforms['uTexel']!.value, 1 / src.width, 1 / src.height);
        this.pass.render(r, this.matDown, dst);
      }

      let current = this.down[BLOOM_MIPS - 1] as WebGLRenderTarget;
      for (let i = BLOOM_MIPS - 2; i >= 0; i--) {
        const dst = this.up[i] as WebGLRenderTarget;
        this.matUp.uniforms['tHigh']!.value = (this.down[i] as WebGLRenderTarget).texture;
        this.matUp.uniforms['tLow']!.value = current.texture;
        setVec2(this.matUp.uniforms['uTexelLow']!.value, 1 / current.width, 1 / current.height);
        this.matUp.uniforms['uRadius']!.value = b.radius;
        this.pass.render(r, this.matUp, dst);
        current = dst;
      }
      bloomTexture = current.texture;
      bloomIntensity = b.intensity;
    }

    // 2. composite + tonemap into ldrA
    const tm = s.tonemap;
    this.matTonemap.uniforms['tScene']!.value = this.sceneTarget.texture;
    this.matTonemap.uniforms['tBloom']!.value = bloomTexture;
    this.matTonemap.uniforms['uBloomIntensity']!.value = bloomIntensity;
    this.matTonemap.uniforms['uExposure']!.value = tm.exposure;
    this.matTonemap.uniforms['uMode']!.value = !tm.enabled || tm.mode === 'none' ? 2 : tm.mode === 'reinhard' ? 1 : 0;
    this.pass.render(r, this.matTonemap, this.ldrA);

    // 3-5. ping-pong LDR passes
    let read = this.ldrA;
    let write = this.ldrB;
    const swap = () => {
      const t = read;
      read = write;
      write = t;
    };

    if (s.chromaticAberration.enabled) {
      this.matChromatic.uniforms['tSrc']!.value = read.texture;
      this.matChromatic.uniforms['uStrength']!.value = s.chromaticAberration.strength;
      setVec2(
        this.matChromatic.uniforms['uShift']!.value,
        1 / (this.width * CA_RADIAL_MAX),
        1 / (this.height * CA_RADIAL_MAX),
      );
      this.pass.render(r, this.matChromatic, write);
      swap();
    }

    if (s.vignette.enabled) {
      this.matVignette.uniforms['tSrc']!.value = read.texture;
      this.matVignette.uniforms['uOffset']!.value = s.vignette.offset;
      this.matVignette.uniforms['uDarkness']!.value = s.vignette.darkness;
      this.pass.render(r, this.matVignette, write);
      swap();
    }

    if (s.grain.enabled) {
      this.matGrain.uniforms['tSrc']!.value = read.texture;
      this.matGrain.uniforms['uTime']!.value = time;
      this.matGrain.uniforms['uIntensity']!.value = s.grain.intensity;
      setVec2(this.matGrain.uniforms['uResolution']!.value, this.width, this.height);
      this.pass.render(r, this.matGrain, write);
      swap();
    }

    // 6. sRGB output transform (exactly once) + ordered dither
    this.matOutput.uniforms['tSrc']!.value = read.texture;
    this.matOutput.uniforms['uDither']!.value = s.dither.enabled ? 1 : 0;
    this.pass.render(r, this.matOutput, null);
  }

  dispose(): void {
    this.sceneTarget.dispose();
    this.ldrA.dispose();
    this.ldrB.dispose();
    for (const rt of this.down) rt.dispose();
    for (const rt of this.up) rt.dispose();
    this.down = [];
    this.up = [];
    this.matPrefilter.dispose();
    this.matDown.dispose();
    this.matUp.dispose();
    this.matTonemap.dispose();
    this.matChromatic.dispose();
    this.matVignette.dispose();
    this.matGrain.dispose();
    this.matOutput.dispose();
    this.pass.dispose();
  }
}

function setVec2(v: { x: number; y: number }, x: number, y: number): void {
  v.x = x;
  v.y = y;
}
