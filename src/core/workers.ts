/**
 * Worker pool: hardwareConcurrency - 1 workers (min 2, max 8), promise-based
 * job queue, transferable-object support. One pool per worker script; demos
 * own their pools and terminate them on dispose (via ResourceTracker.worker
 * or ctx.signal).
 */

export interface PoolJob<T> {
  message: unknown;
  transfer: Transferable[];
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function defaultPoolSize(): number {
  const hc = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 4;
  return Math.min(8, Math.max(2, hc - 1));
}

interface Slot {
  worker: Worker;
  busy: boolean;
}

export class WorkerPool {
  readonly size: number;
  private slots: Slot[] = [];
  private queue: PoolJob<unknown>[] = [];
  private current = new Map<Slot, PoolJob<unknown>>();
  private terminated = false;

  constructor(create: () => Worker, size = defaultPoolSize()) {
    this.size = size;
    for (let i = 0; i < size; i++) {
      const worker = create();
      const slot: Slot = { worker, busy: false };
      worker.onmessage = (e: MessageEvent) => {
        slot.busy = false;
        const job = this.current.get(slot);
        this.current.delete(slot);
        job?.resolve(e.data);
        this.pump();
      };
      worker.onerror = (e: ErrorEvent) => {
        slot.busy = false;
        const job = this.current.get(slot);
        this.current.delete(slot);
        job?.reject(e.error ?? new Error(e.message));
        this.pump();
      };
      this.slots.push(slot);
    }
  }

  /** Queue a job; resolves with the worker's posted reply. */
  exec<T = unknown>(message: unknown, transfer: Transferable[] = []): Promise<T> {
    if (this.terminated) {
      return Promise.reject(new Error('WorkerPool: exec() after terminate()'));
    }
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        message,
        transfer,
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.pump();
    });
  }

  get pending(): number {
    return this.queue.length;
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const slot = this.slots.find((s) => !s.busy);
      if (!slot) return;
      const job = this.queue.shift() as PoolJob<unknown>;
      slot.busy = true;
      this.current.set(slot, job);
      slot.worker.postMessage(job.message, job.transfer);
    }
  }

  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    for (const slot of this.slots) slot.worker.terminate();
    this.slots = [];
    const err = new Error('WorkerPool terminated');
    for (const job of this.queue) job.reject(err);
    this.queue = [];
    for (const job of this.current.values()) job.reject(err);
    this.current.clear();
  }
}
