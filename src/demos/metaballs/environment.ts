/**
 * Procedural environments for the metaballs demo — zero external assets:
 *
 * - a BackSide dome sphere shaded by env.frag (gradient + sun + softboxes +
 *   hash stars), living in the scene as the visible backdrop
 * - a 128px cubemap baked once at init by rendering that dome with a
 *   CubeCamera (chrome reflections + glass fresnel)
 * - a matcap texture painted at init onto an OffscreenCanvas (dark steel
 *   base, key light upper-left, warm bounce from below, cool rim)
 */
import {
  BackSide,
  CanvasTexture,
  CubeCamera,
  LinearMipmapLinearFilter,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLCubeRenderTarget,
  type CubeTexture,
  type Texture,
} from 'three';
import type { DemoContext } from '../../core/contract';
import envVert from './shaders/env.vert.glsl';
import envFrag from './shaders/env.frag.glsl';

export const SUN_DIR = new Vector3(0.55, 0.38, 0.62).normalize();

/** the visible backdrop dome; also what the cubemap bake sees */
export function createEnvironmentDome(ctx: DemoContext): Mesh {
  const geo = ctx.tracker.geometry(new SphereGeometry(60, 48, 32));
  const mat = ctx.tracker.material(
    new ShaderMaterial({
      vertexShader: envVert,
      fragmentShader: envFrag,
      side: BackSide,
      depthWrite: false,
    }),
  );
  const dome = new Mesh(geo, mat);
  dome.frustumCulled = false;
  dome.renderOrder = -1;
  ctx.scene.add(dome);
  return dome;
}

/** bake the dome into a small cubemap (call once at init, dome-only scene) */
export function bakeCubemap(ctx: DemoContext): CubeTexture {
  const rt = ctx.tracker.renderTarget(
    new WebGLCubeRenderTarget(128, {
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
    }),
  );
  const cubeCam = new CubeCamera(0.5, 120, rt);
  cubeCam.update(ctx.renderer, ctx.scene);
  return rt.texture;
}

/** paint a shaded sphere on a 2D canvas and use it as the matcap */
export function generateMatcap(ctx: DemoContext): Texture {
  const size = 256;
  const canvas = new OffscreenCanvas(size, size);
  const g = canvas.getContext('2d');
  if (g === null) throw new Error('metaballs: no 2d context for matcap');

  // dark steel base with vertical falloff
  const base = g.createRadialGradient(
    size * 0.42,
    size * 0.38,
    size * 0.05,
    size * 0.5,
    size * 0.5,
    size * 0.52,
  );
  base.addColorStop(0, '#8a97a8');
  base.addColorStop(0.45, '#3d4655');
  base.addColorStop(0.8, '#14181f');
  base.addColorStop(1, '#05070a');
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);

  // key light, upper-left
  const key = g.createRadialGradient(
    size * 0.34,
    size * 0.3,
    0,
    size * 0.34,
    size * 0.3,
    size * 0.34,
  );
  key.addColorStop(0, 'rgba(255, 244, 220, 0.95)');
  key.addColorStop(0.25, 'rgba(255, 236, 200, 0.45)');
  key.addColorStop(1, 'rgba(255, 236, 200, 0)');
  g.fillStyle = key;
  g.fillRect(0, 0, size, size);

  // warm bounce from below
  const bounce = g.createRadialGradient(
    size * 0.5,
    size * 0.88,
    0,
    size * 0.5,
    size * 0.88,
    size * 0.42,
  );
  bounce.addColorStop(0, 'rgba(255, 150, 80, 0.35)');
  bounce.addColorStop(1, 'rgba(255, 150, 80, 0)');
  g.fillStyle = bounce;
  g.fillRect(0, 0, size, size);

  // cool rim on the lower-right edge
  const rim = g.createRadialGradient(
    size * 0.82,
    size * 0.72,
    size * 0.1,
    size * 0.82,
    size * 0.72,
    size * 0.5,
  );
  rim.addColorStop(0, 'rgba(90, 160, 255, 0)');
  rim.addColorStop(0.75, 'rgba(90, 160, 255, 0.28)');
  rim.addColorStop(1, 'rgba(90, 160, 255, 0)');
  g.fillStyle = rim;
  g.fillRect(0, 0, size, size);

  const tex = ctx.tracker.texture(new CanvasTexture(canvas));
  tex.colorSpace = SRGBColorSpace;
  return tex;
}
