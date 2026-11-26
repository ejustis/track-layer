/// <reference lib="webworker" />
import { getManifold } from '../geometry/manifold';
import { buildParts, BuildInput, BuildOutput } from './build';

/**
 * A long-lived worker: the geometry engine loads once. Requests marked `latestOnly` (live
 * previews) are coalesced: if newer ones arrive while one is running, only the newest runs and
 * the skipped ones are answered with `superseded`.
 */
export type WorkerRequest = { id: number; type: 'build'; input: BuildInput; latestOnly?: boolean; perf?: boolean };
export type WorkerResponse =
  | { id: number; type: 'progress'; msg: string; frac: number }
  | { id: number; type: 'done'; output: BuildOutput }
  | { id: number; type: 'superseded' }
  | { id: number; type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const queue: WorkerRequest[] = [];
let busy = false;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  if (req.perf !== undefined) (globalThis as any).__perf = req.perf;
  if (req.latestOnly) {
    // drop queued previews that this one replaces
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].latestOnly) { ctx.postMessage({ id: queue[i].id, type: 'superseded' } satisfies WorkerResponse); queue.splice(i, 1); }
  }
  queue.push(req);
  // let any other messages already waiting be delivered before choosing what to run
  if (!busy) setTimeout(pump, 0);
};

async function pump() {
  if (busy) return;
  const req = queue.shift();
  if (!req) return;
  busy = true;
  const { id, input } = req;
  try {
    const wasm = await getManifold();
    const output = await buildParts(wasm, input, (msg, frac) => ctx.postMessage({ id, type: 'progress', msg, frac } satisfies WorkerResponse));
    const transfer: Transferable[] = [];
    for (const p of output.parts) transfer.push(p.mesh.positions.buffer, p.mesh.indices.buffer);
    transfer.push(output.fittedGrid.h.buffer);
    ctx.postMessage({ id, type: 'done', output } satisfies WorkerResponse, transfer);
  } catch (e) {
    ctx.postMessage({ id, type: 'error', message: (e as Error).message ?? String(e) } satisfies WorkerResponse);
  }
  busy = false;
  if (queue.length) setTimeout(pump, 0);
}
