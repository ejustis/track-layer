import type { BuildInput, BuildOutput } from './build';
import { finaliseLidPins } from './build';
import type { WorkerResponse, WorkerRequest } from './worker';
import { perfEnabled } from '../perf';

/** Thrown for a preview request that a newer one replaced. */
export class Superseded extends Error { constructor() { super('superseded'); } }

type Pending = { resolve: (o: BuildOutput) => void; reject: (e: Error) => void; progress?: (msg: string, frac: number) => void };

/** One long-lived worker with request ids, so the WebAssembly engine loads only once. */
class PersistentWorker {
  private w: Worker | null = null;
  private pending = new Map<number, Pending>();
  private static seq = 0;

  private ensure(): Worker {
    if (this.w) return this.w;
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const m = ev.data, p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.progress?.(m.msg, m.frac); return; }
      this.pending.delete(m.id);
      if (m.type === 'done') p.resolve(m.output);
      else if (m.type === 'superseded') p.reject(new Superseded());
      else p.reject(new Error(m.message));
    };
    w.onerror = (e) => { const err = new Error(e.message || 'Worker failed'); for (const p of this.pending.values()) p.reject(err); this.pending.clear(); this.terminate(); };
    this.w = w;
    return w;
  }

  request(input: BuildInput, latestOnly: boolean, progress?: (msg: string, frac: number) => void): Promise<BuildOutput> {
    const id = ++PersistentWorker.seq;
    const w = this.ensure();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, progress });
      w.postMessage({ id, type: 'build', input, latestOnly, perf: perfEnabled() } satisfies WorkerRequest);
    });
  }

  terminate() {
    this.w?.terminate();
    this.w = null;
    for (const p of this.pending.values()) p.reject(new Error('Cancelled'));
    this.pending.clear();
  }
}

/**
 * Runs builds in web workers so the page stays responsive.
 * - Previews go to one persistent worker; the newest request wins.
 * - Full builds are split across a persistent pool by tile index (each worker repeats the cheap
 *   terrain fit and builds every n-th tile). Starting a new build cancels the previous one.
 */
export class BuildClient {
  private previewWorker = new PersistentWorker();
  private pool: PersistentWorker[] = [];

  preview(input: BuildInput): Promise<BuildOutput> {
    return this.previewWorker.request({ ...input, previewOnly: true }, true);
  }

  async run(input: BuildInput, onProgress: (msg: string, frac: number) => void): Promise<BuildOutput> {
    this.cancel();
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    if (input.onlyTiles || input.testFit || n === 1) {
      this.pool[0] ??= new PersistentWorker();
      return this.pool[0].request(input, false, onProgress);
    }
    while (this.pool.length < n) this.pool.push(new PersistentWorker());
    const fracs = new Array(n).fill(0);
    const outs = await Promise.all(this.pool.slice(0, n).map((w, k) => w.request({ ...input, tileShard: { k, n }, skipGlobalParts: k > 0 }, false, (msg, f) => {
      fracs[k] = f;
      onProgress(`${msg} (${n} workers)`, fracs.reduce((a, b) => a + b, 0) / n);
    })));
    const first = outs[0];
    const parts = outs.flatMap((o) => o.parts).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const warnings = [...new Set(outs.flatMap((o) => o.warnings))];
    const lidTiles = outs.flatMap((o) => o.lidTiles);
    const hardware = [...first.hardware];
    finaliseLidPins(parts, hardware, input.lids.pinDiameter);
    return { ...first, parts, warnings, lidTiles, hardware };
  }

  /** Stop a running full build (the only way to abort a manifold job is to end its worker). */
  cancel() {
    for (const w of this.pool) w.terminate();
  }
}
