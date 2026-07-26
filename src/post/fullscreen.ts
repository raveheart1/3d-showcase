/**
 * Single fullscreen triangle shared by every post pass. Uses a base Camera
 * (identity matrices); the vertex shader writes clip space directly.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Camera,
  Mesh,
  Scene,
  type Material,
  type WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';

export class FullscreenPass {
  private scene = new Scene();
  private camera = new Camera();
  private mesh: Mesh | null = null;
  private geometry: BufferGeometry;

  constructor() {
    this.geometry = new BufferGeometry();
    this.geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
  }

  render(renderer: WebGLRenderer, material: Material, target: WebGLRenderTarget | null): void {
    if (this.mesh === null || this.mesh.material !== material) {
      if (this.mesh !== null) this.scene.remove(this.mesh);
      this.mesh = new Mesh(this.geometry, material);
      this.mesh.frustumCulled = false;
      this.scene.add(this.mesh);
    }
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.scene.clear();
  }
}
