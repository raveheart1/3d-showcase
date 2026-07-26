/**
 * Renderer creation + capability detection.
 * Color management: linear working space end-to-end; the final post pass
 * performs the single sRGB output transform. renderer.toneMapping stays off
 * (tonemapping lives in the post stack), and post shaders do their own
 * conversion, so nothing double-applies.
 */
import {
  NoToneMapping,
  PCFSoftShadowMap,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three';
import type { Capability } from './contract';

export function detectCapabilities(): Record<Capability, boolean> {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  let floatRender = false;
  let floatLinear = false;
  if (gl) {
    floatRender = gl.getExtension('EXT_color_buffer_float') !== null;
    floatLinear = gl.getExtension('OES_texture_float_linear') !== null;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return {
    webgl2: gl !== null,
    'float-render': floatRender,
    'float-linear': floatLinear,
    wasm:
      typeof WebAssembly === 'object' &&
      typeof WebAssembly.instantiate === 'function',
  };
}

export function missingCapabilities(
  caps: Record<Capability, boolean>,
  required: readonly Capability[],
): Capability[] {
  return required.filter((c) => !caps[c]);
}

/** Shared renderer state — applied to the main canvas and poster renderers. */
export function configureRenderer(renderer: WebGLRenderer): void {
  renderer.toneMapping = NoToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.info.autoReset = false; // main loop resets once per frame
  renderer.setClearColor(0x0a0a0c, 1);
}

export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: false, // AA comes from the HDR target's MSAA samples
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true, // screenshots, recording, smoke tests
  });
  configureRenderer(renderer);
  return renderer;
}
