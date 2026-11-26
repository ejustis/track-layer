import { describe, it, expect } from 'vitest';
import { boardFromDXF, boardFromMesh } from '../src/board/import';
import { getManifold } from '../src/geometry/manifold';
import { toTriMesh } from '../src/geometry/mesh';
import { polygonArea } from '../src/core';
import { decodePNG } from '../src/terrain/imports';
import { zlibSync } from 'fflate';

const dxf = (body: string) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;

describe('board import', () => {
  it('reads a closed LWPOLYLINE and a hole circle from DXF', () => {
    const body = `0\nLWPOLYLINE\n70\n1\n10\n0\n20\n0\n10\n800\n20\n0\n10\n800\n20\n500\n10\n0\n20\n500\n` +
      `0\nCIRCLE\n10\n100\n20\n100\n40\n2.5\n`;
    const b = boardFromDXF(dxf(body));
    expect(Math.abs(polygonArea(b.rings[0]))).toBeCloseTo(400000, -1);
    expect(b.holes.length).toBe(1);
    expect(b.holes[0].diameter).toBeCloseTo(5, 0);
  });
  it('chains loose LINEs into a loop', () => {
    const L = (a: number[], c: number[]) => `0\nLINE\n10\n${a[0]}\n20\n${a[1]}\n11\n${c[0]}\n21\n${c[1]}\n`;
    const b = boardFromDXF(dxf(L([0, 0], [300, 0]) + L([300, 0], [300, 200]) + L([0, 200], [300, 200]) + L([0, 200], [0, 0])));
    expect(Math.abs(polygonArea(b.rings[0]))).toBeCloseTo(60000, -1);
  });
  it('finds the top surface of a board mesh, with a pin', async () => {
    const wasm = await getManifold();
    const slab = wasm.Manifold.cube([600, 400, 18]);
    const holed = slab.subtract(wasm.Manifold.cylinder(30, 2.5, 2.5, 24).translate([100, 100, -5]));
    const pinned = holed.add(wasm.Manifold.cylinder(6, 1.5, 1.5, 24).translate([300, 200, 18]));
    const r = boardFromMesh(wasm, toTriMesh(pinned));
    expect(r.method).toBe('top-surface');
    expect(r.topZ).toBeCloseTo(18, 0);
    expect(Math.abs(polygonArea(r.board.rings[0]))).toBeGreaterThan(239000);
    expect(r.board.holes.filter((h) => h.kind === 'hole').length).toBe(1);
    expect(r.board.holes.filter((h) => h.kind === 'pin').length).toBe(1);
  });
});

describe('png decoder', () => {
  it('decodes a 16-bit greyscale PNG', () => {
    const w = 3, h = 2;
    const raw = new Uint8Array(h * (1 + w * 2));
    const vals = [0, 32768, 65535, 1000, 2000, 3000];
    for (let y = 0; y < h; y++) { raw[y * (1 + w * 2)] = 0; for (let x = 0; x < w; x++) { const v = vals[y * w + x]; raw[y * (1 + w * 2) + 1 + x * 2] = v >> 8; raw[y * (1 + w * 2) + 2 + x * 2] = v & 255; } }
    const chunk = (type: string, data: Uint8Array) => {
      const out = new Uint8Array(12 + data.length); const dv = new DataView(out.buffer);
      dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(data, 8); return out;
    };
    const ihdr = new Uint8Array(13); const dv = new DataView(ihdr.buffer); dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 16; ihdr[9] = 0;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array())];
    const buf = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
    const img = decodePNG(buf.buffer);
    expect(img.bitDepth).toBe(16);
    expect(img.data[1]).toBeCloseTo(32768 / 65535, 5);
    expect(img.data[5]).toBeCloseTo(3000 / 65535, 5);
  });
});
