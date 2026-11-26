import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type { Project } from './types';
import type { TriMesh } from '../geometry/mesh';
import { defaultProject } from './defaults';

/** Binary assets referenced from the project JSON by id (heightmaps, model meshes, brush edits). */
export type Assets = Map<string, Uint8Array>;

export function packMesh(tm: TriMesh): Uint8Array {
  const out = new Uint8Array(8 + tm.positions.byteLength + tm.indices.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, tm.positions.length, true);
  dv.setUint32(4, tm.indices.length, true);
  out.set(new Uint8Array(tm.positions.buffer, tm.positions.byteOffset, tm.positions.byteLength), 8);
  out.set(new Uint8Array(tm.indices.buffer, tm.indices.byteOffset, tm.indices.byteLength), 8 + tm.positions.byteLength);
  return out;
}

export function unpackMesh(b: Uint8Array): TriMesh {
  const copy = b.slice();
  const dv = new DataView(copy.buffer);
  const np = dv.getUint32(0, true), ni = dv.getUint32(4, true);
  return { positions: new Float32Array(copy.buffer, 8, np), indices: new Uint32Array(copy.buffer.slice(8 + np * 4, 8 + np * 4 + ni * 4)) };
}

export function packFloats(a: Float32Array): Uint8Array {
  return new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength));
}

export function unpackFloats(b: Uint8Array): Float32Array {
  return new Float32Array(b.slice().buffer);
}

/** `.landscape` = zip of project.json plus assets/<id>.bin */
export function saveLandscape(p: Project, assets: Assets): Uint8Array {
  const files: Record<string, Uint8Array> = { 'project.json': strToU8(JSON.stringify(p, null, 1)) };
  for (const id of referencedAssets(p)) {
    const a = assets.get(id);
    if (a) files[`assets/${id}.bin`] = a;
  }
  return zipSync(files, { level: 6 });
}

export function loadLandscape(buf: Uint8Array): { project: Project; assets: Assets } {
  const files = unzipSync(buf);
  if (!files['project.json']) throw new Error('Not a .landscape project (project.json missing)');
  const project = migrate(JSON.parse(strFromU8(files['project.json'])));
  const assets: Assets = new Map();
  for (const [k, v] of Object.entries(files)) {
    const m = /^assets\/(.+)\.bin$/.exec(k);
    if (m) assets.set(m[1], v);
  }
  return { project, assets };
}

export function referencedAssets(p: Project): string[] {
  const ids = new Set<string>();
  if (p.terrain.heightmap?.asset) ids.add(p.terrain.heightmap.asset);
  if (p.terrain.editsAsset) ids.add(p.terrain.editsAsset);
  for (const m of p.models.library) ids.add(m.asset);
  return [...ids];
}

/** Fill in any settings added since the file was saved. */
export function migrate(raw: any): Project {
  const d = defaultProject(raw?.scale ?? 'N');
  const merge = (a: any, b: any): any => {
    if (b === undefined) return a;
    if (a && typeof a === 'object' && !Array.isArray(a) && b && typeof b === 'object' && !Array.isArray(b)) {
      const out: any = { ...a };
      for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
      return out;
    }
    return b;
  };
  return merge(d, raw) as Project;
}

// ---------- autosave (IndexedDB) ----------
// The project JSON and each asset are separate records, and an asset is only rewritten when its
// bytes object changes (assets are replaced, never mutated, when they change). Older versions
// stored one zip under 'autosave'/'current'; that is still read once for migration.
const DB = 'train-gen', LEGACY = 'autosave', KV = 'kv';
const written = new Map<string, Uint8Array>();

function openDB(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(LEGACY)) db.createObjectStore(LEGACY);
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

export async function autosave(p: Project, assets: Assets): Promise<void> {
  try {
    const db = await openDB();
    const ids = referencedAssets(p).filter((id) => assets.has(id));
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(KV, 'readwrite');
      const st = tx.objectStore(KV);
      st.put(JSON.stringify(p), 'project');
      for (const id of ids) {
        const a = assets.get(id)!;
        if (written.get(id) !== a) { st.put(a, `asset:${id}`); written.set(id, a); }
      }
      for (const id of [...written.keys()]) if (!ids.includes(id)) { st.delete(`asset:${id}`); written.delete(id); }
      st.put(ids, 'assetIds');
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch (e) {
    console.warn('Autosave failed', e);
  }
}

export async function loadAutosave(): Promise<{ project: Project; assets: Assets } | null> {
  try {
    const db = await openDB();
    const tx = db.transaction([KV, LEGACY], 'readonly');
    const json = await req(tx.objectStore(KV).get('project')) as string | undefined;
    if (json) {
      const ids = (await req(tx.objectStore(KV).get('assetIds')) as string[] | undefined) ?? [];
      const assets: Assets = new Map();
      for (const id of ids) {
        const a = await req(tx.objectStore(KV).get(`asset:${id}`)) as Uint8Array | undefined;
        if (a) { assets.set(id, a); written.set(id, a); }
      }
      db.close();
      return { project: migrate(JSON.parse(json)), assets };
    }
    const legacy = await req(tx.objectStore(LEGACY).get('current')) as Uint8Array | undefined;
    db.close();
    return legacy ? loadLandscape(legacy) : null;
  } catch {
    return null;
  }
}
