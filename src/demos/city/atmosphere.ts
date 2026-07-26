/**
 * DEMO 10 atmosphere — shared uniform entries (one {value} object per
 * uniform, spread into every city material so a single update hits all of
 * them), the night sky dome, the screen-space light-shafts pass, and the
 * quality-gated bokeh DoF pass.
 *
 * Light shafts: the scene is rendered into a quarter-res "emissive mask"
 * RT (bright windows/trails are the only strong emitters, so dark building
 * bodies naturally occlude), then a radial blur gathers toward the
 * projected top of the brightest on-screen tower, and the result is
 * composited additively back into the scene on a fullscreen triangle.
 *
 * DoF (medium+): the scene is pre-rendered into a full-res HDR RT with a
 * depth texture; a half-res CoC+bokeh-gather chain blurs it; an opaque
 * fullscreen quad inside the scene composites sharp/blurred by CoC. The
 * shell's own render then draws the scene with that quad on top.
 */
import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoBlending,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import { FullscreenPass } from '../../post/fullscreen';
import type { ResourceTracker } from '../../core/tracker';
import type { TowerSpec } from './layout';
import skyVert from './shaders/sky.vert.glsl';
import skyFrag from './shaders/sky.frag.glsl';
import shaftsFrag from './shaders/shafts.frag.glsl';
import compositeFrag from './shaders/composite.frag.glsl';
import dofCocFrag from './shaders/dof_coc.frag.glsl';
import dofBlurFrag from './shaders/dof_blur.frag.glsl';
import dofCombineFrag from './shaders/dof_combine.frag.glsl';
import fullscreenVert from '../../shaders/post/fullscreen.vert.glsl';

/* ---------------------------- shared uniforms ---------------------------- */

export interface SharedUniforms {
  uCamPos: { value: Vector3 };
  uTime: { value: number };
  uFogLow: { value: Color };
  uFogHigh: { value: Color };
  uFogDensity: { value: number };
  uFogFalloff: { value: number };
  uSkyAmbient: { value: Color };
  uGlowColor: { value: Color };
  [key: string]: { value: unknown };
}

export function createSharedUniforms(): SharedUniforms {
  return {
    uCamPos: { value: new Vector3() },
    uTime: { value: 0 },
    // warm sodium glow pooling near the ground, cold blue haze aloft
    uFogLow: { value: new Color(0.09, 0.06, 0.045) },
    uFogHigh: { value: new Color(0.02, 0.028, 0.05) },
    uFogDensity: { value: 0.0022 },
    uFogFalloff: { value: 0.013 },
    uSkyAmbient: { value: new Color(0.085, 0.11, 0.16) },
    uGlowColor: { value: new Color(0.22, 0.13, 0.07) },
  };
}

/* ---------------------------------- sky ---------------------------------- */

export class Sky {
  readonly mesh: Mesh;

  constructor(tracker: ResourceTracker, shared: SharedUniforms) {
    const material = tracker.material(
      new ShaderMaterial({
        vertexShader: skyVert,
        fragmentShader: skyFrag,
        side: BackSide,
        depthWrite: false,
        uniforms: {
          uCamPos: shared.uCamPos,
          uTime: shared.uTime,
          uZenith: { value: new Color(0.005, 0.008, 0.018) },
          uHorizon: { value: new Color(0.03, 0.036, 0.06) },
          uGlowColor: { value: new Color(0.2, 0.12, 0.062) },
        },
      }),
    );
    const geo = tracker.geometry(new SphereGeometry(2800, 32, 16));
    this.mesh = new Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000; // draw first; everything overwrites it
  }

  follow(x: number, y: number, z: number): void {
    this.mesh.position.set(x, y, z);
  }
}

/* ------------------------------ light shafts ----------------------------- */

function makeHdrRt(w: number, h: number, depth: boolean): WebGLRenderTarget {
  return new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: depth,
    stencilBuffer: false,
  });
}

/** fullscreen triangle geometry for in-scene overlay quads */
export function fullscreenGeometry(tracker: ResourceTracker): BufferGeometry {
  const geo = tracker.geometry(new BufferGeometry());
  geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return geo;
}

export class LightShafts {
  readonly composite: Mesh;
  private maskRT: WebGLRenderTarget | null = null;
  private shaftsRT: WebGLRenderTarget | null = null;
  private matShafts: ShaderMaterial;
  private matComposite: ShaderMaterial;
  private pass = new FullscreenPass();
  private tracker: ResourceTracker;
  private width = 0;
  private height = 0;
  private anchor = { x: 0.5, y: 0.4, strength: 0 };
  private proj = new Vector4();

  constructor(tracker: ResourceTracker) {
    this.tracker = tracker;
    tracker.track(this.pass);
    this.matShafts = tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: shaftsFrag,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          tMask: { value: null },
          uAnchor: { value: { x: 0.5, y: 0.4 } },
          uStrength: { value: 1 },
          uTaps: { value: 24 },
        },
      }),
    );
    this.matComposite = tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: compositeFrag,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        blending: AdditiveBlending,
        uniforms: {
          tShafts: { value: null },
          uIntensity: { value: 1 },
        },
      }),
    );
    this.composite = new Mesh(fullscreenGeometry(tracker), this.matComposite);
    this.composite.frustumCulled = false;
    this.composite.renderOrder = 9000;
  }

  setSize(w: number, h: number): void {
    const qw = Math.max(1, Math.floor(w / 4));
    const qh = Math.max(1, Math.floor(h / 4));
    if (qw === this.width && qh === this.height) return;
    this.width = qw;
    this.height = qh;
    if (this.maskRT !== null) {
      this.tracker.release(this.maskRT);
      this.maskRT.dispose();
    }
    if (this.shaftsRT !== null) {
      this.tracker.release(this.shaftsRT);
      this.shaftsRT.dispose();
    }
    this.maskRT = this.tracker.renderTarget(makeHdrRt(qw, qh, true));
    this.shaftsRT = this.tracker.renderTarget(makeHdrRt(qw, qh, false));
    // rebind immediately — never leave a uniform pointing at a disposed texture
    this.matShafts.uniforms['tMask']!.value = this.maskRT.texture;
    this.matComposite.uniforms['tShafts']!.value = this.shaftsRT.texture;
  }

  /**
   * Renders the occlusion/emissive mask and the radial gather.
   * `hidden` objects are toggled off for the mask render by the caller.
   */
  update(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    towers: readonly TowerSpec[],
    taps: number,
    dt: number,
  ): void {
    if (this.maskRT === null || this.shaftsRT === null) return;

    // anchor: tallest tower top currently on screen (towers sorted desc)
    let targetStrength = 0;
    let tx = this.anchor.x;
    let ty = this.anchor.y;
    for (const t of towers) {
      this.proj.set(t.x, t.h + 3, t.z, 1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
      if (this.proj.w <= 0) continue;
      const nx = this.proj.x / this.proj.w;
      const ny = this.proj.y / this.proj.w;
      const nz = this.proj.z / this.proj.w;
      if (nz < -1 || nz > 1) continue;
      if (nx < -0.9 || nx > 0.9 || ny < -0.9 || ny > 0.95) continue;
      tx = nx * 0.5 + 0.5;
      ty = ny * 0.5 + 0.5;
      targetStrength = 1;
      break;
    }
    const k = Math.min(1, dt * 3);
    this.anchor.x += (tx - this.anchor.x) * k;
    this.anchor.y += (ty - this.anchor.y) * k;
    this.anchor.strength += (targetStrength - this.anchor.strength) * Math.min(1, dt * 2);

    renderer.setRenderTarget(this.maskRT);
    renderer.render(scene, camera);

    const u = this.matShafts.uniforms;
    (u['uAnchor']!.value as { x: number; y: number }).x = this.anchor.x;
    (u['uAnchor']!.value as { x: number; y: number }).y = this.anchor.y;
    u['uStrength']!.value = 5.2 * this.anchor.strength;
    u['uTaps']!.value = taps;
    this.pass.render(renderer, this.matShafts, this.shaftsRT);
    renderer.setRenderTarget(null);
  }

  setVisible(v: boolean): void {
    this.composite.visible = v;
  }
}

/* --------------------------------- DoF ----------------------------------- */

export class DofPass {
  readonly quad: Mesh;
  private sceneRT: WebGLRenderTarget | null = null;
  private cocRT: WebGLRenderTarget | null = null;
  private blurRT: WebGLRenderTarget | null = null;
  private matCoc: ShaderMaterial;
  private matBlur: ShaderMaterial;
  private matCombine: ShaderMaterial;
  private pass = new FullscreenPass();
  private tracker: ResourceTracker;
  private width = 0;
  private height = 0;

  constructor(tracker: ResourceTracker) {
    this.tracker = tracker;
    tracker.track(this.pass);
    const base = {
      vertexShader: fullscreenVert,
      depthTest: false,
      depthWrite: false,
    } as const;
    this.matCoc = tracker.material(
      new ShaderMaterial({
        ...base,
        fragmentShader: dofCocFrag,
        uniforms: {
          tScene: { value: null },
          tDepth: { value: null },
          uFocus: { value: 30 },
          uMaxCoc: { value: 0.02 },
          uNearFar: { value: { x: 0.3, y: 4000 } },
        },
      }),
    );
    this.matBlur = tracker.material(
      new ShaderMaterial({
        ...base,
        fragmentShader: dofBlurFrag,
        uniforms: { tCoc: { value: null } },
      }),
    );
    this.matCombine = tracker.material(
      new ShaderMaterial({
        vertexShader: fullscreenVert,
        fragmentShader: dofCombineFrag,
        depthTest: false,
        depthWrite: false,
        blending: NoBlending,
        uniforms: {
          tScene: { value: null },
          tBlur: { value: null },
          tDepth: { value: null },
          uFocus: { value: 30 },
          uNearFar: { value: { x: 0.3, y: 4000 } },
        },
      }),
    );
    this.quad = new Mesh(fullscreenGeometry(tracker), this.matCombine);
    this.quad.frustumCulled = false;
    this.quad.renderOrder = 9500; // above the shaft composite, below droplets
    this.quad.visible = false;
  }

  setSize(w: number, h: number): void {
    const hw = Math.max(1, Math.floor(w / 2));
    const hh = Math.max(1, Math.floor(h / 2));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    for (const rt of [this.sceneRT, this.cocRT, this.blurRT]) {
      if (rt !== null) {
        this.tracker.release(rt);
        rt.dispose();
      }
    }
    this.sceneRT = this.tracker.renderTarget(makeHdrRt(w, h, true));
    this.sceneRT.depthTexture = new DepthTexture(w, h);
    this.cocRT = this.tracker.renderTarget(makeHdrRt(hw, hh, false));
    this.blurRT = this.tracker.renderTarget(makeHdrRt(hw, hh, false));
    // rebind all uniforms immediately
    this.matCoc.uniforms['tScene']!.value = this.sceneRT.texture;
    this.matCoc.uniforms['tDepth']!.value = this.sceneRT.depthTexture;
    this.matBlur.uniforms['tCoc']!.value = this.cocRT.texture;
    this.matCombine.uniforms['tScene']!.value = this.sceneRT.texture;
    this.matCombine.uniforms['tBlur']!.value = this.blurRT.texture;
    this.matCombine.uniforms['tDepth']!.value = this.sceneRT.depthTexture;
  }

  update(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    focus: number,
  ): void {
    if (this.sceneRT === null || this.cocRT === null || this.blurRT === null) return;
    this.matCoc.uniforms['uFocus']!.value = focus;
    this.matCombine.uniforms['uFocus']!.value = focus;
    renderer.setRenderTarget(this.sceneRT);
    renderer.render(scene, camera);
    this.pass.render(renderer, this.matCoc, this.cocRT);
    this.pass.render(renderer, this.matBlur, this.blurRT);
    renderer.setRenderTarget(null);
  }

  setEnabled(on: boolean): void {
    this.quad.visible = on;
  }
}
