/**
 * ResourceTracker — first-class disposal. Demos allocate every GPU resource
 * (geometry / material / texture / render target) through it; one dispose()
 * call tears everything down. Also tracks workers and generic disposables.
 */
import type { BufferGeometry, Material, Texture, WebGLRenderTarget } from 'three';

export interface Disposable {
  dispose(): void;
}

export class ResourceTracker {
  private resources = new Set<Disposable>();
  private workers = new Set<Worker>();
  private disposed = false;

  track<T extends Disposable>(resource: T): T {
    if (this.disposed) {
      resource.dispose();
      throw new Error('ResourceTracker: track() after dispose()');
    }
    this.resources.add(resource);
    return resource;
  }

  geometry<T extends BufferGeometry>(g: T): T {
    return this.track(g);
  }

  material<T extends Material>(m: T): T {
    return this.track(m);
  }

  texture<T extends Texture>(t: T): T {
    return this.track(t);
  }

  renderTarget<T extends WebGLRenderTarget>(rt: T): T {
    return this.track(rt);
  }

  worker(w: Worker): Worker {
    if (this.disposed) {
      w.terminate();
      throw new Error('ResourceTracker: worker() after dispose()');
    }
    this.workers.add(w);
    return w;
  }

  /** remove a resource early (already disposed by hand) */
  release(resource: Disposable): void {
    this.resources.delete(resource);
  }

  get size(): number {
    return this.resources.size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of this.workers) w.terminate();
    this.workers.clear();
    for (const r of this.resources) r.dispose();
    this.resources.clear();
  }
}
