/** High-precision image processing engine for Telegram Premium Emoji, Stickers & Seamless Puzzles.
 *
 * Runs 100% inside Cloudflare Workers Free (Durable Objects) using:
 * - Native C++ CompressionStream/DecompressionStream PNG codec (0 KB WASM overhead)
 * - Static WASM MozJPEG & libwebp codecs
 * - Premultiplied-alpha separable Lanczos-3 resampling (zero dark transparent halos)
 * - RGB-only unsharp mask, edge-smearing anti-seam algorithm, die-cut sticker outline & drop shadow
 */

import { decodePng, encodePng, isPng } from "./png.ts";
import type { EncodedAsset, FitMode, ImageInfo, RgbaImage, SeamMode } from "./types.ts";

export const CUSTOM_EMOJI_SIZE = 100;
export const STICKER_MAX_SIDE = 512;
export const MAX_STATIC_BYTES = 500 * 1024; // Safe ceiling under Telegram's 512 KB cap
export const MAX_PUZZLE_TILES = 100;
export const MAX_PUZZLE_DIM = 12;

export interface ImageCodecs {
  decodeSvg?: (bytes: Uint8Array) => Promise<RgbaImage>;
  decodeJpeg: (bytes: Uint8Array) => Promise<RgbaImage>;
  decodeWebp: (bytes: Uint8Array) => Promise<RgbaImage>;
  encodeWebp: (image: RgbaImage, opts?: { lossless?: boolean; quality?: number }) => Promise<Uint8Array>;
}

let defaultCodecs: ImageCodecs = {
  decodeJpeg: async () => {
    throw new Error("JPEG codec not registered");
  },
  decodeWebp: async () => {
    throw new Error("WebP decode codec not registered");
  },
  encodeWebp: async () => {
    throw new Error("WebP encode codec not registered");
  },
};

export function registerDefaultCodecs(codecs: ImageCodecs): void {
  defaultCodecs = codecs;
}

export function detectImageFormat(bytes: Uint8Array): "PNG" | "JPEG" | "WEBP" | "UNKNOWN" {
  if (isPng(bytes)) return "PNG";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "JPEG";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "WEBP";
  }
  return "UNKNOWN";
}

/** Fast header-only image dimension inspection without decoding pixel buffers. */
export function inspectImageHeader(bytes: Uint8Array): ImageInfo | null {
  const fmt = detectImageFormat(bytes);
  if (fmt === "PNG" && bytes.length >= 26) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    const colorType = bytes[25];
    const hasAlpha = colorType === 4 || colorType === 6 || colorType === 3;
    if (width > 0 && height > 0) {
      return { width, height, hasAlpha, sourceFormat: "PNG" };
    }
  }
  if (fmt === "JPEG") {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 2;
    let orientation = 1;
    let width = 0;
    let height = 0;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9) continue;
      if (marker === 0xda) break; // SOS
      if (offset + 2 > bytes.length) break;
      const segLen = dv.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > bytes.length) break;

      if (marker === 0xe1 && segLen >= 16) {
        // Parse EXIF orientation if present
        const parsed = parseExifOrientation(bytes.subarray(offset + 2, offset + segLen));
        if (parsed) orientation = parsed;
      } else if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (segLen >= 7) {
          height = dv.getUint16(offset + 3, false);
          width = dv.getUint16(offset + 5, false);
        }
      }
      offset += segLen;
    }
    if (width > 0 && height > 0) {
      if (orientation >= 5 && orientation <= 8) {
        return { width: height, height: width, hasAlpha: false, sourceFormat: "JPEG" };
      }
      return { width, height, hasAlpha: false, sourceFormat: "JPEG" };
    }
  }
  if (fmt === "WEBP" && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (chunk === "VP8X" && bytes.length >= 30) {
      const flags = bytes[20];
      const hasAlpha = (flags & 0x10) !== 0;
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height, hasAlpha, sourceFormat: "WEBP" };
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      const hasAlpha = (b3 & 0x10) !== 0;
      return { width, height, hasAlpha, sourceFormat: "WEBP" };
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      const width = dv.getUint16(26, true) & 0x3fff;
      const height = dv.getUint16(28, true) & 0x3fff;
      return { width, height, hasAlpha: false, sourceFormat: "WEBP" };
    }
  }
  return null;
}

function parseExifOrientation(exif: Uint8Array): number | null {
  if (
    exif.length < 14 ||
    exif[0] !== 0x45 ||
    exif[1] !== 0x78 ||
    exif[2] !== 0x69 ||
    exif[3] !== 0x66 ||
    exif[4] !== 0x00 ||
    exif[5] !== 0x00
  ) {
    return null;
  }
  const tiffStart = 6;
  const little = exif[tiffStart] === 0x49 && exif[tiffStart + 1] === 0x49;
  const dv = new DataView(exif.buffer, exif.byteOffset + tiffStart, exif.byteLength - tiffStart);
  if (dv.getUint16(2, little) !== 0x002a) return null;
  const ifd0 = dv.getUint32(4, little);
  if (ifd0 + 2 > dv.byteLength) return null;
  const count = dv.getUint16(ifd0, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (entry + 12 > dv.byteLength) break;
    if (dv.getUint16(entry, little) === 0x0112) {
      return dv.getUint16(entry + 8, little);
    }
  }
  return null;
}

export async function decodeImage(
  rawBytes: Uint8Array,
  codecs: ImageCodecs = defaultCodecs,
): Promise<{ image: RgbaImage; info: ImageInfo }> {
  let fmt: string = detectImageFormat(rawBytes);
  let image: RgbaImage;
  if (fmt === "PNG") {
    image = await decodePng(rawBytes);
  } else if (fmt === "JPEG") {
    image = await codecs.decodeJpeg(rawBytes);
  } else if (fmt === "WEBP") {
    image = await codecs.decodeWebp(rawBytes);
  } else if (codecs.decodeSvg && /<svg[\s>]/i.test(new TextDecoder().decode(rawBytes.subarray(0, 4096)))) {
    image = await codecs.decodeSvg(rawBytes);
    fmt = "SVG";
  } else {
    throw new Error("Нужен PNG, JPG, WebP или SVG.");
  }

  let hasAlpha = false;
  const d = image.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 255) {
      hasAlpha = true;
      break;
    }
  }

  return {
    image,
    info: {
      width: image.width,
      height: image.height,
      hasAlpha,
      sourceFormat: fmt,
    },
  };
}

// Exact sRGB <-> Linear-Light lookup tables (8 KB, zero Math.pow in pixel loops)
const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

const LIN_LUT_MAX = 8191;
const LIN_TO_SRGB = new Uint8Array(LIN_LUT_MAX + 1);
for (let i = 0; i <= LIN_LUT_MAX; i++) {
  const l = i / LIN_LUT_MAX;
  const s = l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  LIN_TO_SRGB[i] = Math.max(0, Math.min(255, Math.round(s * 255)));
}

function linearToSrgbByte(lin: number): number {
  if (lin <= 0) return 0;
  if (lin >= 1) return 255;
  return LIN_TO_SRGB[Math.round(lin * LIN_LUT_MAX)];
}

/** Lanczos-2 kernel: crisp detail with less than half the edge ringing of Lanczos-3. */
function lanczos2(x: number): number {
  if (x === 0) return 1;
  const ax = Math.abs(x);
  if (ax >= 2) return 0;
  const px = Math.PI * ax;
  return (Math.sin(px) / px) * (Math.sin(px / 2) / (px / 2));
}

/** High-precision Linear-Light premultiplied-alpha separable Lanczos-2 image resizer.
 *
 * - Filtering in linear light prevents thin bright highlights & chrome text from darkening when downscaled.
 * - Premultiplied alpha with strict [0, alpha] clamping eliminates dark transparent halos & edge speckles.
 */
export function resizeRgba(src: RgbaImage, dstW: number, dstH: number): RgbaImage {
  const srcW = src.width;
  const srcH = src.height;
  if (srcW === dstW && srcH === dstH) {
    return { width: dstW, height: dstH, data: new Uint8ClampedArray(src.data) };
  }

  // Horizontal pass -> Float32 linear premultiplied RGBA intermediate (dstW x srcH), range [0, 1]
  const tmp = new Float32Array(dstW * srcH * 4);
  const scaleX = srcW / dstW;
  const supportX = scaleX > 1 ? 2 * scaleX : 2;
  const invScaleX = scaleX > 1 ? 1 / scaleX : 1;

  // Precompute horizontal filter kernels once
  const hStarts = new Int32Array(dstW);
  const hLengths = new Int32Array(dstW);
  const maxTapsX = Math.ceil(supportX * 2) + 2;
  const hWeights = new Float32Array(dstW * maxTapsX);

  for (let x = 0; x < dstW; x++) {
    const center = (x + 0.5) * scaleX - 0.5;
    const left = Math.max(0, Math.floor(center - supportX));
    const right = Math.min(srcW - 1, Math.ceil(center + supportX));
    hStarts[x] = left;
    const len = right - left + 1;
    hLengths[x] = len;
    let sum = 0;
    const base = x * maxTapsX;
    for (let i = 0; i < len; i++) {
      const w = lanczos2((left + i - center) * invScaleX);
      hWeights[base + i] = w;
      sum += w;
    }
    if (sum !== 0) {
      const inv = 1 / sum;
      for (let i = 0; i < len; i++) hWeights[base + i] *= inv;
    }
  }

  const sData = src.data;
  const inv255 = 1 / 255;
  for (let y = 0; y < srcH; y++) {
    const sRow = y * srcW * 4;
    const tRow = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const start = hStarts[x];
      const len = hLengths[x];
      const base = x * maxTapsX;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let i = 0; i < len; i++) {
        const w = hWeights[base + i];
        const si = sRow + (start + i) * 4;
        const alpha = sData[si + 3] * inv255;
        if (alpha === 0) continue;
        const wa = w * alpha;
        r += SRGB_TO_LIN[sData[si]] * wa;
        g += SRGB_TO_LIN[sData[si + 1]] * wa;
        b += SRGB_TO_LIN[sData[si + 2]] * wa;
        a += wa;
      }
      const ca = a < 0 ? 0 : a > 1 ? 1 : a;
      const ti = tRow + x * 4;
      tmp[ti] = r < 0 ? 0 : r > ca ? ca : r;
      tmp[ti + 1] = g < 0 ? 0 : g > ca ? ca : g;
      tmp[ti + 2] = b < 0 ? 0 : b > ca ? ca : b;
      tmp[ti + 3] = ca;
    }
  }

  // Vertical pass -> final sRGB Uint8ClampedArray (dstW x dstH)
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleY = srcH / dstH;
  const supportY = scaleY > 1 ? 2 * scaleY : 2;
  const invScaleY = scaleY > 1 ? 1 / scaleY : 1;

  for (let y = 0; y < dstH; y++) {
    const center = (y + 0.5) * scaleY - 0.5;
    const top = Math.max(0, Math.floor(center - supportY));
    const bottom = Math.min(srcH - 1, Math.ceil(center + supportY));
    const len = bottom - top + 1;
    const weights = new Float32Array(len);
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const w = lanczos2((top + i - center) * invScaleY);
      weights[i] = w;
      sum += w;
    }
    if (sum !== 0) {
      const inv = 1 / sum;
      for (let i = 0; i < len; i++) weights[i] *= inv;
    }

    const dRow = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let i = 0; i < len; i++) {
        const w = weights[i];
        const ti = ((top + i) * dstW + x) * 4;
        r += tmp[ti] * w;
        g += tmp[ti + 1] * w;
        b += tmp[ti + 2] * w;
        a += tmp[ti + 3] * w;
      }
      const di = dRow + x * 4;
      const ca = a < 0 ? 0 : a > 1 ? 1 : a;
      if (ca > 0.00196) {
        const invAlpha = 1 / ca;
        out[di] = linearToSrgbByte(r * invAlpha);
        out[di + 1] = linearToSrgbByte(g * invAlpha);
        out[di + 2] = linearToSrgbByte(b * invAlpha);
        out[di + 3] = Math.round(ca * 255);
      } else {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        out[di + 3] = 0;
      }
    }
  }

  return { width: dstW, height: dstH, data: out };
}

export function cropRgba(src: RgbaImage, x0: number, y0: number, w: number, h: number): RgbaImage {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = y0 + y;
    if (sy < 0 || sy >= src.height) continue;
    const srcStart = (sy * src.width + x0) * 4;
    out.set(src.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** Trim empty/near-invisible transparent margins so artwork uses 100% of the target emoji/sticker/puzzle canvas. */
export function trimTransparentBorders(image: RgbaImage, alphaThreshold = 8): RgbaImage {
  const { width, height, data } = image;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (data[(row + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return image;
  if (minX === 0 && minY === 0 && maxX === width - 1 && maxY === height - 1) {
    return image;
  }
  return cropRgba(image, minX, minY, maxX - minX + 1, maxY - minY + 1);
}

export function fitCoverRgba(src: RgbaImage, dstW: number, dstH: number): RgbaImage {
  const srcRatio = src.width / src.height;
  const dstRatio = dstW / dstH;
  let cropW = src.width;
  let cropH = src.height;
  let x0 = 0;
  let y0 = 0;

  if (srcRatio > dstRatio) {
    cropW = Math.max(1, Math.round(src.height * dstRatio));
    x0 = Math.floor((src.width - cropW) / 2);
  } else if (srcRatio < dstRatio) {
    cropH = Math.max(1, Math.round(src.width / dstRatio));
    y0 = Math.floor((src.height - cropH) / 2);
  }
  const cropped = cropRgba(src, x0, y0, cropW, cropH);
  return resizeRgba(cropped, dstW, dstH);
}

export function pasteOver(
  dst: RgbaImage,
  src: RgbaImage,
  ox: number,
  oy: number,
): void {
  const dw = dst.width;
  const dh = dst.height;
  const sw = src.width;
  const sh = src.height;
  const dd = dst.data;
  const sd = src.data;

  for (let y = 0; y < sh; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= dh) continue;
    for (let x = 0; x < sw; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= dw) continue;
      const si = (y * sw + x) * 4;
      const sa = sd[si + 3];
      if (sa === 0) continue;
      const di = (dy * dw + dx) * 4;
      if (sa === 255 || dd[di + 3] === 0) {
        dd[di] = sd[si];
        dd[di + 1] = sd[si + 1];
        dd[di + 2] = sd[si + 2];
        dd[di + 3] = sa;
      } else {
        const sAf = sa / 255;
        const dAf = dd[di + 3] / 255;
        const outA = sAf + dAf * (1 - sAf);
        if (outA > 0) {
          dd[di] = Math.round((sd[si] * sAf + dd[di] * dAf * (1 - sAf)) / outA);
          dd[di + 1] = Math.round((sd[si + 1] * sAf + dd[di + 1] * dAf * (1 - sAf)) / outA);
          dd[di + 2] = Math.round((sd[si + 2] * sAf + dd[di + 2] * dAf * (1 - sAf)) / outA);
          dd[di + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

/** Propagate adjacent opaque RGB into alpha=0 pixels to prevent dark GPU bilinear halos. */
export function smearTransparentEdges(image: RgbaImage, passes = 4): RgbaImage {
  const { width, height } = image;
  const out = new Uint8ClampedArray(image.data);
  const total = width * height;
  const valid = new Uint8Array(total);
  let opaqueCount = 0;

  for (let i = 0; i < total; i++) {
    if (out[i * 4 + 3] > 0) {
      valid[i] = 1;
      opaqueCount++;
    }
  }
  if (opaqueCount === 0 || opaqueCount === total) {
    return { width, height, data: out };
  }

  const nextValid = new Uint8Array(valid);
  const nextRgb = new Uint8ClampedArray(out);

  for (let pass = 0; pass < passes; pass++) {
    let filledAny = false;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (valid[idx]) continue;

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let cnt = 0;

        if (x > 0 && valid[idx - 1]) {
          const ni = (idx - 1) * 4;
          rSum += out[ni];
          gSum += out[ni + 1];
          bSum += out[ni + 2];
          cnt++;
        }
        if (x + 1 < width && valid[idx + 1]) {
          const ni = (idx + 1) * 4;
          rSum += out[ni];
          gSum += out[ni + 1];
          bSum += out[ni + 2];
          cnt++;
        }
        if (y > 0 && valid[idx - width]) {
          const ni = (idx - width) * 4;
          rSum += out[ni];
          gSum += out[ni + 1];
          bSum += out[ni + 2];
          cnt++;
        }
        if (y + 1 < height && valid[idx + width]) {
          const ni = (idx + width) * 4;
          rSum += out[ni];
          gSum += out[ni + 1];
          bSum += out[ni + 2];
          cnt++;
        }

        if (cnt > 0) {
          const pi = idx * 4;
          nextRgb[pi] = Math.round(rSum / cnt);
          nextRgb[pi + 1] = Math.round(gSum / cnt);
          nextRgb[pi + 2] = Math.round(bSum / cnt);
          // Preserve alpha = 0 strictly
          nextValid[idx] = 1;
          filledAny = true;
        }
      }
    }
    if (!filledAny) break;
    out.set(nextRgb);
    valid.set(nextValid);
  }

  return { width, height, data: out };
}

const SHARPEN_KERNEL = [1, 2, 1, 2, 4, 2, 1, 2, 1];

/** Alpha-aware, border-safe RGB unsharp mask: sharpens fine interior detail without transparent-edge halos. */
export function applyCrispSharpen(image: RgbaImage, amount = 0.38, threshold = 3): RgbaImage {
  const { width, height, data } = image;
  if (width < 2 || height < 2) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }
  const out = new Uint8ClampedArray(data);

  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y + 1 < height ? y + 1 : height - 1;
    const ys = [y0, y, y2];
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const centerAlpha = data[idx + 3];
      if (centerAlpha === 0) continue;

      const x0 = x > 0 ? x - 1 : 0;
      const x2 = x + 1 < width ? x + 1 : width - 1;
      const xs = [x0, x, x2];

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      let minAlpha = centerAlpha;

      let k = 0;
      for (let ky = 0; ky < 3; ky++) {
        const rowOff = ys[ky] * width;
        for (let kx = 0; kx < 3; kx++) {
          const ni = (rowOff + xs[kx]) * 4;
          const na = data[ni + 3];
          if (na < minAlpha) minAlpha = na;
          const w = SHARPEN_KERNEL[k++] * na;
          if (w > 0) {
            rSum += data[ni] * w;
            gSum += data[ni + 1] * w;
            bSum += data[ni + 2] * w;
            wSum += w;
          }
        }
      }

      // Attenuate sharpening smoothly on anti-aliased transparent edges so silhouettes stay clean
      if (wSum <= 0 || minAlpha < 16) continue;
      const effAmount = amount * (minAlpha / 255) * (centerAlpha / 255);
      const invW = 1 / wSum;

      const dr = data[idx] - rSum * invW;
      const dg = data[idx + 1] - gSum * invW;
      const db = data[idx + 2] - bSum * invW;

      if (Math.abs(dr) >= threshold) {
        out[idx] = Math.max(0, Math.min(255, Math.round(data[idx] + dr * effAmount)));
      }
      if (Math.abs(dg) >= threshold) {
        out[idx + 1] = Math.max(0, Math.min(255, Math.round(data[idx + 1] + dg * effAmount)));
      }
      if (Math.abs(db) >= threshold) {
        out[idx + 2] = Math.max(0, Math.min(255, Math.round(data[idx + 2] + db * effAmount)));
      }
    }
  }
  return { width, height, data: out };
}

/** Encode sticker/emoji asset as bit-exact Lossless WebP (VP8L, exact=1) by default.
 *
 * Telegram natively stores static stickers & custom emoji as WebP; uploading PNG triggers
 * Telegram's server-side lossy PNG->WebP conversion (4:2:0 chroma subsampling). Sending
 * Lossless WebP directly preserves every pixel bit-for-bit with zero compression artifacts.
 */
export async function encodeStaticAsset(
  image: RgbaImage,
  options: { stem?: string; maxBytes?: number; preferPng?: boolean; codecs?: ImageCodecs } = {},
): Promise<EncodedAsset> {
  const stem = options.stem ?? "asset";
  const maxBytes = options.maxBytes ?? MAX_STATIC_BYTES;
  const preferPng = options.preferPng ?? false;
  const codecs = options.codecs ?? defaultCodecs;

  if (preferPng) {
    const pngBytes = await encodePng(image);
    if (pngBytes.byteLength <= maxBytes) {
      return {
        data: pngBytes,
        filename: `${stem}.png`,
        width: image.width,
        height: image.height,
        mimeExt: "png",
      };
    }
  }

  // Primary: Bit-exact Lossless WebP (VP8L + exact=1 preserves smeared RGB under alpha=0)
  const losslessWebp = await codecs.encodeWebp(image, { lossless: true, quality: 60 });
  if (losslessWebp.byteLength <= maxBytes) {
    return {
      data: losslessWebp,
      filename: `${stem}.webp`,
      width: image.width,
      height: image.height,
      mimeExt: "webp",
    };
  }

  // Fallback 1: PNG if it somehow compresses smaller than lossless WebP
  if (!preferPng) {
    const pngBytes = await encodePng(image);
    if (pngBytes.byteLength <= maxBytes) {
      return {
        data: pngBytes,
        filename: `${stem}.png`,
        width: image.width,
        height: image.height,
        mimeExt: "png",
      };
    }
  }

  // Fallback 2: descending high-quality sharp-YUV WebP
  let best = losslessWebp;
  for (const quality of [96, 92, 88, 82, 75]) {
    best = await codecs.encodeWebp(image, { lossless: false, quality });
    if (best.byteLength <= maxBytes) break;
  }
  return {
    data: best,
    filename: `${stem}.webp`,
    width: image.width,
    height: image.height,
    mimeExt: "webp",
  };
}

/** Convert any image into a strict 100x100 Telegram Premium Custom Emoji. */
export async function makeCustomEmoji(
  rawBytes: Uint8Array,
  options: {
    fitMode?: FitMode;
    sharpen?: boolean;
    padding?: number;
    trim?: boolean;
    stem?: string;
    codecs?: ImageCodecs;
  } = {},
): Promise<EncodedAsset> {
  const fitMode = options.fitMode ?? "fit";
  const sharpen = options.sharpen ?? true;
  const pad = Math.max(0, Math.min(16, options.padding ?? 0));
  const inner = CUSTOM_EMOJI_SIZE - 2 * pad;
  const { image: decoded } = await decodeImage(rawBytes, options.codecs);
  const image = options.trim === false ? decoded : trimTransparentBorders(decoded);

  let resized: RgbaImage;
  if (fitMode === "cover") {
    resized = fitCoverRgba(image, inner, inner);
  } else {
    const scale = Math.min(inner / image.width, inner / image.height);
    const newW = Math.max(1, Math.round(image.width * scale));
    const newH = Math.max(1, Math.round(image.height * scale));
    resized = resizeRgba(image, newW, newH);
  }

  if (sharpen) {
    resized = applyCrispSharpen(resized, 0.38, 3);
  }

  const canvas: RgbaImage = {
    width: CUSTOM_EMOJI_SIZE,
    height: CUSTOM_EMOJI_SIZE,
    data: new Uint8ClampedArray(CUSTOM_EMOJI_SIZE * CUSTOM_EMOJI_SIZE * 4),
  };
  const ox = Math.floor((CUSTOM_EMOJI_SIZE - resized.width) / 2);
  const oy = Math.floor((CUSTOM_EMOJI_SIZE - resized.height) / 2);
  pasteOver(canvas, resized, ox, oy);
  const smeared = smearTransparentEdges(canvas, 4);

  return encodeStaticAsset(smeared, {
    stem: options.stem ?? "emoji",
    preferPng: false,
    codecs: options.codecs,
  });
}

function applyRoundedCorners(image: RgbaImage, radiusRatio = 0.12): RgbaImage {
  const { width, height } = image;
  const out = new Uint8ClampedArray(image.data);
  const r = Math.max(4, Math.min(width, height) * radiusRatio);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let cx = x + 0.5;
      let cy = y + 0.5;
      const inLeft = cx < r;
      const inRight = cx > width - r;
      const inTop = cy < r;
      const inBottom = cy > height - r;
      if (!(inLeft || inRight) || !(inTop || inBottom)) continue;

      const rx = inLeft ? r : width - r;
      const ry = inTop ? r : height - r;
      const dist = Math.hypot(cx - rx, cy - ry) - r;
      if (dist >= 0.5) {
        out[(y * width + x) * 4 + 3] = 0;
      } else if (dist > -0.5) {
        const cov = 0.5 - dist;
        const idx = (y * width + x) * 4 + 3;
        out[idx] = Math.round(out[idx] * cov);
      }
    }
  }
  return { width, height, data: out };
}

/** Fast separable box blur (3 passes approximates Gaussian blur) on single-channel alpha. */
function blurAlpha(alpha: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const r = Math.max(1, Math.round(radius));
  let src = new Float32Array(alpha);
  let dst = new Float32Array(alpha.length);
  const windowSize = 2 * r + 1;

  for (let pass = 0; pass < 3; pass++) {
    // Horizontal
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = 0;
      for (let i = -r; i <= r; i++) {
        sum += src[row + Math.max(0, Math.min(width - 1, i))];
      }
      for (let x = 0; x < width; x++) {
        dst[row + x] = sum / windowSize;
        const addX = Math.min(width - 1, x + r + 1);
        const remX = Math.max(0, x - r);
        sum += src[row + addX] - src[row + remX];
      }
    }
    // Vertical
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) {
        sum += dst[Math.max(0, Math.min(height - 1, i)) * width + x];
      }
      for (let y = 0; y < height; y++) {
        src[y * width + x] = sum / windowSize;
        const addY = Math.min(height - 1, y + r + 1);
        const remY = Math.max(0, y - r);
        sum += dst[addY * width + x] - dst[remY * width + x];
      }
    }
  }

  const out = new Uint8Array(alpha.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.max(0, Math.min(255, Math.round(src[i])));
  }
  return out;
}

/** Smooth circular dilation of alpha channel for crisp die-cut sticker outlines. */
function dilateAlphaCircular(alpha: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const r = Math.max(1, Math.round(radius));
  const out = new Uint8Array(alpha.length);
  // Precompute circular kernel offsets
  const offsets: number[] = [];
  const rSq = (r + 0.35) * (r + 0.35);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= rSq) {
        offsets.push(dx, dy);
      }
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (alpha[idx] === 255) {
        out[idx] = 255;
        continue;
      }
      let maxA = alpha[idx];
      for (let k = 0; k < offsets.length; k += 2) {
        const nx = x + offsets[k];
        const ny = y + offsets[k + 1];
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const v = alpha[ny * width + nx];
          if (v > maxA) {
            maxA = v;
            if (maxA === 255) break;
          }
        }
      }
      out[idx] = maxA;
    }
  }
  return blurAlpha(out, width, height, 1);
}

function addStickerOutlineAndShadow(
  image: RgbaImage,
  outlinePx: number,
  shadow: boolean,
): RgbaImage {
  if (outlinePx <= 0 && !shadow) return image;
  const pad = outlinePx + (shadow ? 14 : 0) + 4;
  const cw = image.width + 2 * pad;
  const ch = image.height + 2 * pad;

  const padded: RgbaImage = {
    width: cw,
    height: ch,
    data: new Uint8ClampedArray(cw * ch * 4),
  };
  pasteOver(padded, image, pad, pad);

  const alpha = new Uint8Array(cw * ch);
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = padded.data[i * 4 + 3];
  }

  const canvas: RgbaImage = {
    width: cw,
    height: ch,
    data: new Uint8ClampedArray(cw * ch * 4),
  };

  if (shadow) {
    const blurred = blurAlpha(alpha, cw, ch, 6);
    const shadowLayer: RgbaImage = {
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    };
    for (let i = 0; i < blurred.length; i++) {
      shadowLayer.data[i * 4 + 3] = Math.round(blurred[i] * 0.35);
    }
    pasteOver(canvas, shadowLayer, 0, 6);
  }

  if (outlinePx > 0) {
    const dilated = dilateAlphaCircular(alpha, cw, ch, outlinePx);
    const outlineLayer: RgbaImage = {
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    };
    for (let i = 0; i < dilated.length; i++) {
      const a = dilated[i] > 96 ? 255 : Math.min(255, Math.round(dilated[i] * 2.5));
      if (a > 0) {
        outlineLayer.data[i * 4] = 255;
        outlineLayer.data[i * 4 + 1] = 255;
        outlineLayer.data[i * 4 + 2] = 255;
        outlineLayer.data[i * 4 + 3] = a;
      }
    }
    pasteOver(canvas, outlineLayer, 0, 0);
  }

  pasteOver(canvas, padded, 0, 0);

  // Tightly trim unused transparent margin
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (canvas.data[(y * cw + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return canvas;
  return cropRgba(canvas, minX, minY, maxX - minX + 1, maxY - minY + 1);
}

/** Convert any image into a max-quality Telegram static sticker (longest side strictly 512 px). */
export async function makeSticker(
  rawBytes: Uint8Array,
  options: {
    outlinePx?: number;
    roundedCorners?: boolean;
    shadow?: boolean;
    squareFit?: boolean;
    trim?: boolean;
    stem?: string;
    codecs?: ImageCodecs;
  } = {},
): Promise<EncodedAsset> {
  const outlinePx = options.outlinePx ?? 0;
  const rounded = options.roundedCorners ?? false;
  const shadow = options.shadow ?? false;
  const squareFit = options.squareFit ?? false;

  const { image: decoded } = await decodeImage(rawBytes, options.codecs);
  let image = options.trim === false ? decoded : trimTransparentBorders(decoded);

  let resized: RgbaImage;
  if (outlinePx > 0 || shadow) {
    // Resize once into the inner box so the outline/shadow sits cleanly at native 512px scale
    const innerMax = Math.max(64, STICKER_MAX_SIDE - 2 * outlinePx - (shadow ? 18 : 0));
    const curMax = Math.max(image.width, image.height);
    if (curMax !== innerMax) {
      const s = innerMax / curMax;
      image = resizeRgba(
        image,
        Math.max(1, Math.round(image.width * s)),
        Math.max(1, Math.round(image.height * s)),
      );
    }
    if (rounded) {
      image = applyRoundedCorners(image, 0.12);
    }
    image = addStickerOutlineAndShadow(image, outlinePx, shadow);
    const afterMax = Math.max(image.width, image.height);
    if (afterMax === STICKER_MAX_SIDE) {
      resized = image;
    } else {
      const newW =
        image.width >= image.height
          ? STICKER_MAX_SIDE
          : Math.max(1, Math.min(STICKER_MAX_SIDE, Math.round(image.width * (STICKER_MAX_SIDE / image.height))));
      const newH =
        image.height > image.width
          ? STICKER_MAX_SIDE
          : Math.max(1, Math.min(STICKER_MAX_SIDE, Math.round(image.height * (STICKER_MAX_SIDE / image.width))));
      resized = resizeRgba(image, newW, newH);
    }
  } else {
    // Single direct linear-light resize straight to 512px (zero double-resampling softness)
    let newW: number;
    let newH: number;
    if (image.width >= image.height) {
      newW = STICKER_MAX_SIDE;
      newH = Math.max(1, Math.min(STICKER_MAX_SIDE, Math.round(image.height * (STICKER_MAX_SIDE / image.width))));
    } else {
      newH = STICKER_MAX_SIDE;
      newW = Math.max(1, Math.min(STICKER_MAX_SIDE, Math.round(image.width * (STICKER_MAX_SIDE / image.height))));
    }
    resized = resizeRgba(image, newW, newH);
    if (rounded) {
      resized = applyRoundedCorners(resized, 0.12);
    }
  }

  if (squareFit && (resized.width !== STICKER_MAX_SIDE || resized.height !== STICKER_MAX_SIDE)) {
    const canvas: RgbaImage = {
      width: STICKER_MAX_SIDE,
      height: STICKER_MAX_SIDE,
      data: new Uint8ClampedArray(STICKER_MAX_SIDE * STICKER_MAX_SIDE * 4),
    };
    pasteOver(
      canvas,
      resized,
      Math.floor((STICKER_MAX_SIDE - resized.width) / 2),
      Math.floor((STICKER_MAX_SIDE - resized.height) / 2),
    );
    resized = canvas;
  }

  const smeared = smearTransparentEdges(resized, 3);
  return encodeStaticAsset(smeared, {
    stem: options.stem ?? "sticker",
    preferPng: false,
    codecs: options.codecs,
  });
}

/** Exact Telegram iOS bubble-free large custom emoji vertical row advance (out of 100 px tile height).
 *
 * Telegram iOS draws each custom emoji at `itemSize = floor(fontSize * 24 / 17)` while advancing
 * TextNode lines by `fontLineHeight + floor(fontLineHeight * 0.12)`, overlapping consecutive rows
 * vertically by ~10–14%. Slicing with this vertical stride eliminates cropped seams on iOS while
 * keeping every tile a full 100×100 square (zero black cracks across platforms).
 */
export function iosRowStepPx(cols: number, rows: number): number {
  if (rows <= 1) return CUSTOM_EMOJI_SIZE;
  const len = Math.max(cols, rows);
  const mult =
    len <= 1 ? 1.0 :
    len === 2 ? 0.84 :
    len === 3 ? 0.69 :
    len === 4 ? 0.53 :
    len === 5 ? 0.46 :
    len === 6 ? 0.38 :
    len === 7 ? 0.32 :
    len === 8 ? 0.27 :
    len === 9 ? 0.24 : 0.21;
  const fontSize = Math.floor(94 * mult);
  const itemSize = Math.floor(((fontSize * 24) / 17) * 3) / 3;
  const lineHeight = Math.floor(fontSize * 1.145);
  const lineStep = lineHeight + Math.floor(lineHeight * 0.12);
  return Math.max(82, Math.min(96, Math.round((lineStep / itemSize) * CUSTOM_EMOJI_SIZE)));
}

function iosHorizontalGapPenalty(cols: number, rows: number): number {
  // Telegram iOS TextNodeWithEntities rounds tile frames to 1/3 pt while CTRunDelegate advances by
  // unfloored `fontSize * 24 / 17`: lengths 2, 3, 4, 9 have 0 dev px gaps; 6, 7, 8, 10+ leave 1–2 px cracks.
  const len = Math.max(cols, rows);
  if (len <= 4 || len === 9) return 0;
  if (len === 5) return 0.015;
  return 0.045;
}

export function recommendGrid(width: number, height: number): [number, number] {
  const ratio = width / Math.max(1, height);
  const candidates: [number, number][] = [
    [3, 1],
    [4, 1],
    [5, 1],
    [2, 2],
    [3, 2],
    [2, 3],
    [4, 2],
    [2, 4],
    [3, 3],
    [4, 3],
    [3, 4],
    [4, 4],
    [5, 2],
    [2, 5],
    [5, 3],
    [3, 5],
    [5, 4],
    [4, 5],
    [6, 2],
    [6, 3],
    [3, 6],
    [6, 4],
    [4, 6],
  ];

  let best = candidates[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const [c, r] of candidates) {
    const gridRatio = c / r;
    const ratioErr = Math.abs(Math.log(ratio / gridRatio));
    const sizePenalty = Math.abs(c * r - 13) * 0.008;
    const gapPenalty = iosHorizontalGapPenalty(c, r);
    const score = ratioErr + sizePenalty + gapPenalty;
    if (score < bestScore) {
      bestScore = score;
      best = [c, r];
    }
  }
  return best;
}

export function parseGridText(
  text: string,
): { grid: [number, number] | null; error: string | null } {
  const cleaned = text.trim().toLowerCase();
  const match = /^(\d{1,2})\s*[xх×*:/\-\s]\s*(\d{1,2})$/.exec(cleaned);
  if (!match) {
    return {
      grid: null,
      error:
        "Не удалось распознать размер сетки.\nОтправь в формате <code>ШxВ</code>, например: <code>3x3</code>, <code>4x4</code>, <code>6x3</code>.",
    };
  }
  const cols = Number.parseInt(match[1], 10);
  const rows = Number.parseInt(match[2], 10);
  if (cols < 1 || rows < 1) {
    return { grid: null, error: "Ширина и высота должны быть не меньше 1." };
  }
  if (cols > MAX_PUZZLE_DIM || rows > MAX_PUZZLE_DIM) {
    return {
      grid: null,
      error: `Максимум ${MAX_PUZZLE_DIM} тайлов по одной стороне (например, до 10×10).`,
    };
  }
  const total = cols * rows;
  if (total < 2) {
    return {
      grid: null,
      error:
        "Для пазла нужно минимум 2 тайла (например, 2×2 или 2×1). Для 1 эмодзи используй режим «Премиум эмодзи».",
    };
  }
  if (total > MAX_PUZZLE_TILES) {
    return {
      grid: null,
      error: `Сетка ${cols}×${rows} = ${total} тайлов превышает лимит Telegram (${MAX_PUZZLE_TILES} премиум эмодзи в одном сообщении).`,
    };
  }
  return { grid: [cols, rows], error: null };
}

/** Build and pre-sharpen the full mosaic canvas BEFORE slicing tiles (prevents seam halos). */
export async function preparePuzzleCanvas(
  rawBytes: Uint8Array,
  cols: number,
  rows: number,
  options: { fitMode?: FitMode; seamMode?: SeamMode; sharpen?: boolean; trim?: boolean; codecs?: ImageCodecs } = {},
): Promise<RgbaImage> {
  if (cols < 1 || rows < 1 || cols * rows > MAX_PUZZLE_TILES) {
    throw new Error(`Invalid puzzle grid: ${cols}x${rows}`);
  }
  const fitMode = options.fitMode ?? "fit";
  const seamMode = options.seamMode ?? "ios_fix";
  const sharpen = options.sharpen ?? true;

  const { image: decoded } = await decodeImage(rawBytes, options.codecs);
  const image = options.trim === false ? decoded : trimTransparentBorders(decoded);
  const pad = seamMode === "text_safe" ? 3 : 0;
  const inner = CUSTOM_EMOJI_SIZE - 2 * pad;
  const stepY = seamMode === "ios_fix" ? iosRowStepPx(cols, rows) : inner;
  const canvasW = cols * inner;
  const canvasH = rows <= 1 ? inner : (rows - 1) * stepY + inner;

  let mosaic: RgbaImage;
  if (fitMode === "cover") {
    mosaic = fitCoverRgba(image, canvasW, canvasH);
  } else {
    const scale = Math.min(canvasW / image.width, canvasH / image.height);
    const newW = Math.max(1, Math.round(image.width * scale));
    const newH = Math.max(1, Math.round(image.height * scale));
    const resized = resizeRgba(image, newW, newH);
    mosaic = {
      width: canvasW,
      height: canvasH,
      data: new Uint8ClampedArray(canvasW * canvasH * 4),
    };
    pasteOver(mosaic, resized, Math.floor((canvasW - newW) / 2), Math.floor((canvasH - newH) / 2));
  }

  if (sharpen) {
    mosaic = applyCrispSharpen(mosaic, 0.38, 3);
  }
  return mosaic;
}

/** Slice and encode a single 100x100 tile (0-based index) from a prepared puzzle canvas. */
export async function slicePuzzleTile(
  mosaic: RgbaImage,
  cols: number,
  rows: number,
  tileIndex: number,
  seamMode: SeamMode = "ios_fix",
  codecs: ImageCodecs = defaultCodecs,
): Promise<EncodedAsset> {
  const pad = seamMode === "text_safe" ? 3 : 0;
  const inner = CUSTOM_EMOJI_SIZE - 2 * pad;
  const stepY = seamMode === "ios_fix" ? iosRowStepPx(cols, rows) : inner;
  const r = Math.floor(tileIndex / cols);
  const c = tileIndex % cols;
  if (r < 0 || r >= rows || c < 0 || c >= cols) {
    throw new Error(`Tile index ${tileIndex} out of bounds for ${cols}x${rows}`);
  }

  const core = cropRgba(mosaic, c * inner, r * stepY, inner, inner);
  let tile: RgbaImage;
  if (pad > 0) {
    tile = {
      width: CUSTOM_EMOJI_SIZE,
      height: CUSTOM_EMOJI_SIZE,
      data: new Uint8ClampedArray(CUSTOM_EMOJI_SIZE * CUSTOM_EMOJI_SIZE * 4),
    };
    pasteOver(tile, core, pad, pad);
  } else {
    tile = core;
  }

  tile = smearTransparentEdges(tile, 4);
  const stem = `tile_${String(tileIndex + 1).padStart(3, "0")}`;
  return encodeStaticAsset(tile, { stem, preferPng: false, codecs });
}

/** Render a crisp dark-checkerboard visual preview of the puzzle grid cut lines from an RGBA image (PNG). */
export async function renderPuzzlePreviewFromRgba(
  image: RgbaImage,
  cols: number,
  rows: number,
  options: { fitMode?: FitMode; seamMode?: SeamMode; maxPreviewDim?: number } = {},
): Promise<Uint8Array> {
  const fitMode = options.fitMode ?? "fit";
  const seamMode = options.seamMode ?? "seamless";
  const maxDim = options.maxPreviewDim ?? 540;

  const cell = Math.max(40, Math.min(120, Math.floor(maxDim / Math.max(cols, rows))));
  const rowStep =
    seamMode === "ios_fix" && rows > 1
      ? Math.round(cell * (iosRowStepPx(cols, rows) / CUSTOM_EMOJI_SIZE))
      : cell;
  const canvasW = cols * cell;
  const canvasH = rows <= 1 ? cell : (rows - 1) * rowStep + cell;

  // Dark studio checkerboard background
  const bg: RgbaImage = {
    width: canvasW,
    height: canvasH,
    data: new Uint8ClampedArray(canvasW * canvasH * 4),
  };
  const sq = Math.max(10, Math.floor(cell / 4));
  for (let y = 0; y < canvasH; y++) {
    const cy = Math.floor(y / sq);
    for (let x = 0; x < canvasW; x++) {
      const dark = ((Math.floor(x / sq) + cy) & 1) === 0;
      const idx = (y * canvasW + x) * 4;
      bg.data[idx] = dark ? 28 : 36;
      bg.data[idx + 1] = dark ? 32 : 41;
      bg.data[idx + 2] = dark ? 40 : 52;
      bg.data[idx + 3] = 255;
    }
  }

  if (fitMode === "cover") {
    const fitted = fitCoverRgba(image, canvasW, canvasH);
    pasteOver(bg, fitted, 0, 0);
  } else {
    const scale = Math.min(canvasW / image.width, canvasH / image.height);
    const nw = Math.max(1, Math.round(image.width * scale));
    const nh = Math.max(1, Math.round(image.height * scale));
    const resized = resizeRgba(image, nw, nh);
    pasteOver(bg, resized, Math.floor((canvasW - nw) / 2), Math.floor((canvasH - nh) / 2));
  }

  // Blend translucent grid cut lines directly over canvas
  const blendPixel = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || x >= canvasW || y < 0 || y >= canvasH) return;
    const idx = (y * canvasW + x) * 4;
    const af = a / 255;
    bg.data[idx] = Math.round(r * af + bg.data[idx] * (1 - af));
    bg.data[idx + 1] = Math.round(g * af + bg.data[idx + 1] * (1 - af));
    bg.data[idx + 2] = Math.round(b * af + bg.data[idx + 2] * (1 - af));
  };

  // Vertical cut lines
  for (let c = 1; c < cols; c++) {
    const x = c * cell;
    for (let y = 0; y < canvasH; y++) {
      blendPixel(x - 1, y, 0, 0, 0, 120);
      blendPixel(x, y, 255, 255, 255, 210);
      blendPixel(x + 1, y, 0, 0, 0, 120);
    }
  }
  // Horizontal cut lines (at actual row start boundary)
  for (let r = 1; r < rows; r++) {
    const y = r * rowStep;
    for (let x = 0; x < canvasW; x++) {
      blendPixel(x, y - 1, 0, 0, 0, 120);
      blendPixel(x, y, 255, 255, 255, 210);
      blendPixel(x, y + 1, 0, 0, 0, 120);
    }
  }
  // Outer glowing border
  for (let b = 0; b < 3; b++) {
    for (let x = 0; x < canvasW; x++) {
      blendPixel(x, b, 140, 200, 255, 220);
      blendPixel(x, canvasH - 1 - b, 140, 200, 255, 220);
    }
    for (let y = 0; y < canvasH; y++) {
      blendPixel(b, y, 140, 200, 255, 220);
      blendPixel(canvasW - 1 - b, y, 140, 200, 255, 220);
    }
  }

  return encodePng(bg);
}

/** Render a crisp dark-checkerboard visual preview of the puzzle grid cut lines (PNG). */
export async function renderPuzzlePreview(
  rawBytes: Uint8Array,
  cols: number,
  rows: number,
  options: { fitMode?: FitMode; seamMode?: SeamMode; maxPreviewDim?: number; trim?: boolean; codecs?: ImageCodecs } = {},
): Promise<Uint8Array> {
  const { image: decoded } = await decodeImage(rawBytes, options.codecs);
  const image = options.trim === false ? decoded : trimTransparentBorders(decoded);
  return renderPuzzlePreviewFromRgba(image, cols, rows, options);
}
