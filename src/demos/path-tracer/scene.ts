/**
 * Scene definition for the path tracer — single source of truth built from
 * the live param values. Consumed twice: packed into trace-shader uniforms
 * (tracer.ts) and intersected on the CPU for click-to-focus (raycastScene,
 * an exact twin of the shader's intersection code, so focus distances match
 * the rendered image exactly). Distances in world units; the Cornell box
 * interior is [-1,1]^3 with the front (z=+1) open.
 */
import { Color } from 'three';
import type { ParamValues, Vec3 } from '../../core/contract';

export const LAM_RADIUS = 0.29;
export const MET_RADIUS = 0.26;
export const GLA_RADIUS = 0.29;
export const BOX_HALF = 0.26;
export const LIGHT_Y = 0.999;
const EPS = 1e-4;

/** warm-white light: intensity scales a fixed 1.0 / 0.956 / 0.84 spectrum */
const LIGHT_SPECTRUM: Vec3 = [1.0, 0.956, 0.84];

export interface PathScene {
  lamPos: Vec3;
  lamColor: Vec3;
  metPos: Vec3;
  metColor: Vec3;
  metRough: number;
  glaPos: Vec3;
  glaColor: Vec3;
  glaDensity: number;
  boxPos: Vec3;
  boxAngle: number; // radians about +Y
  boxColor: Vec3;
  lightHalf: number;
  lightEmit: Vec3;
}

function colorLinear(hex: string): Vec3 {
  const c = new Color(hex); // sRGB hex -> linear working space
  return [c.r, c.g, c.b];
}

export function sceneFromParams(p: Readonly<ParamValues>): PathScene {
  const v3 = (key: string, fb: Vec3): Vec3 => {
    const v = p[key];
    return Array.isArray(v) && v.length === 3 ? [v[0], v[1], v[2]] : ([...fb] as Vec3);
  };
  const num = (key: string, fb: number): number => {
    const v = Number(p[key]);
    return Number.isFinite(v) ? v : fb;
  };
  const col = (key: string, fb: string): Vec3 =>
    colorLinear(typeof p[key] === 'string' ? (p[key] as string) : fb);
  const intensity = num('lightIntensity', 6);
  return {
    lamPos: v3('lamPos', [0.62, -0.71, -0.5]),
    lamColor: col('lamColor', '#cfcbc4'),
    metPos: v3('metPos', [0.35, -0.74, 0.45]),
    metColor: col('metColor', '#d9a05b'),
    metRough: num('metalRough', 0.12),
    glaPos: v3('glaPos', [-0.15, -0.71, 0.15]),
    glaColor: col('glaColor', '#ffffff'),
    glaDensity: num('glassDensity', 0.8),
    boxPos: v3('boxPos', [-0.55, -0.74, -0.45]),
    boxAngle: (num('boxAngle', 20) * Math.PI) / 180,
    boxColor: col('boxColor', '#c8bfae'),
    lightHalf: num('lightSize', 0.45),
    lightEmit: [
      intensity * LIGHT_SPECTRUM[0],
      intensity * LIGHT_SPECTRUM[1],
      intensity * LIGHT_SPECTRUM[2],
    ],
  };
}

/* --------------------------- CPU twin raycast ---------------------------- */

function iSphere(
  ro: Vec3,
  rd: Vec3,
  c: Vec3,
  r: number,
  best: number,
): number {
  const oc: Vec3 = [ro[0] - c[0], ro[1] - c[1], ro[2] - c[2]];
  const b = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
  const cc = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - r * r;
  const h = b * b - cc;
  if (h < 0) return best;
  const sh = Math.sqrt(h);
  let t = -b - sh;
  if (t < EPS) t = -b + sh;
  return t > EPS && t < best ? t : best;
}

/**
 * Nearest hit distance along rd (Infinity on miss). Mirrors the GLSL:
 * five walls, the ceiling light quad, three spheres, the rotated box.
 * Used by click-to-focus only — shading stays on the GPU.
 */
export function raycastScene(s: PathScene, ro: Vec3, rd: Vec3): number {
  let best = Infinity;

  // walls: planes x=-1, x=+1, y=-1, y=+1, z=-1 (front open)
  const wall = (axis: 0 | 1 | 2, c: number): void => {
    const d = rd[axis];
    if (d === 0) return;
    const t = (c - ro[axis]) / d;
    if (t <= EPS || t >= best) return;
    const a = ((axis + 1) % 3) as 0 | 1 | 2;
    const b = ((axis + 2) % 3) as 0 | 1 | 2;
    if (
      Math.abs(ro[a] + rd[a] * t) < 1 &&
      Math.abs(ro[b] + rd[b] * t) < 1
    ) {
      best = t;
    }
  };
  wall(0, -1);
  wall(0, 1);
  wall(1, -1);
  wall(1, 1);
  wall(2, -1);

  // light quad (emissive side faces down)
  if (rd[1] > EPS) {
    const t = (LIGHT_Y - ro[1]) / rd[1];
    if (t > EPS && t < best) {
      if (
        Math.abs(ro[0] + rd[0] * t) <= s.lightHalf &&
        Math.abs(ro[2] + rd[2] * t) <= s.lightHalf
      ) {
        best = t;
      }
    }
  }

  best = iSphere(ro, rd, s.lamPos, LAM_RADIUS, best);
  best = iSphere(ro, rd, s.metPos, MET_RADIUS, best);
  best = iSphere(ro, rd, s.glaPos, GLA_RADIUS, best);

  // rotated box: ray into the local frame, slab test
  {
    const ca = Math.cos(s.boxAngle);
    const sa = Math.sin(s.boxAngle);
    const dx = ro[0] - s.boxPos[0];
    const dy = ro[1] - s.boxPos[1];
    const dz = ro[2] - s.boxPos[2];
    const rol = [ca * dx - sa * dz, dy, sa * dx + ca * dz] as const;
    const rdl = [ca * rd[0] - sa * rd[2], rd[1], sa * rd[0] + ca * rd[2]] as const;
    let tn = -Infinity;
    let tf = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const d = rdl[axis] ?? 0;
      const o = rol[axis] ?? 0;
      const inv = 1 / d;
      let t0 = (-BOX_HALF - o) * inv;
      let t1 = (BOX_HALF - o) * inv;
      if (t0 > t1) [t0, t1] = [t1, t0];
      tn = Math.max(tn, t0);
      tf = Math.min(tf, t1);
    }
    if (tn <= tf && tf > EPS) {
      const t = tn > EPS ? tn : tf;
      if (t < best) best = t;
    }
  }

  return best;
}
