/// <reference lib="webworker" />
import { getManifold } from '../geometry/manifold';
import { buildParts, BuildInput, BuildOutput } from './build';

export type WorkerRequest = { id: number; type: 'build'; input: BuildInput };
export type WorkerResponse =
  | { id: number; type: 'progress'; msg: string; frac: number }
  | { id: number; type: 'done'; output: BuildOutput }
  | { id: number; type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { id, input } = ev.data;
  try {
    const wasm = await getManifold();
    const output = await buildParts(wasm, input, (msg, frac) => ctx.postMessage({ id, type: 'progress', msg, frac } satisfies WorkerResponse));
    const transfer: Transferable[] = [];
    for (const p of output.parts) transfer.push(p.mesh.positions.buffer, p.mesh.indices.buffer);
    ctx.postMessage({ id, type: 'done', output } satisfies WorkerResponse, transfer);
  } catch (e) {
    ctx.postMessage({ id, type: 'error', message: (e as Error).message ?? String(e) } satisfies WorkerResponse);
  }
};
