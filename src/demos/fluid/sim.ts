/**
 * FluidSim — the GPU core of the fluid demo (Stam-style stable fluids).
 * Ping-pong RGBA16F targets; velocity stored in grid-cells/second; dye at
 * 2x sim resolution with temperature in the alpha channel. Every pass is a
 * fullscreen triangle through one shared FullscreenPass; every GL resource
 * is allocated through the demo's ResourceTracker.
 *
 * Per-frame pass order (step()):
 *   1. advect velocity (semi-Lagrangian) + velocity dissipation
 *   2. boundary, buoyancy, pointer/emitter splats
 *   3. curl + vorticity confinement
 *   4. divergence
 *   5. Jacobi pressure solve (cold clear or warm start)
 *   6. gradient subtraction (projection) + boundary
 *   7. advect dye + dye dissipation
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import type { DemoContext } from '../../core/contract';
import { FullscreenPass } from '../../post/fullscreen';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import advectFrag from './shaders/advect.frag.glsl';
import splatFrag from './shaders/splat.frag.glsl';
import curlFrag from './shaders/curl.frag.glsl';
import vorticityFrag from './shaders/vorticity.frag.glsl';
import divergenceFrag from './shaders/divergence.frag.glsl';
import jacobiFrag from './shaders/jacobi.frag.glsl';
import gradientFrag from './shaders/gradient.frag.glsl';
import buoyancyFrag from './shaders/buoyancy.frag.glsl';
import boundaryFrag from './shaders/boundary.frag.glsl';
import clearFrag from './shaders/clear.frag.glsl';

export interface FluidQuality {
  /** velocity / pressure resolution (square) */
  sim: number;
  /** dye resolution (square) */
  dye: number;
  /** Jacobi pressure iterations per frame */
  iters: number;
}

/** One queued injection: velocity force + dye (+ temperature) at a uv point. */
export interface SplatOp {
  x: number;
  y: number;
  /** velocity to add, grid-cells/second */
  dx: number;
  dy: number;
  /** dye color to add */
  r: number;
  g: number;
  b: number;
  /** temperature to add (dye alpha) */
  temp: number;
  /** gaussian radius, domain fraction (pre aspect-correction) */
  radius: number;
}

export interface StepOptions {
  /** vorticity confinement strength epsilon */
  curl: number;
  /** upward force per unit dye density, cells/s^2 */
  buoyancy: number;
  /** upward force per unit temperature, cells/s^2 */
  tempLift: number;
  /** reuse last frame's pressure as the Jacobi starting guess */
  warmStart: boolean;
  /** velocity dissipation rate, 1/s */
  velDecay: number;
  /** dye dissipation rate, 1/s */
  dyeDecay: number;
}

/**
 * Runtime probe: can this context linear-filter an RGBA16F texture? WebGL2
 * makes 16F filtering core, but rather than trust the spec we render a real
 * 2x1 half-float texture sampled exactly between its texels: linear yields
 * 0.5, nearest yields 0 or 1. Any failure answers "no" — the manual bilinear
 * path is always correct, just slower. Raw GL state is restored afterwards
 * and three's state cache is reset.
 */
export function detectHalfFloatLinear(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (gl.getExtension('EXT_color_buffer_float') === null) return false;

  const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const prevProg = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
  const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

  let tex: WebGLTexture | null = null;
  let outTex: WebGLTexture | null = null;
  let fb: WebGLFramebuffer | null = null;
  let prog: WebGLProgram | null = null;
  let supported = false;

  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = gl.createShader(type);
    if (sh === null) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!(gl.getShaderParameter(sh, gl.COMPILE_STATUS) as boolean)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };

  try {
    // 2x1 RGBA16F: texel0.r = 0, texel1.r = 1 (half bits 0x0000 / 0x3C00)
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA16F, 2, 1, 0, gl.RGBA, gl.HALF_FLOAT,
      new Uint16Array([0x0000, 0, 0, 0x3c00, 0x3c00, 0, 0, 0x3c00]),
    );

    outTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, null);

    fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;

    const vs = compile(
      gl.VERTEX_SHADER,
      '#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0.,1.);}',
    );
    const fs = compile(
      gl.FRAGMENT_SHADER,
      '#version 300 es\nprecision highp float;uniform sampler2D uT;out vec4 o;void main(){o=texture(uT,vec2(.5));}',
    );
    if (vs === null || fs === null) return false;
    prog = gl.createProgram();
    if (prog === null) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!(gl.getProgramParameter(prog, gl.LINK_STATUS) as boolean)) return false;

    gl.useProgram(prog);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.viewport(0, 0, 1, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Float32Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
    supported = gl.getError() === gl.NO_ERROR && Math.abs((px[0] ?? 0) - 0.5) < 0.05;
  } catch {
    supported = false;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.useProgram(prevProg);
    gl.viewport(
      prevViewport[0] ?? 0,
      prevViewport[1] ?? 0,
      prevViewport[2] ?? 1,
      prevViewport[3] ?? 1,
    );
    if (fb !== null) gl.deleteFramebuffer(fb);
    if (prog !== null) gl.deleteProgram(prog);
    if (tex !== null) gl.deleteTexture(tex);
    if (outTex !== null) gl.deleteTexture(outTex);
    renderer.state.reset();
  }
  return supported;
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

type Uniforms = ShaderMaterial['uniforms'];

function setVec2(v: { x: number; y: number }, x: number, y: number): void {
  v.x = x;
  v.y = y;
}

function setVec3(v: { x: number; y: number; z: number }, x: number, y: number, z: number): void {
  v.x = x;
  v.y = y;
  v.z = z;
}

export class FluidSim {
  /** true when RGBA16F linear filtering is unavailable (shader bilinear path) */
  readonly manualBilerp: boolean;
  quality: FluidQuality;
  /** canvas w/h — keeps splats round on non-square viewports */
  aspect = 1;

  private ctx: DemoContext;
  private renderer: WebGLRenderer;
  private pass: FullscreenPass;
  private periodic = false;

  private velocity!: DoubleTarget;
  private dye!: DoubleTarget;
  private pressure!: DoubleTarget;
  private obstacles!: DoubleTarget;
  private divergenceRT!: WebGLRenderTarget;
  private curlRT!: WebGLRenderTarget;
  private targets: WebGLRenderTarget[] = [];

  private matAdvect!: ShaderMaterial;
  private matSplat!: ShaderMaterial;
  private matSplatObstacle!: ShaderMaterial;
  private matCurl!: ShaderMaterial;
  private matVorticity!: ShaderMaterial;
  private matDivergence!: ShaderMaterial;
  private matJacobi!: ShaderMaterial;
  private matGradient!: ShaderMaterial;
  private matBuoyancy!: ShaderMaterial;
  private matBoundary!: ShaderMaterial;
  private matClear!: ShaderMaterial;
  private allMats: ShaderMaterial[] = [];

  constructor(ctx: DemoContext, quality: FluidQuality) {
    this.ctx = ctx;
    this.renderer = ctx.renderer;
    this.quality = quality;
    this.manualBilerp = !detectHalfFloatLinear(ctx.renderer);
    this.pass = ctx.tracker.track(new FullscreenPass());
    this.buildMaterials();
    this.buildTargets(quality);
  }

  get dyeTexture(): Texture {
    return this.dye.read.texture;
  }

  get simRes(): number {
    return this.quality.sim;
  }

  get dyeRes(): number {
    return this.quality.dye;
  }

  /* ------------------------------ resources ------------------------------ */

  private makeTarget(size: number): WebGLRenderTarget {
    const filter = this.manualBilerp ? NearestFilter : LinearFilter;
    const wrap = this.periodic ? RepeatWrapping : ClampToEdgeWrapping;
    const rt = new WebGLRenderTarget(size, size, {
      type: HalfFloatType,
      format: RGBAFormat,
      minFilter: filter,
      magFilter: filter,
      wrapS: wrap,
      wrapT: wrap,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.ctx.tracker.renderTarget(rt);
    this.targets.push(rt);
    return rt;
  }

  private buildTargets(q: FluidQuality): void {
    this.velocity = new DoubleTarget(this.makeTarget(q.sim), this.makeTarget(q.sim));
    this.dye = new DoubleTarget(this.makeTarget(q.dye), this.makeTarget(q.dye));
    this.pressure = new DoubleTarget(this.makeTarget(q.sim), this.makeTarget(q.sim));
    this.obstacles = new DoubleTarget(this.makeTarget(q.sim), this.makeTarget(q.sim));
    this.divergenceRT = this.makeTarget(q.sim);
    this.curlRT = this.makeTarget(q.sim);
    this.refreshTexelUniforms();
  }

  /** Quality change: resolution-shifted targets are rebuilt (contents reset). */
  rebuild(q: FluidQuality): void {
    this.quality = q;
    for (const rt of this.targets) {
      this.ctx.tracker.release(rt);
      rt.dispose();
    }
    this.targets = [];
    this.buildTargets(q);
  }

  private makeMat(
    frag: string,
    uniforms: Uniforms,
    extraDefines?: Record<string, number>,
  ): ShaderMaterial {
    const mat = new ShaderMaterial({
      vertexShader: fullscreenVert,
      fragmentShader: frag,
      depthTest: false,
      depthWrite: false,
      defines: {
        PERIODIC: 0,
        MANUAL_BILERP: this.manualBilerp ? 1 : 0,
        OBSTACLE_PAINT: 0,
        ...extraDefines,
      },
      uniforms,
    });
    this.ctx.tracker.material(mat);
    this.allMats.push(mat);
    return mat;
  }

  private buildMaterials(): void {
    this.matAdvect = this.makeMat(advectFrag, {
      uVelocity: { value: null },
      uSource: { value: null },
      uObstacles: { value: null },
      uTexelV: { value: { x: 1, y: 1 } },
      uTexelS: { value: { x: 1, y: 1 } },
      uDt: { value: 0 },
      uDissipation: { value: 1 },
      uMaskObstacle: { value: 0 },
    });
    const splatUniforms = (): Uniforms => ({
      uTarget: { value: null },
      uPoint: { value: { x: 0, y: 0 } },
      uAmount: { value: { x: 0, y: 0, z: 0 } },
      uAmountW: { value: 0 },
      uRadius: { value: 0.005 },
      uAspect: { value: 1 },
    });
    this.matSplat = this.makeMat(splatFrag, splatUniforms());
    this.matSplatObstacle = this.makeMat(splatFrag, splatUniforms(), { OBSTACLE_PAINT: 1 });
    this.matCurl = this.makeMat(curlFrag, {
      uVelocity: { value: null },
      uTexel: { value: { x: 1, y: 1 } },
    });
    this.matVorticity = this.makeMat(vorticityFrag, {
      uVelocity: { value: null },
      uCurl: { value: null },
      uTexel: { value: { x: 1, y: 1 } },
      uEps: { value: 0 },
      uDt: { value: 0 },
    });
    this.matDivergence = this.makeMat(divergenceFrag, {
      uVelocity: { value: null },
      uObstacles: { value: null },
      uTexel: { value: { x: 1, y: 1 } },
    });
    this.matJacobi = this.makeMat(jacobiFrag, {
      uPressure: { value: null },
      uDivergence: { value: null },
      uObstacles: { value: null },
      uTexel: { value: { x: 1, y: 1 } },
    });
    this.matGradient = this.makeMat(gradientFrag, {
      uPressure: { value: null },
      uVelocity: { value: null },
      uObstacles: { value: null },
      uTexel: { value: { x: 1, y: 1 } },
    });
    this.matBuoyancy = this.makeMat(buoyancyFrag, {
      uVelocity: { value: null },
      uDye: { value: null },
      uTexelV: { value: { x: 1, y: 1 } },
      uTexelD: { value: { x: 1, y: 1 } },
      uDt: { value: 0 },
      uSigma: { value: 0 },
      uBeta: { value: 0 },
    });
    this.matBoundary = this.makeMat(boundaryFrag, {
      uVelocity: { value: null },
      uSize: { value: { x: 1, y: 1 } },
    });
    this.matClear = this.makeMat(clearFrag, {
      uTex: { value: null },
      uValue: { value: 0 },
    });
  }

  private refreshTexelUniforms(): void {
    const { sim, dye } = this.quality;
    const ts = 1 / sim;
    const td = 1 / dye;
    setVec2(this.matAdvect.uniforms['uTexelV']!.value, ts, ts);
    setVec2(this.matCurl.uniforms['uTexel']!.value, ts, ts);
    setVec2(this.matVorticity.uniforms['uTexel']!.value, ts, ts);
    setVec2(this.matDivergence.uniforms['uTexel']!.value, ts, ts);
    setVec2(this.matJacobi.uniforms['uTexel']!.value, ts, ts);
    setVec2(this.matGradient.uniforms['uTexel']!.value, ts, ts);
    setVec2(this.matBuoyancy.uniforms['uTexelV']!.value, ts, ts);
    setVec2(this.matBuoyancy.uniforms['uTexelD']!.value, td, td);
    setVec2(this.matBoundary.uniforms['uSize']!.value, sim, sim);
  }

  /** Toroidal boundaries: re-wrap textures and recompile with PERIODIC. */
  setPeriodic(p: boolean): void {
    if (p === this.periodic) return;
    this.periodic = p;
    const wrap = p ? RepeatWrapping : ClampToEdgeWrapping;
    for (const rt of this.targets) {
      rt.texture.wrapS = wrap;
      rt.texture.wrapT = wrap;
    }
    for (const m of this.allMats) {
      m.defines['PERIODIC'] = p ? 1 : 0;
      m.needsUpdate = true;
    }
  }

  /* -------------------------------- clears ------------------------------- */

  private clearInto(target: WebGLRenderTarget, donor: Texture): void {
    const u = this.matClear.uniforms;
    u['uTex']!.value = donor;
    u['uValue']!.value = 0;
    this.pass.render(this.renderer, this.matClear, target);
  }

  private clearDouble(d: DoubleTarget): void {
    this.clearInto(d.write, d.read.texture);
    d.swap();
    this.clearInto(d.write, d.read.texture);
    d.swap();
  }

  /** Zero every field (obstacles included). */
  clearAll(): void {
    this.clearDouble(this.velocity);
    this.clearDouble(this.dye);
    this.clearDouble(this.pressure);
    this.clearDouble(this.obstacles);
    this.clearInto(this.divergenceRT, this.curlRT.texture);
    this.clearInto(this.curlRT, this.divergenceRT.texture);
    this.renderer.setRenderTarget(null);
  }

  clearObstacles(): void {
    this.clearDouble(this.obstacles);
    this.renderer.setRenderTarget(null);
  }

  /* ------------------------------- passes -------------------------------- */

  private applyBoundary(): void {
    if (this.periodic) return;
    const u = this.matBoundary.uniforms;
    u['uVelocity']!.value = this.velocity.read.texture;
    this.pass.render(this.renderer, this.matBoundary, this.velocity.write);
    this.velocity.swap();
  }

  /** One pointer/emitter injection: velocity splat + dye splat. */
  applySplat(s: SplatOp): void {
    const u = this.matSplat.uniforms;
    u['uRadius']!.value = s.radius;
    u['uAspect']!.value = this.aspect;
    setVec2(u['uPoint']!.value, s.x, s.y);

    u['uTarget']!.value = this.velocity.read.texture;
    setVec3(u['uAmount']!.value, s.dx, s.dy, 0);
    u['uAmountW']!.value = 0;
    this.pass.render(this.renderer, this.matSplat, this.velocity.write);
    this.velocity.swap();

    u['uTarget']!.value = this.dye.read.texture;
    setVec3(u['uAmount']!.value, s.r, s.g, s.b);
    u['uAmountW']!.value = s.temp;
    this.pass.render(this.renderer, this.matSplat, this.dye.write);
    this.dye.swap();
  }

  /** Paint solid cells (obstacle mode, right-drag). */
  paintObstacle(x: number, y: number, radius: number): void {
    const u = this.matSplatObstacle.uniforms;
    u['uTarget']!.value = this.obstacles.read.texture;
    setVec2(u['uPoint']!.value, x, y);
    setVec3(u['uAmount']!.value, 1, 0, 0);
    u['uAmountW']!.value = 0;
    u['uRadius']!.value = radius;
    u['uAspect']!.value = this.aspect;
    this.pass.render(this.renderer, this.matSplatObstacle, this.obstacles.write);
    this.obstacles.swap();
  }

  /** Full simulation step; see the file header for the pass order. */
  step(dt: number, splats: readonly SplatOp[], opts: StepOptions): void {
    const r = this.renderer;

    // 1. advect velocity
    {
      const u = this.matAdvect.uniforms;
      u['uVelocity']!.value = this.velocity.read.texture;
      u['uSource']!.value = this.velocity.read.texture;
      u['uObstacles']!.value = this.obstacles.read.texture;
      setVec2(u['uTexelS']!.value, 1 / this.quality.sim, 1 / this.quality.sim);
      u['uDt']!.value = dt;
      u['uDissipation']!.value = 1 / (1 + dt * opts.velDecay);
      u['uMaskObstacle']!.value = 0;
      this.pass.render(r, this.matAdvect, this.velocity.write);
      this.velocity.swap();
    }
    this.applyBoundary();

    // 2a. buoyancy (dye density + temperature lift)
    if (opts.buoyancy > 0 || opts.tempLift > 0) {
      const u = this.matBuoyancy.uniforms;
      u['uVelocity']!.value = this.velocity.read.texture;
      u['uDye']!.value = this.dye.read.texture;
      u['uDt']!.value = dt;
      u['uSigma']!.value = opts.buoyancy;
      u['uBeta']!.value = opts.tempLift;
      this.pass.render(r, this.matBuoyancy, this.velocity.write);
      this.velocity.swap();
    }

    // 2b. forces: pointer + emitter splats
    for (const s of splats) this.applySplat(s);

    // 3. vorticity confinement
    if (opts.curl > 0) {
      {
        const u = this.matCurl.uniforms;
        u['uVelocity']!.value = this.velocity.read.texture;
        this.pass.render(r, this.matCurl, this.curlRT);
      }
      {
        const u = this.matVorticity.uniforms;
        u['uVelocity']!.value = this.velocity.read.texture;
        u['uCurl']!.value = this.curlRT.texture;
        u['uEps']!.value = opts.curl;
        u['uDt']!.value = dt;
        this.pass.render(r, this.matVorticity, this.velocity.write);
        this.velocity.swap();
      }
    }

    // 4. divergence
    {
      const u = this.matDivergence.uniforms;
      u['uVelocity']!.value = this.velocity.read.texture;
      u['uObstacles']!.value = this.obstacles.read.texture;
      this.pass.render(r, this.matDivergence, this.divergenceRT);
    }

    // 5. Jacobi pressure solve
    if (!opts.warmStart) {
      // cold start: pressure.read <- 0 before iterating
      this.clearInto(this.pressure.write, this.pressure.read.texture);
      this.pressure.swap();
    }
    {
      const u = this.matJacobi.uniforms;
      u['uDivergence']!.value = this.divergenceRT.texture;
      u['uObstacles']!.value = this.obstacles.read.texture;
      for (let i = 0; i < this.quality.iters; i++) {
        u['uPressure']!.value = this.pressure.read.texture;
        this.pass.render(r, this.matJacobi, this.pressure.write);
        this.pressure.swap();
      }
    }

    // 6. projection: subtract the pressure gradient
    {
      const u = this.matGradient.uniforms;
      u['uPressure']!.value = this.pressure.read.texture;
      u['uVelocity']!.value = this.velocity.read.texture;
      u['uObstacles']!.value = this.obstacles.read.texture;
      this.pass.render(r, this.matGradient, this.velocity.write);
      this.velocity.swap();
    }
    this.applyBoundary();

    // 7. advect dye
    {
      const u = this.matAdvect.uniforms;
      u['uVelocity']!.value = this.velocity.read.texture;
      u['uSource']!.value = this.dye.read.texture;
      u['uObstacles']!.value = this.obstacles.read.texture;
      setVec2(u['uTexelS']!.value, 1 / this.quality.dye, 1 / this.quality.dye);
      u['uDt']!.value = dt;
      u['uDissipation']!.value = 1 / (1 + dt * opts.dyeDecay);
      u['uMaskObstacle']!.value = 1;
      this.pass.render(r, this.matAdvect, this.dye.write);
      this.dye.swap();
    }

    r.setRenderTarget(null);
  }
}
