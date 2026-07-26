/**
 * DEMO 5 water — one camera-following plane at the water level. Fresnel
 * blend from deep blue to the fog/horizon color (shared instance), two
 * scrolling simplex normal layers, tight sun glint, standard fog.
 */
import { Color, Mesh, PlaneGeometry, ShaderMaterial, UniformsLib, Vector3 } from 'three';
import type { ResourceTracker } from '../../core/tracker';
import { WATER_LEVEL } from './heightfield';
import waterVert from './shaders/water.vert.glsl';
import waterFrag from './shaders/water.frag.glsl';

const WATER_SIZE = 40000;

export class Water {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;

  constructor(
    tracker: ResourceTracker,
    opts: { deep: Color; sky: Color; sunDir: Vector3; sunColor: Color },
  ) {
    this.material = tracker.material(
      new ShaderMaterial({
        vertexShader: waterVert,
        fragmentShader: waterFrag,
        fog: true,
        uniforms: {
          ...UniformsLib.fog,
          uDeep: { value: opts.deep },
          uSky: { value: opts.sky }, // shared with scene.fog.color
          uSunDir: { value: opts.sunDir },
          uSunColor: { value: opts.sunColor },
          uCamPos: { value: new Vector3() },
          uTime: { value: 0 },
        },
      }),
    );
    const geo = tracker.geometry(new PlaneGeometry(WATER_SIZE, WATER_SIZE, 1, 1));
    geo.rotateX(-Math.PI / 2);
    this.mesh = new Mesh(geo, this.material);
    this.mesh.position.y = WATER_LEVEL;
    this.mesh.frustumCulled = false;
  }

  update(camX: number, camZ: number, camY: number, elapsed: number): void {
    this.mesh.position.x = camX;
    this.mesh.position.z = camZ;
    (this.material.uniforms['uCamPos']!.value as Vector3).set(camX, camY, camZ);
    this.material.uniforms['uTime']!.value = elapsed;
  }
}
