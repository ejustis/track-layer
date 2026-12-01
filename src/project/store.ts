import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type { Project } from './types';
import type { TriMesh } from '../geometry/mesh';
import { defaultProject } from './defaults';
import type { Snapshot } from './snapshots';

/** Current project schema version; `migrate` upgrades anything older. */
export const SCHEMA_VERSION = 3;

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

/**
 * `.landscape` = zip of project.json plus assets/<id>.bin, and any saved versions as
 * snapshots/index.json (metadata, newest last) plus snapshots/<id>.json (the project).
 */
export function saveLandscape(p: Project, assets: Assets, snapshots: Snapshot[] = []): Uint8Array {
  const files: Record<string, Uint8Array> = { 'project.json': strToU8(JSON.stringify(p, null, 1)) };
  for (const id of referencedAssets(p, snapshots)) {
    const a = assets.get(id);
    if (a) files[`assets/${id}.bin`] = a;
  }
  if (snapshots.length) {
    files['snapshots/index.json'] = strToU8(JSON.stringify(snapshots.map(({ project: _p, ...meta }) => meta), null, 1));
    for (const s of snapshots) files[`snapshots/${s.id}.json`] = strToU8(s.project);
  }
  return zipSync(files, { level: 6 });
}

export function loadLandscape(buf: Uint8Array): { project: Project; assets: Assets; snapshots: Snapshot[] } {
  const files = unzipSync(buf);
  if (!files['project.json']) throw new Error('Not a .landscape project (project.json missing)');
  const project = migrate(JSON.parse(strFromU8(files['project.json'])));
  const assets: Assets = new Map();
  for (const [k, v] of Object.entries(files)) {
    const m = /^assets\/(.+)\.bin$/.exec(k);
    if (m) assets.set(m[1], v);
  }
  const snapshots: Snapshot[] = [];
  if (files['snapshots/index.json']) {
    for (const meta of JSON.parse(strFromU8(files['snapshots/index.json'])) as Omit<Snapshot, 'project'>[]) {
      const body = files[`snapshots/${meta.id}.json`];
      if (body) snapshots.push({ ...meta, project: strFromU8(body) });
    }
  }
  return { project, assets, snapshots };
}

/** Asset ids used by the project and by any saved versions (so restoring one never loses a heightmap or model). */
export function referencedAssets(p: Project, snapshots: Snapshot[] = []): string[] {
  const ids = new Set<string>();
  const add = (q: Pick<Project, 'terrain' | 'models'>) => {
    if (q.terrain?.heightmap?.asset) ids.add(q.terrain.heightmap.asset);
    if (q.terrain?.editsAsset) ids.add(q.terrain.editsAsset);
    for (const m of q.models?.library ?? []) ids.add(m.asset);
  };
  add(p);
  for (const s of snapshots) { try { add(JSON.parse(s.project)); } catch { /* unreadable snapshot: nothing to keep */ } }
  return [...ids];
}

/**
 * Upgrade a saved project: run the step for each schema version it is behind, then fill in any
 * settings added since it was saved from the defaults.
 */
export function migrate(raw: any): Project {
  raw = raw && typeof raw === 'object' ? raw : {};
  const from = typeof raw.version === 'number' ? raw.version : 1;
  // v1 → v2: version becomes a plain number; new fields (scenery areas, preview settings) come from
  // the defaults below. v2 → v3: track grade (older projects keep their flat track: 0 %) and bridge
  // styles (girder unless set). Add later steps as `if (from < 4) { ... }`.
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
  if (from < 3 && raw.fit && typeof raw.fit === 'object' && raw.fit.maxGrade === undefined) raw = { ...raw, fit: { ...raw.fit, maxGrade: 0 } };
  const out = merge(d, raw) as Project;
  if (from > SCHEMA_VERSION) console.warn(`Project schema v${from} is newer than this app (v${SCHEMA_VERSION}); some settings may be ignored.`);
  out.version = Math.max(from, SCHEMA_VERSION);
  return out;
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

export async function autosave(p: Project, assets: Assets, snapshots: Snapshot[] = []): Promise<void> {
  try {
    const db = await openDB();
    const ids = referencedAssets(p, snapshots).filter((id) => assets.has(id));
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(KV, 'readwrite');
      const st = tx.objectStore(KV);
      st.put(JSON.stringify(p), 'project');
      st.put(JSON.stringify(snapshots), 'snapshots');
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

export async function loadAutosave(): Promise<{ project: Project; assets: Assets; snapshots: Snapshot[] } | null> {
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
      const snaps = await req(tx.objectStore(KV).get('snapshots')) as string | undefined;
      db.close();
      return { project: migrate(JSON.parse(json)), assets, snapshots: snaps ? JSON.parse(snaps) : [] };
    }
    const legacy = await req(tx.objectStore(LEGACY).get('current')) as Uint8Array | undefined;
    db.close();
    return legacy ? loadLandscape(legacy) : null;
  } catch {
    return null;
  }
}
