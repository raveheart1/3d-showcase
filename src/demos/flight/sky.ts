/**
 * DEMO 5 sky dome — gradient + sun. The horizon band uniform IS the scene
 * fog color instance, so fogged terrain dissolves into the sky exactly.
 */
import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import type { ResourceTracker } from '../../core/tracker';
import skyVert from './shaders/sky.vert.glsl';
import skyFrag from './shaders/sky.frag.glsl';

export const SKY_RADIUS = 24000;

export class Sky {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;

  constructor(
    tracker: ResourceTracker,
    opts: { zenith: Color; horizon: Color; sunDir: Vector3; sunColor: Color },
  ) {
    this.material = tracker.material(
      new ShaderMaterial({
        vertexShader: skyVert,
        fragmentShader: skyFrag,
        side: BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uZenith: { value: opts.zenith },
          uHorizon: { value: opts.horizon }, // shared with scene.fog.color
          uSunDir: { value: opts.sunDir },
          uSunColor: { value: opts.sunColor },
        },
      }),
    );
    this.mesh = new Mesh(tracker.geometry(new SphereGeometry(SKY_RADIUS, 32, 16)), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  follow(x: number, y: number, z: number): void {
    this.mesh.position.set(x, y, z);
  }
}
