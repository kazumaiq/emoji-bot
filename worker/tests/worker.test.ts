import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import mozjpegDecFactory from "@jsquash/jpeg/codec/dec/mozjpeg_dec.js";
import webpDecFactory from "@jsquash/webp/codec/dec/webp_dec.js";
import webpEncFactory from "@jsquash/webp/codec/enc/webp_enc.js";

import {
  BotEngine,
  DEFAULT_REQUIRED_CHANNELS,
  isChatMemberSubscribed,
  parseRequiredChannels,
} from "../src/bot_engine.ts";
import { E, getEffectId, nextEffectKey } from "../src/emojis.ts";
import {
  CUSTOM_EMOJI_SIZE,
  STICKER_MAX_SIDE,
  applyCrispSharpen,
  decodeImage,
  detectImageFormat,
  inspectImageHeader,
  iosRowStepPx,
  makeCustomEmoji,
  makeSticker,
  parseGridText,
  preparePuzzleCanvas,
  recommendGrid,
  registerDefaultCodecs,
  renderPuzzlePreview,
  resizeRgba,
  slicePuzzleTile,
  smearTransparentEdges,
  trimTransparentBorders,
} from "../src/image_engine.ts";
import { generatePackShortName } from "../src/jobs.ts";
import {
  emojiStudioKb,
  mainMenuKb,
  puzzleConfigKb,
  settingsKb,
  stripKeyboardExtras,
  subscriptionGateKb,
} from "../src/keyboards.ts";
import type { BannerNav } from "../src/media_nav.ts";
import { decodePng, encodePng, isPng } from "../src/png.ts";
import type { BotStorage } from "../src/storage.ts";
import { TelegramApiError, type TelegramClient } from "../src/telegram.ts";
import {
  buildPuzzleHtml,
  emojiStudioCaption,
  escapeHtml,
  mainMenuCaption,
  puzzleConfigCaption,
  renderProgressBar,
  subscriptionGateCaption,
} from "../src/texts.ts";
import {
  nextSeamMode,
  normalizeSeamMode,
  type ChannelCheckStatus,
  type InlineKeyboardMarkup,
  type RgbaImage,
  type TgChatMember,
  type UserProfile,
} from "../src/types.ts";

// Polyfill ImageData for Emscripten embind in Node.js (exact same logic as worker/src/codecs.ts)
if (typeof (globalThis as Record<string, unknown>).ImageData === "undefined") {
  (globalThis as Record<string, unknown>).ImageData = class NodeImageData {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray, width: number, height?: number) {
      this.data = data;
      this.width = width;
      this.height = height ?? Math.floor(data.length / (width * 4));
    }
  };
}

function loadWasmModule(relPath: string): WebAssembly.Module {
  const bytes = fs.readFileSync(path.resolve(process.cwd(), relPath));
  return new WebAssembly.Module(bytes);
}

async function initEmscripten<T>(
  factory: (opts?: Record<string, unknown>) => Promise<T>,
  wasmPath: string,
): Promise<T> {
  const mod = loadWasmModule(wasmPath);
  return factory({
    noInitialRun: true,
    instantiateWasm: (
      imports: WebAssembly.Imports,
      cb: (inst: WebAssembly.Instance) => void,
    ) => {
      const inst = new WebAssembly.Instance(mod, imports);
      cb(inst);
      return inst.exports;
    },
  });
}

const jpegDecP = initEmscripten(
  mozjpegDecFactory,
  "node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm",
);
const webpDecP = initEmscripten(
  webpDecFactory,
  "node_modules/@jsquash/webp/codec/dec/webp_dec.wasm",
);
const webpEncP = initEmscripten(
  webpEncFactory,
  "node_modules/@jsquash/webp/codec/enc/webp_enc.wasm",
);

registerDefaultCodecs({
  decodeJpeg: async (bytes) => {
    const m = await jpegDecP;
    const res = m.decode(bytes, false);
    assert.ok(res && res.width > 0);
    return { width: res.width, height: res.height, data: new Uint8ClampedArray(res.data) };
  },
  decodeWebp: async (bytes) => {
    const m = await webpDecP;
    const res = m.decode(bytes);
    assert.ok(res && res.width > 0);
    return { width: res.width, height: res.height, data: new Uint8ClampedArray(res.data) };
  },
  encodeWebp: async (img, opts = {}) => {
    const m = await webpEncP;
    const lossless = opts.lossless ? 1 : 0;
    const res = m.encode(img.data, img.width, img.height, {
      quality: opts.quality ?? (lossless ? 60 : 92),
      target_size: 0,
      target_PSNR: 0,
      method: lossless ? 2 : 4,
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
    assert.ok(res);
    return new Uint8Array(res);
  },
});

/** Generate real-world Pillow test images in PNG/JPEG/WebP formats for cross-verification. */
function makePillowFixture(pyExpr: string): Uint8Array {
  const b64 = execFileSync(
    "python3",
    [
      "-c",
      `import io, base64; from PIL import Image, ImageDraw; buf = io.BytesIO()\n${pyExpr}\nprint(base64.b64encode(buf.getvalue()).decode())`,
    ],
    { encoding: "utf8" },
  ).trim();
  return new Uint8Array(Buffer.from(b64, "base64"));
}

test("PNG codec round-trips RGBA, RGB, Palette+tRNS, Grayscale, Gray+Alpha, and Adam7", async () => {
  const fixtures: Array<{ name: string; bytes: Uint8Array; expectAlpha: boolean }> = [
    {
      name: "RGBA transparent",
      bytes: makePillowFixture(`
img = Image.new("RGBA", (64, 48), (0, 0, 0, 0))
ImageDraw.Draw(img).ellipse((8, 6, 56, 42), fill=(255, 80, 120, 255))
img.save(buf, format="PNG")
`),
      expectAlpha: true,
    },
    {
      name: "RGB opaque",
      bytes: makePillowFixture(`
img = Image.new("RGB", (50, 40), (30, 120, 220))
img.save(buf, format="PNG")
`),
      expectAlpha: false,
    },
    {
      name: "Indexed Palette with tRNS transparency",
      bytes: makePillowFixture(`
img = Image.new("RGBA", (40, 40), (0, 0, 0, 0))
ImageDraw.Draw(img).rectangle((10, 10, 30, 30), fill=(10, 200, 90, 255))
img = img.quantize(colors=16)
img.save(buf, format="PNG")
`),
      expectAlpha: true,
    },
    {
      name: "Grayscale + Alpha",
      bytes: makePillowFixture(`
img = Image.new("LA", (32, 32), (200, 128))
img.save(buf, format="PNG")
`),
      expectAlpha: true,
    },
    {
      name: "Adam7 Interlaced RGBA",
      bytes: makePillowFixture(`
img = Image.new("RGBA", (37, 29), (12, 34, 56, 200))
img.save(buf, format="PNG", interlace=1)
`),
      expectAlpha: true,
    },
  ];

  for (const fx of fixtures) {
    assert.equal(isPng(fx.bytes), true, fx.name);
    const { image, info } = await decodeImage(fx.bytes);
    assert.ok(image.width > 0 && image.height > 0, fx.name);
    assert.equal(info.hasAlpha, fx.expectAlpha, fx.name);

    // Re-encode with our native CompressionStream PNG encoder and verify exact pixel equality
    const encoded = await encodePng(image);
    assert.equal(isPng(encoded), true, fx.name);
    const redecoded = await decodePng(encoded);
    assert.equal(redecoded.width, image.width);
    assert.equal(redecoded.height, image.height);
    assert.deepEqual(redecoded.data, image.data, `lossless round-trip failed for ${fx.name}`);
  }
});

test("WASM MozJPEG & libwebp decode/encode + header inspection", async () => {
  const jpg = makePillowFixture(`
img = Image.new("RGB", (320, 200), (40, 90, 180))
ImageDraw.Draw(img).rectangle((40, 40, 280, 160), fill=(250, 160, 40))
img.save(buf, format="JPEG", quality=92)
`);
  const hdrJpg = inspectImageHeader(jpg);
  assert.deepEqual(hdrJpg, { width: 320, height: 200, hasAlpha: false, sourceFormat: "JPEG" });

  const decJpg = await decodeImage(jpg);
  assert.equal(decJpg.info.width, 320);
  assert.equal(decJpg.info.height, 200);
  assert.equal(decJpg.info.sourceFormat, "JPEG");

  const webp = makePillowFixture(`
img = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
ImageDraw.Draw(img).ellipse((20, 20, 236, 236), fill=(120, 220, 255, 255))
img.save(buf, format="WEBP", lossless=True)
`);
  const hdrWebp = inspectImageHeader(webp);
  assert.equal(hdrWebp?.width, 256);
  assert.equal(hdrWebp?.height, 256);
  assert.equal(hdrWebp?.sourceFormat, "WEBP");

  const decWebp = await decodeImage(webp);
  assert.equal(decWebp.info.width, 256);
  assert.equal(decWebp.info.hasAlpha, true);
});

test("makeCustomEmoji produces strict 100x100 Lossless WebP with auto-trim, preserved alpha & smeared edges", async () => {
  const png = makePillowFixture(`
img = Image.new("RGBA", (400, 200), (0, 0, 0, 0))
ImageDraw.Draw(img).rounded_rectangle((40, 20, 360, 180), radius=30, fill=(255, 50, 100, 255))
img.save(buf, format="PNG")
`);
  const fitEmoji = await makeCustomEmoji(png, { fitMode: "fit", sharpen: true });
  assert.equal(fitEmoji.width, CUSTOM_EMOJI_SIZE);
  assert.equal(fitEmoji.height, CUSTOM_EMOJI_SIZE);
  assert.equal(fitEmoji.mimeExt, "webp");
  assert.equal(detectImageFormat(fitEmoji.data), "WEBP");
  assert.ok(fitEmoji.data.byteLength <= 500 * 1024);

  const { image: decoded } = await decodeImage(fitEmoji.data);
  assert.equal(decoded.width, 100);
  assert.equal(decoded.height, 100);
  // Top-left corner must remain transparent (alpha=0) in fit mode
  assert.equal(decoded.data[3], 0);
  // Auto-trim maximizes subject width to full 100px (pixel at x=1, y=50 must be opaque!)
  assert.equal(decoded.data[(50 * 100 + 1) * 4 + 3], 255);
  // Center must be opaque red-pink with zero halo distortion
  const mid = (50 * 100 + 50) * 4;
  assert.equal(decoded.data[mid + 3], 255);
  assert.equal(decoded.data[mid], 255);
  assert.equal(decoded.data[mid + 1], 50);
  assert.equal(decoded.data[mid + 2], 100);

  const coverEmoji = await makeCustomEmoji(png, { fitMode: "cover", sharpen: false });
  assert.equal(coverEmoji.width, 100);
  assert.equal(coverEmoji.height, 100);
  assert.equal(coverEmoji.mimeExt, "webp");
});

test("makeSticker produces 512px longest side Lossless WebP with outline, rounded corners, shadow & square fit", async () => {
  const png = makePillowFixture(`
img = Image.new("RGBA", (600, 300), (0, 0, 0, 0))
ImageDraw.Draw(img).ellipse((40, 20, 560, 280), fill=(90, 200, 255, 255))
img.save(buf, format="PNG")
`);
  const basic = await makeSticker(png, { outlinePx: 0, roundedCorners: false, shadow: false });
  assert.equal(Math.max(basic.width, basic.height), STICKER_MAX_SIDE);
  assert.ok(basic.width <= 512 && basic.height <= 512);
  assert.equal(basic.mimeExt, "webp");
  assert.equal(detectImageFormat(basic.data), "WEBP");
  assert.ok(basic.data.byteLength <= 500 * 1024);

  const styled = await makeSticker(png, {
    outlinePx: 10,
    roundedCorners: true,
    shadow: true,
    squareFit: true,
  });
  assert.equal(styled.width, 512);
  assert.equal(styled.height, 512);
  assert.equal(styled.mimeExt, "webp");
  assert.ok(styled.data.byteLength <= 500 * 1024);
});

test("Puzzle slicing (seamless 0px & text_safe 3px) outputs Lossless WebP + live preview rendering", async () => {
  const jpg = makePillowFixture(`
img = Image.new("RGB", (800, 600), (20, 30, 50))
ImageDraw.Draw(img).ellipse((100, 80, 700, 520), fill=(240, 120, 60))
img.save(buf, format="JPEG", quality=90)
`);

  const t0 = performance.now();
  const canvas = await preparePuzzleCanvas(jpg, 4, 3, {
    fitMode: "cover",
    seamMode: "seamless",
    sharpen: true,
  });
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 300);

  for (let i = 0; i < 12; i++) {
    const tile = await slicePuzzleTile(canvas, 4, 3, i, "seamless");
    assert.equal(tile.width, 100);
    assert.equal(tile.height, 100);
    assert.equal(tile.mimeExt, "webp");
    assert.equal(detectImageFormat(tile.data), "WEBP");
  }
  const elapsed = performance.now() - t0;
  console.log(`4x3 seamless puzzle (decode+resize+sharpen+12 tiles Lossless WebP): ${elapsed.toFixed(1)} ms`);

  // Text-safe 3px mode (cover mode places opaque image right at x=3, y=3)
  const canvasTs = await preparePuzzleCanvas(jpg, 3, 2, {
    fitMode: "cover",
    seamMode: "text_safe",
    sharpen: false,
  });
  assert.equal(canvasTs.width, 3 * 94);
  assert.equal(canvasTs.height, 2 * 94);
  const tsTile = await slicePuzzleTile(canvasTs, 3, 2, 0, "text_safe");
  assert.equal(tsTile.mimeExt, "webp");
  const { image: decTile } = await decodeImage(tsTile.data);
  assert.equal(decTile.width, 100);
  assert.equal(decTile.height, 100);
  // Outer 3px padding must be transparent (alpha=0) AND keep exact smeared RGB through lossless WebP
  const padPx = (50 * 100 + 2) * 4;
  assert.equal(decTile.data[padPx + 3], 0);
  assert.ok(decTile.data[padPx] > 0 || decTile.data[padPx + 1] > 0 || decTile.data[padPx + 2] > 0);

  // Preview rendering
  const preview = await renderPuzzlePreview(jpg, 4, 3, { fitMode: "fit", seamMode: "ios_fix" });
  assert.equal(isPng(preview), true);
  const decPrev = await decodePng(preview);
  assert.ok(decPrev.width > 0 && decPrev.height > 0);
});

test("iOS overlap compensation (ios_fix) reassembles bit-exact on Telegram iOS & prefers crack-free grids", async () => {
  // 1. Verify calibrated iOS row steps across grid sizes
  assert.equal(iosRowStepPx(4, 1), 100);
  assert.equal(iosRowStepPx(3, 3), 90);
  assert.equal(iosRowStepPx(4, 2), 90);
  assert.equal(iosRowStepPx(6, 2), 89);
  assert.equal(iosRowStepPx(10, 10), 86);

  // 2. Build a 2:1 opaque diagonal banner and slice 4x2 in ios_fix mode
  const banner = makePillowFixture(`
img = Image.new("RGB", (800, 400), (15, 18, 30))
d = ImageDraw.Draw(img)
d.ellipse((30, 30, 770, 370), fill=(120, 40, 210), outline=(255, 255, 255), width=12)
d.line([(60, 60), (740, 340)], fill=(255, 230, 80), width=16)
d.line([(60, 340), (740, 60)], fill=(80, 240, 255), width=16)
img.save(buf, format="PNG")
`);

  const stepY = iosRowStepPx(4, 2);
  const canvas = await preparePuzzleCanvas(banner, 4, 2, {
    fitMode: "cover",
    seamMode: "ios_fix",
    sharpen: false,
  });
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, stepY + 100); // 190 px

  // Slice all 8 tiles and simulate Telegram iOS compositing each row at y = r * stepY
  const reassembled = new Uint8ClampedArray(canvas.width * canvas.height * 4);
  for (let i = 0; i < 8; i++) {
    const asset = await slicePuzzleTile(canvas, 4, 2, i, "ios_fix");
    assert.equal(asset.width, 100);
    assert.equal(asset.height, 100);
    assert.equal(asset.mimeExt, "webp");
    const { image: tile } = await decodeImage(asset.data);
    const r = Math.floor(i / 4);
    const c = i % 4;
    const ox = c * 100;
    const oy = r * stepY;
    for (let y = 0; y < 100; y++) {
      for (let x = 0; x < 100; x++) {
        const si = (y * 100 + x) * 4;
        const di = ((oy + y) * canvas.width + (ox + x)) * 4;
        reassembled[di] = tile.data[si];
        reassembled[di + 1] = tile.data[si + 1];
        reassembled[di + 2] = tile.data[si + 2];
        reassembled[di + 3] = tile.data[si + 3];
      }
    }
  }
  // Every single pixel on iOS must match the true canvas with ZERO diff (no missing seam strip!)
  let diffs = 0;
  for (let i = 0; i < canvas.data.length; i++) {
    if (canvas.data[i] !== reassembled[i]) diffs++;
  }
  assert.equal(diffs, 0, `expected 0 diffs on iOS reassembly, got ${diffs}`);

  // 3. Wide 2:1 logo recommends 4x2 (zero iOS vertical cracks, zero empty columns) instead of 6x3
  assert.deepEqual(recommendGrid(1200, 600), [4, 2]);
  assert.deepEqual(recommendGrid(1300, 600), [4, 2]);
  assert.deepEqual(recommendGrid(1600, 400), [4, 1]);

  // 4. trimTransparentBorders default strips invisible alpha<=8 export dust
  const dusty: RgbaImage = { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4) };
  // Invisible alpha=5 pixel at (1, 1)
  dusty.data[(1 * 20 + 1) * 4 + 3] = 5;
  // Visible opaque square at (6..13, 6..13)
  for (let y = 6; y < 14; y++) {
    for (let x = 6; x < 14; x++) {
      const i = (y * 20 + x) * 4;
      dusty.data[i] = 200;
      dusty.data[i + 3] = 255;
    }
  }
  const cleanTrim = trimTransparentBorders(dusty);
  assert.equal(cleanTrim.width, 8);
  assert.equal(cleanTrim.height, 8);

  // 5. SeamMode helpers & UI labels
  assert.equal(normalizeSeamMode(undefined), "ios_fix");
  assert.equal(normalizeSeamMode("seamless"), "seamless");
  assert.equal(nextSeamMode("ios_fix"), "seamless");
  assert.equal(nextSeamMode("seamless"), "text_safe");
  assert.equal(nextSeamMode("text_safe"), "ios_fix");

  const kb = puzzleConfigKb({
    cols: 4,
    rows: 2,
    recCols: 4,
    recRows: 2,
    fitMode: "fit",
    seamMode: "ios_fix",
    sharpen: true,
  });
  const seamBtn = kb.inline_keyboard.flat().find((b) => b.callback_data === "pzl:toggle:seam");
  assert.equal(seamBtn?.text, "Швы: iPhone/iOS");
  assert.ok(kb.inline_keyboard.flat().some((b) => b.callback_data === "pzl:grid:4:2"));

  const cap = puzzleConfigCaption({
    info: { width: 1200, height: 600, hasAlpha: true, sourceFormat: "PNG" },
    cols: 6,
    rows: 2,
    recommended: [4, 2],
    fitMode: "fit",
    seamMode: "ios_fix",
    sharpen: true,
  });
  assert.ok(cap.includes("iPhone / iOS"));
  assert.ok(cap.includes("Авто 4×2"));
});

test("Alpha-aware sharpen produces zero edge halo, linear-light downscale preserves bright lines, and monochrome UI is unambiguous", () => {
  // 1. Uniform colored square on transparent background: alpha-aware sharpen MUST NOT brighten edges
  const sq: RgbaImage = {
    width: 16,
    height: 16,
    data: new Uint8ClampedArray(16 * 16 * 4),
  };
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      const i = (y * 16 + x) * 4;
      sq.data[i] = 120;
      sq.data[i + 1] = 80;
      sq.data[i + 2] = 180;
      sq.data[i + 3] = 255;
    }
  }
  const sharpened = applyCrispSharpen(sq, 0.5, 1);
  // Edge pixel (4, 4) bordering transparent pixels must stay exact (120, 80, 180), NOT blown out
  const edge = (4 * 16 + 4) * 4;
  assert.equal(sharpened.data[edge], 120);
  assert.equal(sharpened.data[edge + 1], 80);
  assert.equal(sharpened.data[edge + 2], 180);
  assert.equal(sharpened.data[edge + 3], 255);

  // 2. Linear-light downscale preserves luminance of alternating 1px white/black stripes (~186 sRGB, not crushed 127)
  const stripes: RgbaImage = {
    width: 64,
    height: 64,
    data: new Uint8ClampedArray(64 * 64 * 4),
  };
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      const v = x % 2 === 0 ? 255 : 0;
      stripes.data[i] = v;
      stripes.data[i + 1] = v;
      stripes.data[i + 2] = v;
      stripes.data[i + 3] = 255;
    }
  }
  const down = resizeRgba(stripes, 16, 16);
  const centerLuma = down.data[(8 * 16 + 8) * 4];
  assert.ok(centerLuma >= 170 && centerLuma <= 200, `expected linear-light ~186, got ${centerLuma}`);

  // 3. trimTransparentBorders tightly strips empty padding
  const trimmed = trimTransparentBorders(sq, 2);
  assert.equal(trimmed.width, 8);
  assert.equal(trimmed.height, 8);

  // 4. Wide logo recommends wide banner grid without wasted empty rows
  const [bannerCols, bannerRows] = recommendGrid(1200, 400);
  assert.ok(bannerCols >= 3 && bannerCols / bannerRows >= 2.5);

  // 5. Monochrome mask toggle is never truncated, sits on its own row, and warns clearly when enabled
  const kbOff = emojiStudioKb({
    queuedCount: 1,
    fitMode: "fit",
    needsRepainting: false,
    sharpen: true,
    isExistingPack: false,
  });
  const monoRowOff = kbOff.inline_keyboard.find((r) =>
    r.some((b) => b.callback_data === "emj:toggle:repaint"),
  );
  assert.ok(monoRowOff && monoRowOff.length === 1);
  assert.ok(monoRowOff[0].text.includes("Монохром-маска"));
  assert.equal(monoRowOff[0].style, undefined);

  const kbOn = emojiStudioKb({
    queuedCount: 1,
    fitMode: "fit",
    needsRepainting: true,
    sharpen: true,
    isExistingPack: false,
  });
  const monoRowOn = kbOn.inline_keyboard.find((r) =>
    r.some((b) => b.callback_data === "emj:toggle:repaint"),
  );
  assert.equal(monoRowOn?.[0].style, "danger");

  const capOn = emojiStudioCaption({
    queuedCount: 1,
    fitMode: "fit",
    needsRepainting: true,
    sharpen: true,
    fallbackEmoji: "✨",
    isExistingPack: false,
  });
  assert.ok(capOn.includes("Монохром-маска"));
  assert.ok(capOn.includes("1 цветом"));
});

test("Edge-smearing propagates RGB to transparent neighbors without changing alpha", () => {
  const img: RgbaImage = {
    width: 4,
    height: 4,
    data: new Uint8ClampedArray(4 * 4 * 4),
  };
  // Single opaque pixel at (2, 2) = pure green
  const c = (2 * 4 + 2) * 4;
  img.data[c] = 10;
  img.data[c + 1] = 240;
  img.data[c + 2] = 20;
  img.data[c + 3] = 255;

  const smeared = smearTransparentEdges(img, 2);
  // Neighbor (1, 2) must keep alpha=0 but inherit green RGB
  const n = (2 * 4 + 1) * 4;
  assert.equal(smeared.data[n + 3], 0);
  assert.equal(smeared.data[n], 10);
  assert.equal(smeared.data[n + 1], 240);
  assert.equal(smeared.data[n + 2], 20);
});

test("Grid helpers, pack short_name, keyboards fallback, and HTML formatting", () => {
  assert.deepEqual(recommendGrid(1000, 1000), [4, 4]);
  const [wc, wr] = recommendGrid(1600, 900);
  assert.ok(wc > wr);

  assert.deepEqual(parseGridText("5x3"), { grid: [5, 3], error: null });
  assert.deepEqual(parseGridText("4×4"), { grid: [4, 4], error: null });
  assert.ok(parseGridText("1x1").error);
  assert.ok(parseGridText("12x12").error);
  assert.ok(parseGridText("abc").error);

  const sn = generatePackShortName("pzl", "MyEmojiStudioBot");
  assert.ok(sn.length <= 64);
  assert.ok(sn.endsWith("_by_myemojistudiobot"));
  assert.match(sn, /^[a-z][a-z0-9_]+$/);

  const html = buildPuzzleHtml(["1", "2", "3", "4", "5", "6"], 3, 2, "🧩");
  assert.equal(html.split("\n").length, 2);
  assert.ok(!html.includes("> <"));
  assert.ok(html.includes('<tg-emoji emoji-id="6">🧩</tg-emoji>'));

  // Non-Premium keyboard fallback strips icon_custom_emoji_id & style and keeps readable text
  const stripped = stripKeyboardExtras(mainMenuKb());
  for (const row of stripped.inline_keyboard) {
    for (const button of row) {
      assert.equal(button.icon_custom_emoji_id, undefined);
      assert.equal(button.style, undefined);
      assert.ok(button.text.length > 0);
    }
  }

  // Verify puzzle config & settings keyboards build cleanly
  const pkb = puzzleConfigKb({
    cols: 4,
    rows: 4,
    recCols: 4,
    recRows: 4,
    fitMode: "fit",
    seamMode: "seamless",
    sharpen: true,
  });
  assert.ok(pkb.inline_keyboard.length >= 7);

  const user: UserProfile = {
    user_id: 1,
    username: "tester",
    first_name: "Test",
    joined_at: "2026-12-10T10:00:00Z",
    effect_key: "fire",
    animations_enabled: true,
    sharpen_enabled: true,
    default_puzzle_fit: "fit",
    default_puzzle_seam: "seamless",
    default_emoji_fit: "fit",
    sticker_outline: 0,
    sticker_rounded: false,
    sticker_shadow: false,
    sticker_square: false,
    puzzles_count: 4,
    emojis_count: 58,
    stickers_count: 12,
  };
  assert.ok(settingsKb(user).inline_keyboard.length === 4);
  const cap = mainMenuCaption(user, "Emoji<Studio>");
  assert.ok(cap.includes("Emoji&lt;Studio&gt;"));
  assert.ok(cap.includes("10.12.2к26"));
  assert.equal(renderProgressBar(5, 10, 10), "▰▰▰▰▰▱▱▱▱▱");
  assert.ok(getEffectId("fire"));
  assert.equal(nextEffectKey("fire"), "sparkles");
  assert.ok(E.PUZZLE.html().includes(E.PUZZLE.id));
  assert.equal(escapeHtml('a<b>&"c'), "a&lt;b&gt;&amp;&quot;c");
});

test("Mandatory subscription helpers, keyboard, fallback, and HTML caption", () => {
  assert.equal(DEFAULT_REQUIRED_CHANNELS.length, 2);
  assert.equal(DEFAULT_REQUIRED_CHANNELS[0].chatId, "@kazumaiqq");
  assert.equal(DEFAULT_REQUIRED_CHANNELS[0].url, "https://t.me/kazumaiqq");
  assert.equal(DEFAULT_REQUIRED_CHANNELS[1].chatId, "@cxrnermusic");
  assert.equal(DEFAULT_REQUIRED_CHANNELS[1].url, "https://t.me/cxrnermusic");

  // Telegram chat member status checks
  assert.equal(isChatMemberSubscribed({ status: "creator" }), true);
  assert.equal(isChatMemberSubscribed({ status: "administrator" }), true);
  assert.equal(isChatMemberSubscribed({ status: "member" }), true);
  assert.equal(isChatMemberSubscribed({ status: "restricted", is_member: true }), true);
  assert.equal(isChatMemberSubscribed({ status: "restricted", is_member: false }), false);
  assert.equal(isChatMemberSubscribed({ status: "restricted" }), false);
  assert.equal(isChatMemberSubscribed({ status: "left" }), false);
  assert.equal(isChatMemberSubscribed({ status: "kicked" }), false);
  assert.equal(isChatMemberSubscribed(null), false);

  // Env parser
  assert.deepEqual(parseRequiredChannels(undefined), [...DEFAULT_REQUIRED_CHANNELS]);
  assert.deepEqual(parseRequiredChannels("   "), [...DEFAULT_REQUIRED_CHANNELS]);
  assert.deepEqual(parseRequiredChannels("off"), []);
  assert.deepEqual(parseRequiredChannels("https://t.me/kazumaiqq, @cxrnermusic|Спонсор"), [
    { chatId: "@kazumaiqq", title: "@kazumaiqq", url: "https://t.me/kazumaiqq" },
    { chatId: "@cxrnermusic", title: "Спонсор", url: "https://t.me/cxrnermusic" },
  ]);
  assert.deepEqual(parseRequiredChannels("-1001234567890|Приватный|https://t.me/+abc123"), [
    { chatId: "-1001234567890", title: "Приватный", url: "https://t.me/+abc123" },
  ]);

  // Gate keyboard & caption
  const statuses: ChannelCheckStatus[] = [
    { channel: DEFAULT_REQUIRED_CHANNELS[0], subscribed: true },
    { channel: DEFAULT_REQUIRED_CHANNELS[1], subscribed: false },
  ];
  const kb = subscriptionGateKb(statuses);
  assert.equal(kb.inline_keyboard.length, 3);
  assert.equal(kb.inline_keyboard[0][0].url, "https://t.me/kazumaiqq");
  assert.equal(kb.inline_keyboard[0][0].style, undefined);
  assert.equal(kb.inline_keyboard[0][0].icon_custom_emoji_id, E.CHECK.id);
  assert.equal(kb.inline_keyboard[1][0].url, "https://t.me/cxrnermusic");
  assert.equal(kb.inline_keyboard[1][0].style, "primary");
  assert.equal(kb.inline_keyboard[2][0].callback_data, "sub:check");
  assert.equal(kb.inline_keyboard[2][0].style, "success");

  const stripped = stripKeyboardExtras(kb);
  assert.equal(stripped.inline_keyboard[0][0].icon_custom_emoji_id, undefined);
  assert.equal(stripped.inline_keyboard[0][0].url, "https://t.me/kazumaiqq");
  assert.equal(stripped.inline_keyboard[2][0].callback_data, "sub:check");

  const cap = subscriptionGateCaption("EmojiStudio", statuses);
  assert.ok(cap.includes("https://t.me/kazumaiqq"));
  assert.ok(cap.includes("https://t.me/cxrnermusic"));
  assert.ok(cap.includes("подписан"));
  assert.ok(cap.includes("нужна подписка"));
  assert.ok(!cap.includes("Подсказка для админа"));
});

test("BotEngine gates messages and callbacks until user subscribes to both required channels", async () => {
  const seen = new Set<number>();
  const meta = new Map<string, string>();
  const users = new Map<number, UserProfile>();
  const memberStates = new Map<string, TgChatMember | Error>();
  let getChatMemberCalls = 0;

  const sentScreens: Array<{ banner: string; caption: string; markup: InlineKeyboardMarkup }> = [];
  const editedScreens: Array<{ banner: string; caption: string; markup: InlineKeyboardMarkup }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; alert?: boolean }> = [];
  const sentMessages: Array<{ chatId: number; text: string }> = [];

  const mockStorage = {
    markUpdateSeen: (id: number) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    },
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => {
      meta.set(k, v);
    },
    deleteMeta: (k: string) => {
      meta.delete(k);
    },
    clearFsm: () => {},
    getFsm: () => ({ state: null, data: {} }),
    ensureUser: (userId: number, username: string | null, firstName: string) => {
      const profile: UserProfile = {
        user_id: userId,
        username,
        first_name: firstName,
        joined_at: "2026-12-10T10:00:00Z",
        effect_key: "fire",
        animations_enabled: false,
        sharpen_enabled: true,
        default_puzzle_fit: "fit",
        default_puzzle_seam: "seamless",
        default_emoji_fit: "fit",
        sticker_outline: 0,
        sticker_rounded: false,
        sticker_shadow: false,
        sticker_square: false,
        puzzles_count: 0,
        emojis_count: 0,
        stickers_count: 0,
      };
      users.set(userId, profile);
      return profile;
    },
    getUser: (userId: number) => users.get(userId) ?? mockStorage.ensureUser(userId, null, ""),
    getGlobalStats: () => ({
      usersTotal: users.size,
      packsTotal: 0,
      puzzlesTotal: 0,
      emojisTotal: 0,
      stickersTotal: 0,
      activeJobs: 0,
    }),
  } as unknown as BotStorage;

  const mockTg = {
    getChatMember: async (chatId: string | number, userId: number) => {
      getChatMemberCalls++;
      const entry = memberStates.get(`${chatId}:${userId}`);
      if (entry instanceof Error) throw entry;
      return entry ?? { status: "left" };
    },
    answerCallbackQuery: async (id: string, text?: string, showAlert = false) => {
      callbackAnswers.push({ id, text, alert: showAlert });
    },
    sendMessage: async (params: { chatId: number; text: string }) => {
      sentMessages.push({ chatId: params.chatId, text: params.text });
      return { message_id: 100, chat: { id: params.chatId, type: "private" }, date: 1 };
    },
  } as unknown as TelegramClient;

  const mockNav = {
    sendScreen: async (
      _chatId: number,
      banner: string,
      caption: string,
      markup: InlineKeyboardMarkup,
    ) => {
      sentScreens.push({ banner, caption, markup });
      return { message_id: 10, chat: { id: 1, type: "private" }, date: 1 };
    },
    editOrSendScreen: async (
      _msg: unknown,
      banner: string,
      caption: string,
      markup: InlineKeyboardMarkup,
    ) => {
      editedScreens.push({ banner, caption, markup });
      return { message_id: 10, chat: { id: 1, type: "private" }, date: 1 };
    },
  } as unknown as BannerNav;

  const engine = new BotEngine(
    mockTg,
    mockStorage,
    mockNav,
    "EmojiStudio",
    async () => {},
    new Set([881379104]),
  );

  // 1. Unsubscribed user sends /start -> blocked with subscription gate
  await engine.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: 42, first_name: "Alice" },
      chat: { id: 42, type: "private" },
      date: 1,
      text: "/start",
    },
  });
  assert.equal(getChatMemberCalls, 2);
  assert.equal(sentScreens.length, 1);
  assert.ok(sentScreens[0].caption.includes("https://t.me/kazumaiqq"));
  assert.ok(sentScreens[0].caption.includes("https://t.me/cxrnermusic"));
  assert.equal(sentScreens[0].markup.inline_keyboard[2][0].callback_data, "sub:check");
  assert.equal(users.size, 0);

  // 2. Unsubscribed user sends a photo directly -> blocked before downloading image
  await engine.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: 42, first_name: "Alice" },
      chat: { id: 42, type: "private" },
      date: 2,
      photo: [{ file_id: "f1", file_unique_id: "u1", width: 200, height: 200 }],
    },
  });
  assert.equal(sentScreens.length, 2);
  assert.ok(sentScreens[1].caption.includes("Доступ к студии EmojiStudio"));

  // 3. User subscribes to developer channel ONLY and clicks "Проверить подписку"
  memberStates.set("@kazumaiqq:42", { status: "member" });
  await engine.handleUpdate({
    update_id: 3,
    callback_query: {
      id: "cb1",
      from: { id: 42, first_name: "Alice" },
      data: "sub:check",
      message: {
        message_id: 10,
        chat: { id: 42, type: "private" },
        date: 3,
        animation: { file_id: "anim1", file_unique_id: "au1" },
      },
    },
  });
  assert.equal(editedScreens.length, 1);
  assert.ok(editedScreens[0].caption.includes("подписан"));
  assert.ok(editedScreens[0].caption.includes("нужна подписка"));
  assert.equal(callbackAnswers[0].alert, true);
  assert.ok(callbackAnswers[0].text?.includes("Канал спонсора"));

  // 4. User subscribes to sponsor channel too and clicks "Проверить подписку" -> enters main menu
  memberStates.set("@cxrnermusic:42", { status: "member" });
  await engine.handleUpdate({
    update_id: 4,
    callback_query: {
      id: "cb2",
      from: { id: 42, first_name: "Alice" },
      data: "sub:check",
      message: {
        message_id: 10,
        chat: { id: 42, type: "private" },
        date: 4,
        animation: { file_id: "anim1", file_unique_id: "au1" },
      },
    },
  });
  assert.equal(editedScreens.length, 2);
  assert.ok(editedScreens[1].caption.includes("студия премиум-эмодзи"));
  assert.equal(callbackAnswers[1].alert, false);
  assert.ok(meta.has("sub_ok:42"));

  // 5. Subsequent callback uses 5-min cache without extra getChatMember API calls
  const callsBeforeCacheHit = getChatMemberCalls;
  await engine.handleUpdate({
    update_id: 5,
    callback_query: {
      id: "cb3",
      from: { id: 42, first_name: "Alice" },
      data: "nav:settings",
      message: {
        message_id: 10,
        chat: { id: 42, type: "private" },
        date: 5,
        animation: { file_id: "anim1", file_unique_id: "au1" },
      },
    },
  });
  assert.equal(getChatMemberCalls, callsBeforeCacheHit);
  assert.equal(editedScreens.length, 3);
  assert.ok(editedScreens[2].caption.includes("Настройки студии"));

  // 6. Clean gate caption (no admin hint) even on getChatMember error, while /admin stays accessible
  memberStates.set(
    "@cxrnermusic:881379104",
    new TelegramApiError("getChatMember", 400, "Bad Request: member list is inaccessible"),
  );
  memberStates.set("@kazumaiqq:881379104", { status: "creator" });
  await engine.handleUpdate({
    update_id: 6,
    message: {
      message_id: 6,
      from: { id: 881379104, first_name: "kazumaiq" },
      chat: { id: 881379104, type: "private" },
      date: 6,
      text: "/start",
    },
  });
  assert.ok(!sentScreens[2].caption.includes("Подсказка для админа"));
  assert.ok(sentScreens[2].caption.includes("https://t.me/cxrnermusic"));

  await engine.handleUpdate({
    update_id: 7,
    message: {
      message_id: 7,
      from: { id: 881379104, first_name: "kazumaiq" },
      chat: { id: 881379104, type: "private" },
      date: 7,
      text: "/admin",
    },
  });
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes("@kazumaiqq, @cxrnermusic"));
});

