import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import type { TriMesh } from './mesh';

// ---------- STL ----------
export function writeSTL(tm: TriMesh, name = 'part'): Uint8Array {
  const nt = tm.indices.length / 3;
  const buf = new ArrayBuffer(84 + nt * 50);
  const dv = new DataView(buf);
  const header = `binary STL: ${name}`.slice(0, 79);
  for (let k = 0; k < header.length; k++) dv.setUint8(k, header.charCodeAt(k));
  dv.setUint32(80, nt, true);
  const p = tm.positions;
  for (let t = 0; t < nt; t++) {
    const o = 84 + t * 50;
    const a = tm.indices[t * 3] * 3, b = tm.indices[t * 3 + 1] * 3, c = tm.indices[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    [a, b, c].forEach((v, k) => {
      dv.setFloat32(o + 12 + k * 12, p[v], true);
      dv.setFloat32(o + 16 + k * 12, p[v + 1], true);
      dv.setFloat32(o + 20 + k * 12, p[v + 2], true);
    });
  }
  return new Uint8Array(buf);
}

export function readSTL(buf: ArrayBuffer): TriMesh {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  const nt = b.length >= 84 ? dv.getUint32(80, true) : 0;
  const isBinary = b.length === 84 + nt * 50;
  const pos: number[] = [];
  if (isBinary) {
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const o = 84 + t * 50 + 12 + k * 12;
      pos.push(dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true));
    }
  } else {
    const text = new TextDecoder().decode(b);
    const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) pos.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  }
  const positions = new Float32Array(pos);
  const indices = new Uint32Array(positions.length / 3).map((_, i) => i);
  return { positions, indices };
}

// ---------- OBJ ----------
export function readOBJ(text: string): TriMesh {
  const v: number[] = [];
  const idx: number[] = [];
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'v') v.push(+parts[1], +parts[2], +parts[3]);
    else if (parts[0] === 'f') {
      const n = v.length / 3;
      const f = parts.slice(1).map((s) => { const i = parseInt(s.split('/')[0], 10); return i < 0 ? n + i : i - 1; });
      for (let k = 1; k + 1 < f.length; k++) idx.push(f[0], f[k], f[k + 1]);
    }
  }
  return { positions: new Float32Array(v), indices: new Uint32Array(idx) };
}

// ---------- 3MF ----------
export interface NamedMesh { name: string; mesh: TriMesh }

export function write3MF(objects: NamedMesh[]): Uint8Array {
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!));
  let model = '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n<resources>\n';
  objects.forEach((o, n) => {
    const parts: string[] = [`<object id="${n + 1}" name="${esc(o.name)}" type="model"><mesh><vertices>`];
    const p = o.mesh.positions;
    for (let k = 0; k < p.length; k += 3) parts.push(`<vertex x="${+p[k].toFixed(4)}" y="${+p[k + 1].toFixed(4)}" z="${+p[k + 2].toFixed(4)}"/>`);
    parts.push('</vertices><triangles>');
    const t = o.mesh.indices;
    for (let k = 0; k < t.length; k += 3) parts.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
    parts.push('</triangles></mesh></object>\n');
    model += parts.join('');
  });
  model += '</resources>\n<build>\n';
  objects.forEach((_, n) => { model += `<item objectid="${n + 1}"/>\n`; });
  model += '</build>\n</model>\n';
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(model),
  };
  return zipSync(files, { level: 6 });
}

/** Read all meshes of a 3MF (build items and components, with transforms) into one mesh. */
export function read3MF(buf: ArrayBuffer): TriMesh {
  const files = unzipSync(new Uint8Array(buf));
  const key = Object.keys(files).find((k) => k.toLowerCase().endsWith('.model'));
  if (!key) throw new Error('No 3D model found in 3MF');
  const xml = strFromU8(files[key]);
  const objects = new Map<string, { verts: number[]; tris: number[]; comps: { id: string; m: number[] }[] }>();
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(xml))) {
    const id = /id="([^"]+)"/.exec(om[1])![1];
    const body = om[2];
    const verts: number[] = [], tris: number[] = [], comps: { id: string; m: number[] }[] = [];
    for (const vm of body.matchAll(/<vertex\b[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*z="([^"]+)"/g)) verts.push(+vm[1], +vm[2], +vm[3]);
    for (const tm of body.matchAll(/<triangle\b[^>]*v1="(\d+)"[^>]*v2="(\d+)"[^>]*v3="(\d+)"/g)) tris.push(+tm[1], +tm[2], +tm[3]);
    for (const cm of body.matchAll(/<component\b([^>]*)\/?>/g)) {
      const cid = /objectid="([^"]+)"/.exec(cm[1])![1];
      const tr = /transform="([^"]+)"/.exec(cm[1]);
      comps.push({ id: cid, m: tr ? tr[1].trim().split(/\s+/).map(Number) : [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] });
    }
    objects.set(id, { verts, tris, comps });
  }
  const pos: number[] = [], idx: number[] = [];
  const mul = (a: number[], b: number[]) => {
    // 3MF 3x4 row-major affine: [m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32]
    const A = (r: number, c: number) => a[r * 3 + c], B = (r: number, c: number) => b[r * 3 + c];
    const out: number[] = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += A(r, k) * B(k, c);
      if (r === 3) s += B(3, c);
      out.push(s);
    }
    return out;
  };
  const emit = (id: string, m: number[], depth = 0) => {
    const o = objects.get(id);
    if (!o || depth > 8) return;
    const base = pos.length / 3;
    for (let k = 0; k < o.verts.length; k += 3) {
      const [x, y, z] = [o.verts[k], o.verts[k + 1], o.verts[k + 2]];
      pos.push(x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]);
    }
    for (const t of o.tris) idx.push(base + t);
    for (const c of o.comps) emit(c.id, mul(c.m, m), depth + 1);
  };
  const items = [...xml.matchAll(/<item\b([^>]*)\/?>/g)];
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  if (items.length) {
    for (const it of items) {
      const id = /objectid="([^"]+)"/.exec(it[1])![1];
      const tr = /transform="([^"]+)"/.exec(it[1]);
      emit(id, tr ? tr[1].trim().split(/\s+/).map(Number) : I);
    }
  } else for (const id of objects.keys()) emit(id, I);
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

export function readMeshFile(name: string, buf: ArrayBuffer): TriMesh {
  const n = name.toLowerCase();
  if (n.endsWith('.stl')) return readSTL(buf);
  if (n.endsWith('.obj')) return readOBJ(new TextDecoder().decode(buf));
  if (n.endsWith('.3mf')) return read3MF(buf);
  throw new Error('Models must be STL, 3MF or OBJ');
}
