/**
 * DEMO 10 street lamps — sodium-vapor point sources spaced along every road
 * corridor (graph edges tile the corridors exactly, so lamps follow the
 * streets by construction). One instanced draw of camera-facing glow
 * billboards at 6 m head height, alternating sides per corridor. Brightness
 * and tint are hashed at build time from the world seed: mostly warm
 * sodium, a few cool-white, a few dead. HDR-bright cores feed both bloom
 * and the light-shaft emissive mask; they also render into the planar
 * reflection RT, which is what makes the wet asphalt glow.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';
import { mulberry32 } from '../../core/rng';
import type { CityLayout, GraphEdge } from './layout';
import type { SharedUniforms } from './atmosphere';
import lampVert from './shaders/lamp.vert.glsl';
import lampFrag from './shaders/lamp.frag.glsl';

const SPACING = 30; // m between lamps along a corridor
const HEAD_Y = 6.0;

const SODIUM: readonly [number, number, number] = [1.0, 0.68, 0.32];
const COOL: readonly [number, number, number] = [0.75, 0.85, 1.0];

export class StreetLamps {
  readonly mesh: Mesh;
  readonly count: number;

  constructor(tracker: ResourceTracker, layout: CityLayout, shared: SharedUniforms, seed: number) {
    const rng = mulberry32(seed >>> 0);

    // first pass: count lamps
    let total = 0;
    for (const e of layout.edges) total += Math.max(1, Math.floor(e.length / SPACING));

    const pos = new Float32Array(total * 3);
    const bright = new Float32Array(total);
    const tint = new Float32Array(total * 3);

    let i = 0;
    for (const e of layout.edges as readonly GraphEdge[]) {
      const n = Math.max(1, Math.floor(e.length / SPACING));
      const dx = (e.bx - e.ax) / e.length;
      const dz = (e.bz - e.az) / e.length;
      const side = e.width / 2 + 0.9; // just off the roadway, over the sidewalk
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        // alternating sides down the corridor
        const s = k % 2 === 0 ? side : -side;
        pos[i * 3] = e.ax + dx * e.length * t + dz * s;
        pos[i * 3 + 1] = HEAD_Y;
        pos[i * 3 + 2] = e.az + dz * e.length * t - dx * s;
        const dead = rng() < 0.06;
        const cool = !dead && rng() < 0.09;
        bright[i] = dead ? 0.04 : 0.8 + rng() * 0.45;
        const c = cool ? COOL : SODIUM;
        tint[i * 3] = c[0];
        tint[i * 3 + 1] = c[1];
        tint[i * 3 + 2] = c[2];
        i++;
      }
    }
    this.count = total;

    const geo = tracker.geometry(new InstancedBufferGeometry());
    geo.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3),
    );
    geo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aPos', new InstancedBufferAttribute(pos, 3));
    geo.setAttribute('aBright', new InstancedBufferAttribute(bright, 1));
    geo.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
    geo.instanceCount = total;

    const mat = tracker.material(
      new ShaderMaterial({
        vertexShader: lampVert,
        fragmentShader: lampFrag,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        uniforms: { uCamPos: shared.uCamPos },
      }),
    );
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
  }
}
