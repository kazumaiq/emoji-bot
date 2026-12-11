/** Lazy-initialized WASM image codecs (MozJPEG & libwebp) for Cloudflare Workers.
 *
 * Uses static `.wasm` imports so Wrangler bundles them as precompiled WebAssembly.Module
 * objects without violating Workers' runtime WebAssembly.compile restrictions.
 */

import mozjpegDecFactory from "@jsquash/jpeg/codec/dec/mozjpeg_dec.js";
import mozjpegDecWasm from "@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm";
import webpDecFactory from "@jsquash/webp/codec/dec/webp_dec.js";
import webpDecWasm from "@jsquash/webp/codec/dec/webp_dec.wasm";
import webpEncFactory from "@jsquash/webp/codec/enc/webp_enc.js";
import webpEncWasm from "@jsquash/webp/codec/enc/webp_enc.wasm";
import type { RgbaImage } from "./types.ts";

/** Polyfill minimal ImageData for Emscripten embind in workerd / Node.js. */
function ensureImageDataGlobal(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.ImageData === "undefined") {
    class WorkerImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(
        dataOrWidth: Uint8ClampedArray | number,
        widthOrHeight: number,
        height?: number,
      ) {
        if (typeof dataOrWidth === "number") {
          this.width = dataOrWidth;
          this.height = widthOrHeight;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
        } else {
          this.data = dataOrWidth;
          this.width = widthOrHeight;
          this.height = height ?? Math.floor(dataOrWidth.length / (widthOrHeight * 4));
        }
      }
    }
    g.ImageData = WorkerImageData;
  }
}

function instantiateFactory<T>(
  factory: (opts?: Record<string, unknown>) => Promise<T>,
  wasmModule: WebAssembly.Module,
): Promise<T> {
  ensureImageDataGlobal();
  return factory({
    noInitialRun: true,
    instantiateWasm: (
      imports: WebAssembly.Imports,
      callback: (instance: WebAssembly.Instance) => void,
    ) => {
      const instance = new WebAssembly.Instance(wasmModule, imports);
      callback(instance);
      return instance.exports;
    },
  });
}

let jpegDecPromise: Promise<Awaited<ReturnType<typeof mozjpegDecFactory>>> | null = null;
let webpDecPromise: Promise<Awaited<ReturnType<typeof webpDecFactory>>> | null = null;
let webpEncPromise: Promise<Awaited<ReturnType<typeof webpEncFactory>>> | null = null;

function getJpegDecoder() {
  if (!jpegDecPromise) {
    jpegDecPromise = instantiateFactory(mozjpegDecFactory, mozjpegDecWasm);
  }
  return jpegDecPromise;
}

function getWebpDecoder() {
  if (!webpDecPromise) {
    webpDecPromise = instantiateFactory(webpDecFactory, webpDecWasm);
  }
  return webpDecPromise;
}

function getWebpEncoder() {
  if (!webpEncPromise) {
    webpEncPromise = instantiateFactory(webpEncFactory, webpEncWasm);
  }
  return webpEncPromise;
}

export async function decodeJpegWasm(bytes: Uint8Array): Promise<RgbaImage> {
  const mod = await getJpegDecoder();
  // preserveOrientation = false instructs mozjpeg_dec to auto-apply EXIF rotation
  const res = mod.decode(bytes, false);
  if (!res || !res.data || res.width <= 0 || res.height <= 0) {
    throw new Error("Failed to decode JPEG image");
  }
  return {
    width: res.width,
    height: res.height,
    data: new Uint8ClampedArray(res.data),
  };
}

export async function decodeWebpWasm(bytes: Uint8Array): Promise<RgbaImage> {
  const mod = await getWebpDecoder();
  const res = mod.decode(bytes);
  if (!res || !res.data || res.width <= 0 || res.height <= 0) {
    throw new Error("Failed to decode WebP image");
  }
  return {
    width: res.width,
    height: res.height,
    data: new Uint8ClampedArray(res.data),
  };
}

export async function encodeWebpWasm(
  image: RgbaImage,
  options: { lossless?: boolean; quality?: number } = {},
): Promise<Uint8Array> {
  const mod = await getWebpEncoder();
  const lossless = options.lossless ? 1 : 0;
  // In libwebp lossless mode, quality/method trade CPU time for file size only (pixels stay 100% bit-exact).
  const quality = options.quality ?? (lossless ? 60 : 92);
  const method = lossless ? 2 : 4;
  const res = mod.encode(image.data, image.width, image.height, {
    quality,
    target_size: 0,
    target_PSNR: 0,
    method,
    sns_strength: 50,
    filter_strength: lossless ? 60 : 35,
    filter_sharpness: 0,
    filter_type: 1,
    partitions: 0,
    segments: 4,
    pass: 1,
    show_compressed: 0,
    preprocessing: 0,
    autofilter: 0,
    partition_limit: 0,
    alpha_compression: 1,
    alpha_filtering: 1,
    alpha_quality: 100,
    lossless,
    exact: lossless,
    image_hint: 0,
    emulate_jpeg_size: 0,
    thread_level: 0,
    low_memory: 0,
    near_lossless: 100,
    use_delta_palette: 0,
    use_sharp_yuv: lossless ? 0 : 1,
  });
  if (!res) {
    throw new Error("Failed to encode WebP image");
  }
  return new Uint8Array(res);
}
