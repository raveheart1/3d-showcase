/**
 * ParticleSim — the GPGPU core of the particles demo. State lives in two
 * RGBA32F ping-pong pairs (position.xyz+life, velocity.xyz+seed), stepped by
 * fullscreen passes. Per frame, in order:
 *   1. velocity pass  — reads pos.read / vel.read + the two morph-target
 *                       textures, writes vel.write
 *   2. position pass  — reads pos.read / vel.write (fresh velocity),
 *                       writes pos.write
 *   3. ONE explicit swap of both pairs, after every pass of the frame
 * A pass never samples the target it writes to; read/write accessors on
 * DoubleTarget make that structural. All GL resources go through the demo's
 * ResourceTracker.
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
  type WebGLRenderer,
} from 'three';
import type { DemoContext } from '../../core/contract';
import { FullscreenPass } from '../../post/fullscreen';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';
import simInitFrag from './shaders/sim-init.frag.glsl';
import simVelocityFrag from './shaders/sim-velocity.frag.glsl';
import simPositionFrag from './shaders/sim-position.frag.glsl';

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

export interface ParticleStepOptions {
  dt: number;
  morph: number; // 0..1 global progress
  ease: number; // 0..3 (see sim-velocity.frag)
  stagger: number;
  attract: number;
  curlAmp: number;
  curlScale: number;
  curlTime: number;
  drag: number;
  gravity: boolean;
  mouseActive: boolean;
  mouseOrigin: Vector3; // shape-local space
  mouseDir: Vector3;
  mouseStrength: number;
  mouseRadius: number;
}

export class ParticleSim {
  /** velocity + position passes per frame (init passes run only on reseed) */
  readonly passesPerFrame = 2;

  private ctx: DemoContext;
  private renderer: WebGLRenderer;
  private pass: FullscreenPass;
  private pos!: DoubleTarget;
  private vel!: DoubleTarget;
  private targets: WebGLRenderTarget[] = [];

  private matInitPos: ShaderMaterial;
  private matInitVel: ShaderMaterial;
  private matVelocity: ShaderMaterial;
  private matPosition: ShaderMaterial;

  /** texture edge length; count = size * size */
  size: number;

  constructor(ctx: DemoContext, size: number) {
    this.ctx = ctx;
    this.renderer = ctx.renderer;
    this.size = size;
    this.pass = ctx.tracker.track(new FullscreenPass());

    const initUniforms = () => ({
      uTarget: { value: null },
      uTexSize: { value: size },
      uSeed: { value: 0 },
    });
    this.matInitPos = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: simInitFrag,
        depthTest: false,
        depthWrite: false,
        defines: { INIT_VEL: 0 },
        uniforms: initUniforms(),
      }),
    );
    this.matInitVel = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: simInitFrag,
        depthTest: false,
        depthWrite: false,
        defines: { INIT_VEL: 1 },
        uniforms: initUniforms(),
      }),
    );
    this.matVelocity = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: simVelocityFrag,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uPositions: { value: null },
          uVelocities: { value: null },
          uTargetA: { value: null },
          uTargetB: { value: null },
          uDt: { value: 0 },
          uMorph: { value: 1 },
          uEase: { value: 1 },
          uStagger: { value: 0.8 },
          uAttract: { value: 8 },
          uCurlAmp: { value: 0.6 },
          uCurlScale: { value: 0.9 },
          uCurlTime: { value: 0 },
          uDrag: { value: 1.2 },
          uGravity: { value: 0 },
          uMouseOrigin: { value: new Vector3() },
          uMouseDir: { value: new Vector3(0, 0, 1) },
          uMouseStrength: { value: 8 },
          uMouseRadius: { value: 1 },
          uMouseActive: { value: 0 },
        },
      }),
    );
    this.matPosition = ctx.tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: simPositionFrag,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uPositions: { value: null },
          uVelocities: { value: null },
          uDt: { value: 0 },
        },
      }),
    );

    this.buildTargets(size);
  }

  get positionTexture(): Texture {
    return this.pos.read.texture;
  }

  get velocityTexture(): Texture {
    return this.vel.read.texture;
  }

  private makeTarget(size: number): WebGLRenderTarget {
    const rt = new WebGLRenderTarget(size, size, {
      type: FloatType,
      format: RGBAFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.ctx.tracker.renderTarget(rt);
    this.targets.push(rt);
    return rt;
  }

  private buildTargets(size: number): void {
    this.pos = new DoubleTarget(this.makeTarget(size), this.makeTarget(size));
    this.vel = new DoubleTarget(this.makeTarget(size), this.makeTarget(size));
  }

  /** Quality change: resolution-shifted targets are rebuilt and must be
   *  re-seeded (the demo calls initParticles right after). */
  setSize(size: number): void {
    if (size === this.size) return;
    this.size = size;
    for (const rt of this.targets) {
      this.ctx.tracker.release(rt);
      rt.dispose();
    }
    this.targets = [];
    this.buildTargets(size);
    this.matInitPos.uniforms['uTexSize']!.value = size;
    this.matInitVel.uniforms['uTexSize']!.value = size;
  }

  /** (Re)seed both state textures from a target texture. */
  initParticles(target: Texture, seed: number): void {
    for (const mat of [this.matInitPos, this.matInitVel]) {
      mat.uniforms['uTarget']!.value = target;
      mat.uniforms['uSeed']!.value = seed >>> 0;
    }
    this.pass.render(this.renderer, this.matInitPos, this.pos.write);
    this.pass.render(this.renderer, this.matInitVel, this.vel.write);
    this.pos.swap();
    this.vel.swap();
    this.renderer.setRenderTarget(null);
  }

  /** Point the velocity pass at new morph endpoints. */
  setTargets(a: Texture, b: Texture): void {
    this.matVelocity.uniforms['uTargetA']!.value = a;
    this.matVelocity.uniforms['uTargetB']!.value = b;
  }

  /** One simulation step; see the file header for the pass order. */
  step(o: ParticleStepOptions): void {
    // 1. forces -> vel.write (reads pos.read, vel.read, targets)
    {
      const u = this.matVelocity.uniforms;
      u['uPositions']!.value = this.pos.read.texture;
      u['uVelocities']!.value = this.vel.read.texture;
      u['uDt']!.value = o.dt;
      u['uMorph']!.value = o.morph;
      u['uEase']!.value = o.ease;
      u['uStagger']!.value = o.stagger;
      u['uAttract']!.value = o.attract;
      u['uCurlAmp']!.value = o.curlAmp;
      u['uCurlScale']!.value = o.curlScale;
      u['uCurlTime']!.value = o.curlTime;
      u['uDrag']!.value = o.drag;
      u['uGravity']!.value = o.gravity ? 1 : 0;
      (u['uMouseOrigin']!.value as Vector3).copy(o.mouseOrigin);
      (u['uMouseDir']!.value as Vector3).copy(o.mouseDir);
      u['uMouseStrength']!.value = o.mouseStrength;
      u['uMouseRadius']!.value = o.mouseRadius;
      u['uMouseActive']!.value = o.mouseActive ? 1 : 0;
      this.pass.render(this.renderer, this.matVelocity, this.vel.write);
    }

    // 2. integrate -> pos.write (reads pos.read and the FRESH vel.write —
    //    never the target being written)
    {
      const u = this.matPosition.uniforms;
      u['uPositions']!.value = this.pos.read.texture;
      u['uVelocities']!.value = this.vel.write.texture;
      u['uDt']!.value = o.dt;
      this.pass.render(this.renderer, this.matPosition, this.pos.write);
    }

    // 3. explicit swap, after all simulation passes for the frame
    this.vel.swap();
    this.pos.swap();

    this.renderer.setRenderTarget(null);
  }
}
