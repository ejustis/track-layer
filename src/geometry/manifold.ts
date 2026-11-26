import Module from 'manifold-3d';
import type { ManifoldToplevel } from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';

let ready: Promise<ManifoldToplevel> | null = null;

const proc = (globalThis as any).process;
const isNode = !!proc?.versions?.node && typeof (globalThis as any).document === 'undefined' && typeof (globalThis as any).WorkerGlobalScope === 'undefined';

/** Load the manifold WebAssembly module once. Works in the page, in workers and in Node (tests). */
export function getManifold(): Promise<ManifoldToplevel> {
  if (!ready) {
    ready = (async () => {
      const wasm = isNode ? await Module() : await Module({ locateFile: () => wasmUrl });
      wasm.setup();
      return wasm;
    })();
  }
  return ready;
}
