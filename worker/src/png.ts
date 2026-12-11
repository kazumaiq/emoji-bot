/** Zero-dependency PNG decoder & lossless encoder powered by native Web CompressionStream/DecompressionStream.
 *
 * Because workerd executes CompressionStream("deflate") / DecompressionStream("deflate")
 * in native C++ zlib, encoding a 100x100 RGBA PNG takes <0.5ms CPU and decoding/encoding
 * 512x512 RGBA PNGs takes only a few milliseconds while keeping Worker bundle size minimal.
 */

import type { RgbaImage } from "./types.ts";

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// Precomputed IEEE 802.3 CRC32 table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  );
}

function writeUint32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

async function zlibCompress(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(input as BufferSource).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  const reader = cs.readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.byteLength;
  }
  await writePromise;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function zlibDecompress(input: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(input as BufferSource).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  const reader = ds.readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLen += value.byteLength;
  }
  await writePromise;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterScanlines(
  raw: Uint8Array,
  offset: number,
  width: number,
  height: number,
  bpp: number,
  stride: number,
): { pixels: Uint8Array; nextOffset: number } {
  const out = new Uint8Array(height * stride);
  let srcPos = offset;
  for (let y = 0; y < height; y++) {
    const filter = raw[srcPos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;

    if (filter === 0) {
      out.set(raw.subarray(srcPos, srcPos + stride), rowStart);
    } else if (filter === 1) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[rowStart + i - bpp] : 0;
        out[rowStart + i] = (raw[srcPos + i] + left) & 0xff;
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) {
        const up = y > 0 ? out[prevStart + i] : 0;
        out[rowStart + i] = (raw[srcPos + i] + up) & 0xff;
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[rowStart + i - bpp] : 0;
        const up = y > 0 ? out[prevStart + i] : 0;
        out[rowStart + i] = (raw[srcPos + i] + ((left + up) >>> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? out[rowStart + i - bpp] : 0;
        const up = y > 0 ? out[prevStart + i] : 0;
        const upLeft = y > 0 && i >= bpp ? out[prevStart + i - bpp] : 0;
        out[rowStart + i] = (raw[srcPos + i] + paethPredictor(left, up, upLeft)) & 0xff;
      }
    } else {
      throw new Error(`Unsupported PNG filter type: ${filter}`);
    }
    srcPos += stride;
  }
  return { pixels: out, nextOffset: srcPos };
}

function samplesPerPixel(colorType: number): number {
  switch (colorType) {
    case 0:
      return 1; // Grayscale
    case 2:
      return 3; // RGB
    case 3:
      return 1; // Indexed
    case 4:
      return 2; // Grayscale + Alpha
    case 6:
      return 4; // RGBA
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function expandRowToRgba(
  src: Uint8Array,
  srcRowStart: number,
  width: number,
  bitDepth: number,
  colorType: number,
  palette: Uint8Array | null,
  trns: Uint8Array | null,
  dst: Uint8ClampedArray,
  dstRowOffset: number,
  xStep: number,
): void {
  const maxVal = (1 << bitDepth) - 1;
  const readSubByte = (rowPos: number, idx: number): number => {
    const bitsPerPixel = bitDepth;
    const bitIndex = idx * bitsPerPixel;
    const byteVal = src[rowPos + (bitIndex >>> 3)];
    const shift = 8 - bitsPerPixel - (bitIndex & 7);
    return (byteVal >>> shift) & maxVal;
  };

  if (colorType === 6 && bitDepth === 8) {
    if (xStep === 1) {
      dst.set(src.subarray(srcRowStart, srcRowStart + width * 4), dstRowOffset);
      return;
    }
    for (let x = 0; x < width; x++) {
      const si = srcRowStart + x * 4;
      const di = dstRowOffset + x * xStep * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3];
    }
    return;
  }

  if (colorType === 2 && bitDepth === 8) {
    const hasTrns = trns !== null && trns.length >= 6;
    const tR = hasTrns ? trns![1] : -1;
    const tG = hasTrns ? trns![3] : -1;
    const tB = hasTrns ? trns![5] : -1;
    for (let x = 0; x < width; x++) {
      const si = srcRowStart + x * 3;
      const di = dstRowOffset + x * xStep * 4;
      const r = src[si];
      const g = src[si + 1];
      const b = src[si + 2];
      dst[di] = r;
      dst[di + 1] = g;
      dst[di + 2] = b;
      dst[di + 3] = hasTrns && r === tR && g === tG && b === tB ? 0 : 255;
    }
    return;
  }

  if (colorType === 3) {
    if (!palette) throw new Error("Indexed PNG missing PLTE chunk");
    for (let x = 0; x < width; x++) {
      const idx = bitDepth === 8 ? src[srcRowStart + x] : readSubByte(srcRowStart, x);
      const di = dstRowOffset + x * xStep * 4;
      const pi = idx * 3;
      dst[di] = pi < palette.length ? palette[pi] : 0;
      dst[di + 1] = pi + 1 < palette.length ? palette[pi + 1] : 0;
      dst[di + 2] = pi + 2 < palette.length ? palette[pi + 2] : 0;
      dst[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
    return;
  }

  if (colorType === 0) {
    const hasTrns = trns !== null && trns.length >= 2;
    const tGray16 = hasTrns ? (trns![0] << 8) | trns![1] : -1;
    for (let x = 0; x < width; x++) {
      const di = dstRowOffset + x * xStep * 4;
      let rawGray: number;
      let gray8: number;
      if (bitDepth === 16) {
        const si = srcRowStart + x * 2;
        rawGray = (src[si] << 8) | src[si + 1];
        gray8 = src[si];
      } else if (bitDepth === 8) {
        rawGray = src[srcRowStart + x];
        gray8 = rawGray;
      } else {
        rawGray = readSubByte(srcRowStart, x);
        gray8 = Math.round((rawGray * 255) / maxVal);
      }
      dst[di] = gray8;
      dst[di + 1] = gray8;
      dst[di + 2] = gray8;
      dst[di + 3] = hasTrns && rawGray === tGray16 ? 0 : 255;
    }
    return;
  }

  if (colorType === 4) {
    const bytesPerSample = bitDepth === 16 ? 2 : 1;
    for (let x = 0; x < width; x++) {
      const si = srcRowStart + x * 2 * bytesPerSample;
      const di = dstRowOffset + x * xStep * 4;
      const g = src[si];
      const a = src[si + bytesPerSample];
      dst[di] = g;
      dst[di + 1] = g;
      dst[di + 2] = g;
      dst[di + 3] = a;
    }
    return;
  }

  if (colorType === 2 && bitDepth === 16) {
    const hasTrns = trns !== null && trns.length >= 6;
    const tR = hasTrns ? (trns![0] << 8) | trns![1] : -1;
    const tG = hasTrns ? (trns![2] << 8) | trns![3] : -1;
    const tB = hasTrns ? (trns![4] << 8) | trns![5] : -1;
    for (let x = 0; x < width; x++) {
      const si = srcRowStart + x * 6;
      const di = dstRowOffset + x * xStep * 4;
      const r16 = (src[si] << 8) | src[si + 1];
      const g16 = (src[si + 2] << 8) | src[si + 3];
      const b16 = (src[si + 4] << 8) | src[si + 5];
      dst[di] = src[si];
      dst[di + 1] = src[si + 2];
      dst[di + 2] = src[si + 4];
      dst[di + 3] = hasTrns && r16 === tR && g16 === tG && b16 === tB ? 0 : 255;
    }
    return;
  }

  if (colorType === 6 && bitDepth === 16) {
    for (let x = 0; x < width; x++) {
      const si = srcRowStart + x * 8;
      const di = dstRowOffset + x * xStep * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 2];
      dst[di + 2] = src[si + 4];
      dst[di + 3] = src[si + 6];
    }
    return;
  }

  throw new Error(`Unsupported PNG format: colorType=${colorType}, bitDepth=${bitDepth}`);
}

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 24) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export async function decodePng(bytes: Uint8Array): Promise<RgbaImage> {
  if (!isPng(bytes)) {
    throw new Error("Invalid PNG signature");
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdat = 0;

  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7],
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (type === "IHDR") {
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
    } else if (type === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      const chunk = bytes.subarray(dataStart, dataEnd);
      idatChunks.push(chunk);
      totalIdat += chunk.byteLength;
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || totalIdat === 0) {
    throw new Error("Malformed PNG: missing IHDR or IDAT");
  }
  if (width * height > 24_000_000) {
    throw new Error(`PNG image too large (${width}×${height})`);
  }

  const compressed = new Uint8Array(totalIdat);
  let cPos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, cPos);
    cPos += chunk.byteLength;
  }

  const raw = await zlibDecompress(compressed);
  const spp = samplesPerPixel(colorType);
  const bpp = Math.max(1, (spp * bitDepth) >>> 3);
  const rgba = new Uint8ClampedArray(width * height * 4);

  if (interlace === 0) {
    const stride = Math.ceil((width * spp * bitDepth) / 8);
    const { pixels } = unfilterScanlines(raw, 0, width, height, bpp, stride);
    for (let y = 0; y < height; y++) {
      expandRowToRgba(
        pixels,
        y * stride,
        width,
        bitDepth,
        colorType,
        palette,
        trns,
        rgba,
        y * width * 4,
        1,
      );
    }
  } else if (interlace === 1) {
    // Adam7 interlacing
    const xStart = [0, 4, 0, 2, 0, 1, 0];
    const yStart = [0, 0, 4, 0, 2, 0, 1];
    const xInc = [8, 8, 4, 4, 2, 2, 1];
    const yInc = [8, 8, 8, 4, 4, 2, 2];

    let rawOffset = 0;
    for (let pass = 0; pass < 7; pass++) {
      const pw = Math.ceil((width - xStart[pass]) / xInc[pass]);
      const ph = Math.ceil((height - yStart[pass]) / yInc[pass]);
      if (pw <= 0 || ph <= 0) continue;
      const stride = Math.ceil((pw * spp * bitDepth) / 8);
      const { pixels, nextOffset } = unfilterScanlines(raw, rawOffset, pw, ph, bpp, stride);
      rawOffset = nextOffset;
      for (let py = 0; py < ph; py++) {
        const dy = yStart[pass] + py * yInc[pass];
        expandRowToRgba(
          pixels,
          py * stride,
          pw,
          bitDepth,
          colorType,
          palette,
          trns,
          rgba,
          (dy * width + xStart[pass]) * 4,
          xInc[pass],
        );
      }
    }
  } else {
    throw new Error(`Unsupported PNG interlace method: ${interlace}`);
  }

  return { width, height, data: rgba };
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const checksum = crc32(chunk, 4, 8 + data.length);
  writeUint32BE(chunk, 8 + data.length, checksum);
  return chunk;
}

/** Encode RGBA image into a compact lossless PNG using Sub scanline filter + native C++ zlib. */
export async function encodePng(image: RgbaImage): Promise<Uint8Array> {
  const { width, height, data } = image;
  const rowBytes = width * 4;
  const filtered = new Uint8Array(height * (1 + rowBytes));

  for (let y = 0; y < height; y++) {
    const srcRow = y * rowBytes;
    const dstRow = y * (1 + rowBytes);
    // Filter type 1 (Sub): fast, zero branch misprediction, great zlib compression on RGBA images
    filtered[dstRow] = 1;
    const outStart = dstRow + 1;
    // First pixel has no left neighbor
    filtered[outStart] = data[srcRow];
    filtered[outStart + 1] = data[srcRow + 1];
    filtered[outStart + 2] = data[srcRow + 2];
    filtered[outStart + 3] = data[srcRow + 3];
    for (let i = 4; i < rowBytes; i++) {
      filtered[outStart + i] = (data[srcRow + i] - data[srcRow + i - 4]) & 0xff;
    }
  }

  const compressed = await zlibCompress(filtered);

  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const ihdr = makeChunk("IHDR", ihdrData);
  const idat = makeChunk("IDAT", compressed);
  const iend = makeChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(PNG_SIGNATURE.length + ihdr.length + idat.length + iend.length);
  let p = 0;
  out.set(PNG_SIGNATURE, p);
  p += PNG_SIGNATURE.length;
  out.set(ihdr, p);
  p += ihdr.length;
  out.set(idat, p);
  p += idat.length;
  out.set(iend, p);
  return out;
}
