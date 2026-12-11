declare module "*.wasm" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}

declare module "@jsquash/jpeg/codec/dec/mozjpeg_dec.js" {
  interface MozJpegDecodeModule {
    decode(data: Uint8Array, preserveOrientation?: boolean): {
      data: Uint8ClampedArray;
      width: number;
      height: number;
    } | null;
  }
  const factory: (options?: Record<string, unknown>) => Promise<MozJpegDecodeModule>;
  export default factory;
}

declare module "@jsquash/webp/codec/dec/webp_dec.js" {
  interface WebPDecodeModule {
    decode(data: Uint8Array): {
      data: Uint8ClampedArray;
      width: number;
      height: number;
    } | null;
  }
  const factory: (options?: Record<string, unknown>) => Promise<WebPDecodeModule>;
  export default factory;
}

declare module "@jsquash/webp/codec/enc/webp_enc.js" {
  interface WebPEncodeModule {
    encode(
      data: Uint8Array | Uint8ClampedArray,
      width: number,
      height: number,
      options: Record<string, number>,
    ): Uint8Array | null;
  }
  const factory: (options?: Record<string, unknown>) => Promise<WebPEncodeModule>;
  export default factory;
}
