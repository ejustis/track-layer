import type { BuildInput, BuildOutput } from './build';
import { finaliseLidPins } from './build';
import type { WorkerResponse } from './worker';

/**
 * Runs builds in web workers so the page stays responsive. A full build is split across
 * several workers by tile; each worker repeats the (cheap) terrain fit and builds its share.
 * Starting a new build cancels the previous one.
 */
export class BuildClient {
  private workers: Worker[] = [];
  private seq = 0;

  private runOne(input: BuildInput, onProgress: (msg: string, frac: number) => void): Promise<BuildOutput> {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.workers.push(w);
    const id = ++this.seq;
    return new Promise<BuildOutput>((resolve, reject) => {
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const m = ev.data;
        if (m.id !== id) return;
        if (m.type === 'progress') onProgress(m.msg, m.frac);
        else if (m.type === 'done') resolve(m.output);
        else reject(new Error(m.message));
      };
      w.onerror = (e) => reject(new Error(e.message || 'Worker failed'));
      w.postMessage({ id, type: 'build', input });
    }).finally(() => { w.terminate(); this.workers = this.workers.filter((x) => x !== w); });
  }

  async run(input: BuildInput, onProgress: (msg: string, frac: number) => void, tileIds?: string[]): Promise<BuildOutput> {
    this.cancel();
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1, tileIds?.length ?? 1));
    if (input.previewOnly || input.onlyTiles || !tileIds || n === 1) return this.runOne(input, onProgress);
    // split tiles round-robin so each worker gets a similar mix of edge and centre tiles
    const shares: string[][] = Array.from({ length: n }, () => []);
    tileIds.forEach((t, i) => shares[i % n].push(t));
    const fracs = new Array(n).fill(0);
    const outs = await Promise.all(shares.map((share, k) => this.runOne({ ...input, onlyTiles: share, skipGlobalParts: k > 0 }, (msg, f) => {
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

  cancel() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}
