import { unzlibSync } from 'fflate';
import { normalise } from './heightgrid';

export interface RawImage { width: number; height: number; data: Float32Array /* 0..1 */; bitDepth: number }

/**
 * Minimal PNG decoder that keeps 16-bit precision (canvas would reduce it to 8 bits).
 * Supports colour types 0 (grey), 2 (RGB), 3 (palette), 4 (grey+alpha), 6 (RGBA); non-interlaced.
 */
export function decodePNG(buf: ArrayBuffer): RawImage {
  const b = new Uint8Array(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((v, i) => b[i] === v)) throw new Error('Not a PNG file');
  const dv = new DataView(buf);
  let off = 8, width = 0, height = 0, depth = 8, ctype = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  let palette: Uint8Array | null = null;
  while (off < b.length) {
    const len = dv.getUint32(off); const type = String.fromCharCode(...b.subarray(off + 4, off + 8));
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = dv.getUint32(off + 8); height = dv.getUint32(off + 12); depth = b[off + 16]; ctype = b[off + 17]; interlace = b[off + 20]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (interlace) throw new Error('Interlaced PNGs are not supported; re-save without interlacing');
  const total = idat.reduce((s, a) => s + a.length, 0);
  const z = new Uint8Array(total); let p = 0;
  for (const a of idat) { z.set(a, p); p += a.length; }
  const raw = unzlibSync(z);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype as 0 | 2 | 3 | 4 | 6];
  if (!channels) throw new Error(`Unsupported PNG colour type ${ctype}`);
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((width * channels * depth) / 8);
  const pixels = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0, up = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v += a; else if (ft === 2) v += up; else if (ft === 3) v += (a + up) >> 1;
      else if (ft === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[x] = v & 255;
    }
    prev = out;
  }
  const maxv = (1 << depth) - 1;
  const data = new Float32Array(width * height);
  const readSample = (row: number, idx: number) => {
    if (depth === 16) return (pixels[row * stride + idx * 2] << 8) | pixels[row * stride + idx * 2 + 1];
    if (depth === 8) return pixels[row * stride + idx];
    const bitPos = idx * depth, byte = pixels[row * stride + (bitPos >> 3)];
    return (byte >> (8 - depth - (bitPos & 7))) & maxv;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let v: number;
    if (ctype === 0 || ctype === 4) v = readSample(y, x * channels) / maxv;
    else if (ctype === 3) { const k = readSample(y, x) * 3; v = palette ? (0.299 * palette[k] + 0.587 * palette[k + 1] + 0.114 * palette[k + 2]) / 255 : 0; }
    else v = (0.299 * readSample(y, x * channels) + 0.587 * readSample(y, x * channels + 1) + 0.114 * readSample(y, x * channels + 2)) / maxv;
    data[y * width + x] = v;
  }
  return { width, height, data, bitDepth: depth };
}

/** Read the first band of a GeoTIFF (SRTM, USGS 3DEP and similar) as normalised heights. */
export async function decodeGeoTIFF(buf: ArrayBuffer): Promise<RawImage & { minElevation: number; maxElevation: number; pixelSizeM?: number }> {
  const { fromArrayBuffer } = await import('geotiff');
  const tiff = await fromArrayBuffer(buf);
  const img = await tiff.getImage();
  const width = img.getWidth(), height = img.getHeight();
  // Large DEMs are downsampled on read to keep memory reasonable.
  const maxDim = 2048, f = Math.max(1, Math.max(width, height) / maxDim);
  const w = Math.round(width / f), h = Math.round(height / f);
  const rasters = await img.readRasters({ samples: [0], width: w, height: h, interleave: true });
  const nodataStr = img.getGDALNoData();
  const nodata = nodataStr == null ? undefined : Number(nodataStr);
  const arr = rasters as unknown as ArrayLike<number>;
  let min = Infinity, max = -Infinity;
  for (let k = 0; k < arr.length; k++) { const v = arr[k]; if (v === nodata || !Number.isFinite(v) || v < -1000) continue; if (v < min) min = v; if (v > max) max = v; }
  const cleaned = Float64Array.from(arr as ArrayLike<number>, (v) => (v === nodata || v < -1000 ? min : v));
  let pixelSizeM: number | undefined;
  try { const r = img.getResolution(); pixelSizeM = Math.abs(r[0]) * f; } catch { /* no georef */ }
  return { width: w, height: h, data: normalise(cleaned), bitDepth: 32, minElevation: min, maxElevation: max, pixelSizeM };
}

export async function decodeHeightmapFile(name: string, buf: ArrayBuffer): Promise<RawImage> {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return decodeGeoTIFF(buf);
  if (lower.endsWith('.png')) return decodePNG(buf);
  throw new Error('Heightmaps must be PNG (8- or 16-bit greyscale) or GeoTIFF');
}
