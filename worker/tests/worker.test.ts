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
import { generatePackShortName, processNextJobStep } from "../src/jobs.ts";
import {
  adminHomeKb,
  bannerStudioKb,
  emojiStudioKb,
  mainMenuKb,
  packDetailKb,
  packEditorKb,
  puzzleConfigKb,
  quickAlbumKb,
  settingsKb,
  stripKeyboardExtras,
  subscriptionGateKb,
} from "../src/keyboards.ts";
import type { BannerNav } from "../src/media_nav.ts";
import { decodePng, encodePng, isPng } from "../src/png.ts";
import type { BotStorage } from "../src/storage.ts";
import { TelegramApiError, type TelegramClient } from "../src/telegram.ts";
import {
  BANNER_STYLE_ORDER,
  recommendBannerGrid,
  renderTextBannerCanvas,
  renderTextBannerPreview,
} from "../src/text_banner.ts";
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
  type BuildJob,
  type ChannelCheckStatus,
  type ImageInfo,
  type InlineKeyboardMarkup,
  type InlineQueryResult,
  type InlineQueryResultArticle,
  type InlineQueryResultsButton,
  type PackRecord,
  type PackType,
  type PendingAlbum,
  type PendingAlbumKind,
  type RequiredChannel,
  type RgbaImage,
  type TgChatMember,
  type TgSticker,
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
    getDynamicRequiredChannels: (fallback: readonly RequiredChannel[]) => ({
      enabled: meta.get("req_channels_enabled") !== "0",
      channels: meta.has("req_channels_json")
        ? (JSON.parse(meta.get("req_channels_json")!) as RequiredChannel[])
        : [...fallback],
      isCustom: meta.has("req_channels_json"),
    }),
    clearFsm: () => {},
    clearPendingAlbum: () => {},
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
        default_puzzle_seam: "ios_fix",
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
      usersLast24h: users.size,
      usersLast7d: users.size,
      packsTotal: 0,
      puzzlesTotal: 0,
      emojisTotal: 0,
      stickersTotal: 0,
      activeJobs: 0,
      hasActiveBroadcast: false,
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
  assert.ok(sentMessages[0].text.includes("Админ-панель студии"));
  assert.ok(sentMessages[0].text.includes("Вкл (2 кан.)"));
});

// --- Full in-memory BotStorage harness for end-to-end feature tests ---

function createInMemoryStorage() {
  const seen = new Set<number>();
  const meta = new Map<string, string>();
  const users = new Map<number, UserProfile>();
  const fsmMap = new Map<number, { state: string | null; data: Record<string, unknown> }>();
  const queues = new Map<string, string[]>();
  const albums = new Map<number, PendingAlbum>();
  const packs = new Map<number, PackRecord>();
  const jobs = new Map<string, BuildJob>();
  const blobs = new Map<string, Uint8Array>();
  let nextPackId = 1;

  const storage = {
    seen,
    meta,
    users,
    packs,
    jobs,
    blobs,
    markUpdateSeen: (id: number) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    },
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => meta.set(k, v),
    deleteMeta: (k: string) => meta.delete(k),
    ensureUser: (userId: number, username: string | null = null, firstName = ""): UserProfile => {
      const existing = users.get(userId);
      if (existing) {
        existing.username = username;
        existing.first_name = firstName;
        return existing;
      }
      const profile: UserProfile = {
        user_id: userId,
        username,
        first_name: firstName,
        joined_at: new Date().toISOString(),
        effect_key: "fire",
        animations_enabled: false,
        sharpen_enabled: true,
        default_puzzle_fit: "fit",
        default_puzzle_seam: "ios_fix",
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
    getUser: (userId: number) => users.get(userId) ?? storage.ensureUser(userId),
    incrementStats: (
      userId: number,
      delta: { puzzles?: number; emojis?: number; stickers?: number },
    ) => {
      const u = storage.getUser(userId);
      u.puzzles_count += delta.puzzles ?? 0;
      u.emojis_count += delta.emojis ?? 0;
      u.stickers_count += delta.stickers ?? 0;
    },
    listUserIdsAfter: (lastUserId: number, limit: number) =>
      Array.from(users.keys())
        .filter((id) => id > lastUserId)
        .sort((a, b) => a - b)
        .slice(0, limit),
    getGlobalStats: () => ({
      usersTotal: users.size,
      usersLast24h: users.size,
      usersLast7d: users.size,
      packsTotal: packs.size,
      puzzlesTotal: 0,
      emojisTotal: 0,
      stickersTotal: 0,
      activeJobs: jobs.size,
      hasActiveBroadcast: Array.from(jobs.values()).some((j) => j.kind === "broadcast"),
    }),
    getDynamicRequiredChannels: (fallback: readonly RequiredChannel[]) => ({
      enabled: meta.get("req_channels_enabled") !== "0",
      channels: meta.has("req_channels_json")
        ? (JSON.parse(meta.get("req_channels_json")!) as RequiredChannel[])
        : [...fallback],
      isCustom: meta.has("req_channels_json"),
    }),
    setDynamicRequiredChannels: (chs: RequiredChannel[]) =>
      meta.set("req_channels_json", JSON.stringify(chs)),
    setRequiredChannelsEnabled: (en: boolean) => meta.set("req_channels_enabled", en ? "1" : "0"),
    resetDynamicRequiredChannels: () => {
      meta.delete("req_channels_json");
      meta.set("req_channels_enabled", "1");
    },
    getFsm: (uid: number) => fsmMap.get(uid) ?? { state: null, data: {} },
    setFsmState: (uid: number, state: string | null, data?: Record<string, unknown>) => {
      const prev = fsmMap.get(uid)?.data ?? {};
      fsmMap.set(uid, { state, data: data !== undefined ? data : prev });
    },
    updateFsmData: (uid: number, patch: Record<string, unknown>) => {
      const cur = fsmMap.get(uid) ?? { state: null, data: {} };
      const merged = { ...cur.data, ...patch };
      fsmMap.set(uid, { state: cur.state, data: merged });
      return merged;
    },
    clearFsm: (uid: number) => fsmMap.delete(uid),
    appendQueue: (prefix: string, uid: number, fileId: string) => {
      const key = `${prefix}:${uid}`;
      const list = queues.get(key) ?? [];
      list.push(fileId);
      queues.set(key, list);
      return list.length;
    },
    readQueue: (prefix: string, uid: number) => [...(queues.get(`${prefix}:${uid}`) ?? [])],
    countQueue: (prefix: string, uid: number) => (queues.get(`${prefix}:${uid}`) ?? []).length,
    clearQueue: (prefix: string, uid: number) => queues.delete(`${prefix}:${uid}`),
    upsertPendingAlbum: (params: {
      userId: number;
      chatId: number;
      kind: PendingAlbumKind;
      mediaGroupId: string;
      panelMessageId?: number | null;
      fileId: string;
      firstInfo?: ImageInfo | null;
      flushAt: number;
      maxItems?: number;
    }): PendingAlbum => {
      const prev = albums.get(params.userId);
      let fileIds = [params.fileId];
      let firstInfo = params.firstInfo ?? null;
      let panelMessageId = params.panelMessageId ?? null;
      if (prev && prev.mediaGroupId === params.mediaGroupId && prev.kind === params.kind) {
        fileIds = [...prev.fileIds];
        if (!fileIds.includes(params.fileId) && (!params.maxItems || fileIds.length < params.maxItems)) {
          fileIds.push(params.fileId);
        }
        if (prev.firstInfo) firstInfo = prev.firstInfo;
        if (panelMessageId === null) panelMessageId = prev.panelMessageId;
      }
      const next: PendingAlbum = {
        userId: params.userId,
        chatId: params.chatId,
        kind: params.kind,
        mediaGroupId: params.mediaGroupId,
        panelMessageId,
        fileIds,
        firstInfo,
        flushAt: params.flushAt,
      };
      albums.set(params.userId, next);
      return next;
    },
    popDuePendingAlbums: (nowMs: number) => {
      const due: PendingAlbum[] = [];
      for (const [uid, album] of albums.entries()) {
        if (album.flushAt <= nowMs) {
          due.push(album);
          albums.delete(uid);
        }
      }
      return due;
    },
    getNextPendingAlbumFlushAt: () => {
      let min: number | null = null;
      for (const a of albums.values()) {
        if (min === null || a.flushAt < min) min = a.flushAt;
      }
      return min;
    },
    clearPendingAlbum: (uid: number) => albums.delete(uid),
    createPackRecord: (params: {
      userId: number;
      packType: PackType;
      shortName: string;
      title: string;
      itemsCount: number;
      gridCols?: number;
      gridRows?: number;
      emojiIds?: string[];
      needsRepainting?: boolean;
    }): PackRecord => {
      const rec: PackRecord = {
        id: nextPackId++,
        user_id: params.userId,
        pack_type: params.packType,
        short_name: params.shortName,
        title: params.title,
        items_count: params.itemsCount,
        grid_cols: params.gridCols ?? 0,
        grid_rows: params.gridRows ?? 0,
        emoji_ids: params.emojiIds ?? [],
        needs_repainting: Boolean(params.needsRepainting),
        created_at: new Date().toISOString(),
      };
      packs.set(rec.id, rec);
      return rec;
    },
    getPack: (packId: number, userId?: number) => {
      const p = packs.get(packId) ?? null;
      if (!p) return null;
      if (userId !== undefined && p.user_id !== userId) return null;
      return p;
    },
    listPacks: (userId: number, opts: { packType?: PackType | null; limit?: number; offset?: number } = {}) =>
      Array.from(packs.values())
        .filter((p) => p.user_id === userId && (!opts.packType || p.pack_type === opts.packType))
        .sort((a, b) => b.id - a.id)
        .slice(opts.offset ?? 0, (opts.offset ?? 0) + (opts.limit ?? 50)),
    countPacks: (userId: number, packType?: PackType | null) =>
      Array.from(packs.values()).filter(
        (p) => p.user_id === userId && (!packType || p.pack_type === packType),
      ).length,
    updatePackItems: (packId: number, itemsCount: number, emojiIds?: string[]) => {
      const p = packs.get(packId);
      if (!p) return;
      p.items_count = itemsCount;
      if (emojiIds !== undefined) p.emoji_ids = emojiIds;
    },
    updatePackTitle: (packId: number, _uid: number, title: string) => {
      const p = packs.get(packId);
      if (p) p.title = title;
    },
    deletePackRecord: (packId: number) => packs.delete(packId),
    saveJob: (job: BuildJob) => jobs.set(job.id, { ...job }),
    getNextJob: () => {
      const all = Array.from(jobs.values()).sort((a, b) => a.createdAt - b.createdAt);
      return all.find((j) => j.kind !== "broadcast") ?? all[0] ?? null;
    },
    hasActiveJobForUser: (uid: number) =>
      Array.from(jobs.values()).some((j) => j.userId === uid && j.kind !== "broadcast"),
    getActiveBroadcastJob: () =>
      Array.from(jobs.values()).find((j) => j.kind === "broadcast") ?? null,
    cancelBroadcastJobs: () => {
      let n = 0;
      for (const [id, j] of jobs.entries()) {
        if (j.kind === "broadcast") {
          jobs.delete(id);
          n++;
        }
      }
      return n;
    },
    deleteJob: (jobId: string) => {
      jobs.delete(jobId);
      blobs.delete(jobId);
    },
    saveJobBlob: (jobId: string, bytes: Uint8Array) => blobs.set(jobId, bytes),
    getJobBlob: (jobId: string) => blobs.get(jobId) ?? null,
  };

  return storage;
}

test("Text Emoji Banners render crisp Cyrillic/Latin across all 6 styles & slice into 100x100 Lossless WebP", async () => {
  assert.deepEqual(recommendBannerGrid("ПРАЙС"), [3, 1]);
  assert.deepEqual(recommendBannerGrid("ПОДПИСАТЬСЯ"), [5, 1]);
  assert.deepEqual(recommendBannerGrid("VIP КАНАЛ\n@KAZUMAIQ"), [5, 2]);

  for (const style of BANNER_STYLE_ORDER) {
    const canvas = renderTextBannerCanvas("ПРАЙС\nVIP", 4, 2, { style, seamMode: "ios_fix" });
    assert.equal(canvas.width, 400);
    assert.equal(canvas.height, iosRowStepPx(4, 2) + CUSTOM_EMOJI_SIZE);
    let opaqueCount = 0;
    for (let i = 3; i < canvas.data.length; i += 4) {
      if (canvas.data[i] > 200) opaqueCount++;
    }
    assert.ok(opaqueCount > 1000, `Style ${style} should paint visible pixels`);
    if (style === "transparent") {
      // Corner pixels must stay transparent
      assert.equal(canvas.data[3], 0);
    }
  }

  const preview = await renderTextBannerPreview("ОТЗЫВЫ ★", 4, 1, { style: "gold_vip" });
  assert.ok(isPng(preview));
  const canvas = renderTextBannerCanvas("ОТЗЫВЫ", 4, 1, { style: "neon_purple" });
  const tile = await slicePuzzleTile(canvas, 4, 1, 0, "ios_fix");
  assert.equal(tile.width, CUSTOM_EMOJI_SIZE);
  assert.equal(tile.height, CUSTOM_EMOJI_SIZE);
  assert.equal(tile.mimeExt, "webp");

  // Keyboards render cleanly and strip extras without losing callback_data
  const kb = bannerStudioKb({ style: "neon_purple", cols: 4, rows: 2, seamMode: "ios_fix" });
  const stripped = stripKeyboardExtras(kb);
  assert.equal(stripped.inline_keyboard[0][0].callback_data, "bnr:build");
});

test("Inline Mode serves clean native pack cards (zero stripped <tg-emoji>) and real cached stickers", async () => {
  const storage = createInMemoryStorage();
  storage.ensureUser(100, "alice", "Alice");
  storage.createPackRecord({
    userId: 100,
    packType: "puzzle",
    shortName: "pzl_1_by_bot",
    title: "Баннер: ПРАЙС",
    itemsCount: 4,
    gridCols: 4,
    gridRows: 1,
    emojiIds: ["111", "222", "333", "444"],
  });
  storage.createPackRecord({
    userId: 100,
    packType: "emoji",
    shortName: "emj_1_by_bot",
    title: "Логотипы",
    itemsCount: 2,
    emojiIds: ["555", "666"],
  });
  const stickerPack = storage.createPackRecord({
    userId: 100,
    packType: "sticker",
    shortName: "stk_1_by_bot",
    title: "Коты 512",
    itemsCount: 2,
    // Intentionally empty to verify lazy getStickerSet hydration + caching!
    emojiIds: [],
  });

  let isSub = false;
  let getStickerSetCalls = 0;
  const inlineAnswers: Array<{
    inlineQueryId: string;
    results: InlineQueryResult[];
    button?: InlineQueryResultsButton;
  }> = [];

  const mockTg = {
    getChatMember: async () => ({ status: isSub ? "member" : "left" }),
    getStickerSet: async (name: string) => {
      getStickerSetCalls++;
      return {
        name,
        title: "Коты 512",
        stickers: [
          { file_id: "cat_fid_1", file_unique_id: "cu1", width: 512, height: 512 },
          { file_id: "cat_fid_2", file_unique_id: "cu2", width: 512, height: 512 },
        ],
      };
    },
    answerInlineQuery: async (params: {
      inlineQueryId: string;
      results: InlineQueryResult[];
      button?: InlineQueryResultsButton;
    }) => {
      inlineAnswers.push(params);
      return true;
    },
  } as unknown as TelegramClient;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    {} as BannerNav,
    "EmojiStudio",
    async () => {},
    new Set(),
  );

  // 1. Unsubscribed user -> empty results + subscribe deep-link button
  await engine.handleUpdate({
    update_id: 1,
    inline_query: { id: "iq1", from: { id: 100, first_name: "Alice" }, query: "", offset: "" },
  });
  assert.equal(inlineAnswers.length, 1);
  assert.equal(inlineAnswers[0].results.length, 0);
  assert.equal(inlineAnswers[0].button?.start_parameter, "inline_sub");

  // 2. Subscribed user with empty query -> clean native preview pack cards, ZERO <tg-emoji>, ZERO icon_custom_emoji_id!
  isSub = true;
  await engine.handleUpdate({
    update_id: 2,
    inline_query: { id: "iq2", from: { id: 100, first_name: "Alice" }, query: "", offset: "" },
  });
  assert.equal(inlineAnswers[1].results.length, 3);
  for (const res of inlineAnswers[1].results) {
    assert.equal(res.type, "article");
    const art = res as InlineQueryResultArticle;
    assert.ok(
      !art.input_message_content.message_text.includes("<tg-emoji"),
      "Inline message must never include <tg-emoji> (Telegram strips it to 🧩 on non-Fragment bots)",
    );
    assert.notEqual(
      art.input_message_content.link_preview_options?.is_disabled,
      true,
      "Native Telegram pack link preview must stay enabled",
    );
    const btn = art.reply_markup?.inline_keyboard[0]?.[0];
    assert.ok(btn?.url?.startsWith("https://t.me/add"));
    assert.equal(btn?.icon_custom_emoji_id, undefined);
  }
  const bannerRes = inlineAnswers[1].results.find((r) => r.id.startsWith("pzl_")) as InlineQueryResultArticle;
  assert.ok(bannerRes.input_message_content.message_text.includes("https://t.me/addemoji/pzl_1_by_bot"));

  // 3. Query filter matches only "прайс"
  await engine.handleUpdate({
    update_id: 3,
    inline_query: { id: "iq3", from: { id: 100, first_name: "Alice" }, query: "прайс", offset: "" },
  });
  assert.equal(inlineAnswers[2].results.length, 1);
  assert.equal(inlineAnswers[2].results[0].type, "article");
  assert.ok((inlineAnswers[2].results[0] as InlineQueryResultArticle).title.includes("ПРАЙС"));

  // 4. Sticker picker (`@bot стикеры`) hydrates file_ids lazily and returns pure InlineQueryResultCachedSticker[]
  await engine.handleUpdate({
    update_id: 4,
    inline_query: { id: "iq4", from: { id: 100, first_name: "Alice" }, query: "стикеры", offset: "" },
  });
  assert.equal(getStickerSetCalls, 1);
  assert.equal(inlineAnswers[3].results.length, 2);
  assert.equal(inlineAnswers[3].results[0].type, "sticker");
  assert.deepEqual(
    inlineAnswers[3].results.map((r) => (r.type === "sticker" ? r.sticker_file_id : "")),
    ["cat_fid_1", "cat_fid_2"],
  );

  // 5. Subsequent `@bot стикеры <packId>` uses cached file_ids without calling getStickerSet again!
  await engine.handleUpdate({
    update_id: 5,
    inline_query: {
      id: "iq5",
      from: { id: 100, first_name: "Alice" },
      query: `стикеры ${stickerPack.id}`,
      offset: "",
    },
  });
  assert.equal(getStickerSetCalls, 1, "Cached sticker file_ids should avoid repeat getStickerSet calls");
  assert.equal(inlineAnswers[4].results.length, 2);
});

test("Clean Album Receiver debounces media_group_id in Emoji Studio, Quick Upload, and Puzzle mode", async () => {
  const storage = createInMemoryStorage();
  storage.ensureUser(55, "bob", "Bob");
  const alarmDelays: number[] = [];
  const editedCaptions: Array<{ messageId: number; caption: string }> = [];
  const sentMessages: Array<{ text: string; markup?: InlineKeyboardMarkup }> = [];

  const mockTg = {
    getChatMember: async () => ({ status: "member" }),
    editMessageCaption: async (p: { messageId: number; caption: string }) => {
      editedCaptions.push({ messageId: p.messageId, caption: p.caption });
      return true;
    },
    sendMessage: async (p: { text: string; replyMarkup?: InlineKeyboardMarkup }) => {
      sentMessages.push({ text: p.text, markup: p.replyMarkup });
      return { message_id: 200 + sentMessages.length, chat: { id: 55, type: "private" }, date: 1 };
    },
    answerCallbackQuery: async () => true,
  } as unknown as TelegramClient;

  const mockNav = {
    sendScreen: async () => ({ message_id: 77, chat: { id: 55, type: "private" }, date: 1 }),
    editOrSendScreen: async () => ({ message_id: 77, chat: { id: 55, type: "private" }, date: 1 }),
  } as unknown as BannerNav;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    mockNav,
    "EmojiStudio",
    async (delayMs = 25) => {
      alarmDelays.push(delayMs);
    },
    new Set(),
    [],
  );

  // 1. User drops a 3-photo album while in emoji:collecting -> 0 immediate panel edits!
  storage.setFsmState(55, "emoji:collecting", {
    target_pack_id: null,
    panel_message_id: 77,
    fit_mode: "fit",
    sharpen: true,
    needs_repainting: false,
    fallback_emoji: "✨",
  });
  for (let i = 1; i <= 3; i++) {
    await engine.handleUpdate({
      update_id: 10 + i,
      message: {
        message_id: 10 + i,
        from: { id: 55, first_name: "Bob" },
        chat: { id: 55, type: "private" },
        date: 10,
        media_group_id: "alb_emj",
        photo: [{ file_id: `f_emj_${i}`, file_unique_id: `u_${i}`, width: 300, height: 300 }],
      },
    });
  }
  assert.equal(storage.countQueue("emj", 55), 3);
  assert.equal(editedCaptions.length, 0, "Should not spam editMessageCaption per photo");
  assert.ok(alarmDelays.every((d) => d >= 800));

  // Alarm flushes album -> panel edits ONCE with count 3!
  await engine.flushDueAlbums(Date.now() + 2000);
  assert.equal(editedCaptions.length, 1);
  assert.ok(editedCaptions[0].caption.includes("<b>3</b> шт."));

  // 2. User drops a 3-photo album from idle -> 0 immediate messages, then ONE quickAlbumKb(3)!
  storage.clearFsm(55);
  for (let i = 1; i <= 3; i++) {
    await engine.handleUpdate({
      update_id: 20 + i,
      message: {
        message_id: 20 + i,
        from: { id: 55, first_name: "Bob" },
        chat: { id: 55, type: "private" },
        date: 20,
        media_group_id: "alb_quick",
        photo: [{ file_id: `f_q_${i}`, file_unique_id: `uq_${i}`, width: 400, height: 400 }],
      },
    });
  }
  assert.equal(sentMessages.length, 0);
  await engine.flushDueAlbums(Date.now() + 2000);
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes("из 3 картинок"));
  assert.equal(sentMessages[0].markup?.inline_keyboard[0][0].callback_data, "quick:album_emoji");

  // Clicking "Эмодзи-пак (3)" loads all 3 photos straight into Emoji Studio queue
  await engine.handleUpdate({
    update_id: 29,
    callback_query: {
      id: "cb_alb",
      from: { id: 55, first_name: "Bob" },
      data: "quick:album_emoji",
      message: { message_id: 201, chat: { id: 55, type: "private" }, date: 21 },
    },
  });
  assert.equal(storage.countQueue("emj", 55), 3);
  assert.deepEqual(storage.readQueue("emj", 55), ["f_q_1", "f_q_2", "f_q_3"]);
  assert.equal(quickAlbumKb(3).inline_keyboard[0][1].callback_data, "quick:album_sticker");
});

test("Pack Editor supports reorder, delete item, change tag, and custom 100x100 cover thumbnail", async () => {
  const storage = createInMemoryStorage();
  storage.ensureUser(77, "carol", "Carol");
  const pack = storage.createPackRecord({
    userId: 77,
    packType: "emoji",
    shortName: "emj_carol_by_bot",
    title: "Мои иконки",
    itemsCount: 2,
    emojiIds: ["e1", "e2"],
  });

  const liveStickers: TgSticker[] = [
    { file_id: "sf_1", file_unique_id: "su_1", width: 100, height: 100, emoji: "⭐", custom_emoji_id: "e1" },
    { file_id: "sf_2", file_unique_id: "su_2", width: 100, height: 100, emoji: "🔥", custom_emoji_id: "e2" },
  ];
  const apiCalls: string[] = [];
  let uploadedThumbBytes: Uint8Array | null = null;

  // Create tiny 32x32 PNG for cover thumbnail test
  const rgba = new Uint8ClampedArray(32 * 32 * 4).fill(200);
  const samplePng = encodePng({ width: 32, height: 32, data: rgba });

  const mockTg = {
    getStickerSet: async () => ({ name: pack.short_name, title: pack.title, stickers: [...liveStickers] }),
    setStickerPositionInSet: async (fileId: string, pos: number) => {
      apiCalls.push(`move:${fileId}:${pos}`);
      const idx = liveStickers.findIndex((s) => s.file_id === fileId);
      const [moved] = liveStickers.splice(idx, 1);
      liveStickers.splice(pos, 0, moved);
      return true;
    },
    deleteStickerFromSet: async (fileId: string) => {
      apiCalls.push(`del:${fileId}`);
      const idx = liveStickers.findIndex((s) => s.file_id === fileId);
      if (idx >= 0) liveStickers.splice(idx, 1);
      return true;
    },
    setStickerEmojiList: async (fileId: string, emojis: string[]) => {
      apiCalls.push(`tag:${fileId}:${emojis.join(",")}`);
      const item = liveStickers.find((s) => s.file_id === fileId);
      if (item) item.emoji = emojis[0];
      return true;
    },
    setStickerSetThumbnail: async (p: { thumbnail?: { bytes: Uint8Array } }) => {
      apiCalls.push("thumb_regular");
      uploadedThumbBytes = p.thumbnail?.bytes ?? null;
      return true;
    },
    uploadStickerFile: async (_uid: number, asset: { bytes: Uint8Array }) => {
      uploadedThumbBytes = asset.bytes;
      return { file_id: "thumb_uploaded_fid" };
    },
    addStickerToSet: async () => {
      liveStickers.push({
        file_id: "sf_thumb",
        file_unique_id: "su_thumb",
        width: 100,
        height: 100,
        emoji: "⭐",
        custom_emoji_id: "e_thumb",
      });
      return true;
    },
    setCustomEmojiStickerSetThumbnail: async (_name: string, emojiId = "") => {
      apiCalls.push(`custom_thumb:${emojiId}`);
      return true;
    },
    downloadFile: async () => samplePng,
    sendMessage: async () => ({ message_id: 300, chat: { id: 77, type: "private" }, date: 1 }),
    deleteMessage: async () => {},
    answerCallbackQuery: async () => true,
  } as unknown as TelegramClient;

  const edited: Array<{ caption: string; markup: InlineKeyboardMarkup }> = [];
  const mockNav = {
    editOrSendScreen: async (
      _m: unknown,
      _b: string,
      caption: string,
      markup: InlineKeyboardMarkup,
    ) => {
      edited.push({ caption, markup });
      return { message_id: 50, chat: { id: 77, type: "private" }, date: 1 };
    },
  } as unknown as BannerNav;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    mockNav,
    "EmojiStudio",
    async () => {},
    new Set(),
    [],
  );

  // 1. Open Pack Editor
  await engine.handleUpdate({
    update_id: 1,
    callback_query: {
      id: "c1",
      from: { id: 77, first_name: "Carol" },
      data: `pack:edit:${pack.id}:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 1 },
    },
  });
  assert.ok(edited[0].caption.includes("Редактор пака"));
  assert.equal(edited[0].markup.inline_keyboard[0][0].callback_data, `pack:item:${pack.id}:0:0`);

  // 2. Move item #2 (index 1) to #1 (index 0)
  await engine.handleUpdate({
    update_id: 2,
    callback_query: {
      id: "c2",
      from: { id: 77, first_name: "Carol" },
      data: `pack:itemmove:${pack.id}:1:0:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 2 },
    },
  });
  assert.ok(apiCalls.includes("move:sf_2:0"));
  assert.deepEqual(storage.getPack(pack.id)?.emoji_ids, ["e2", "e1"]);

  // 3. Change tag on item #1
  await engine.handleUpdate({
    update_id: 3,
    callback_query: {
      id: "c3",
      from: { id: 77, first_name: "Carol" },
      data: `pack:itemtag:${pack.id}:0:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 3 },
    },
  });
  await engine.handleUpdate({
    update_id: 4,
    message: {
      message_id: 51,
      from: { id: 77, first_name: "Carol" },
      chat: { id: 77, type: "private" },
      date: 4,
      text: "💎",
    },
  });
  assert.ok(apiCalls.includes("tag:sf_2:💎"));

  // 4. Delete item #2 -> succeeds, DB updated to 1 item
  await engine.handleUpdate({
    update_id: 5,
    callback_query: {
      id: "c4",
      from: { id: 77, first_name: "Carol" },
      data: `pack:itemdel:${pack.id}:1:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 5 },
    },
  });
  assert.ok(apiCalls.includes("del:sf_1"));
  assert.equal(storage.getPack(pack.id)?.items_count, 1);

  // 5. Try deleting the LAST remaining item -> blocked safely!
  await engine.handleUpdate({
    update_id: 6,
    callback_query: {
      id: "c5",
      from: { id: 77, first_name: "Carol" },
      data: `pack:itemdel:${pack.id}:0:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 6 },
    },
  });
  assert.equal(liveStickers.length, 1);

  // 6. Set existing item #1 as cover via pack:itemthumb
  await engine.handleUpdate({
    update_id: 7,
    callback_query: {
      id: "c6a",
      from: { id: 77, first_name: "Carol" },
      data: `pack:itemthumb:${pack.id}:0:0`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 7 },
    },
  });
  assert.ok(apiCalls.includes("custom_thumb:e2"));

  // 7. Upload new image as custom emoji pack cover -> calls setCustomEmojiStickerSetThumbnail
  await engine.handleUpdate({
    update_id: 8,
    callback_query: {
      id: "c6",
      from: { id: 77, first_name: "Carol" },
      data: `pack:thumb:${pack.id}`,
      message: { message_id: 50, chat: { id: 77, type: "private" }, date: 8 },
    },
  });
  await engine.handleUpdate({
    update_id: 9,
    message: {
      message_id: 52,
      from: { id: 77, first_name: "Carol" },
      chat: { id: 77, type: "private" },
      date: 9,
      photo: [{ file_id: "thumb_src", file_unique_id: "tu1", width: 32, height: 32 }],
    },
  });
  assert.ok(apiCalls.includes("custom_thumb:e_thumb"));
  assert.ok(uploadedThumbBytes && uploadedThumbBytes.length > 0);
  assert.ok(packDetailKb(pack).inline_keyboard.flat().some((b) => b.callback_data?.startsWith("pack:edit:")));
  assert.ok(packEditorKb({ pack, items: [{ index: 0, emoji: "💎" }], page: 0, totalPages: 1 }));
});

test("Admin Tools manage dynamic sponsors (ОП) and execute batched alarm broadcasts", async () => {
  const storage = createInMemoryStorage();
  const ADMIN_ID = 881379104;
  // Seed 20 users (IDs 1..20)
  for (let i = 1; i <= 20; i++) {
    storage.ensureUser(i, `user${i}`, `User ${i}`);
  }

  const copiedTo: Array<{ chatId: number; url?: string }> = [];
  const editedTexts: string[] = [];
  const cbAlerts: string[] = [];

  const mockTg = {
    getMe: async () => ({ id: 999, is_bot: true, first_name: "Bot", username: "test_emoji_bot" }),
    getChat: async (chatId: string) => ({ id: -100123, title: `Title ${chatId}`, type: "channel" }),
    getChatMember: async (chatId: string, userId: number) => {
      if (userId === 999) return { status: "administrator" };
      if (chatId === "@kazumaiqq" || chatId === "@cxrnermusic") return { status: "member" };
      return { status: "left" };
    },
    copyMessage: async (p: { chatId: number; replyMarkup?: InlineKeyboardMarkup }) => {
      // Simulate 3 blocked users (5, 10, 15)
      if (p.chatId % 5 === 0) {
        throw new TelegramApiError("copyMessage", 403, "Forbidden: bot was blocked by the user");
      }
      const btnUrl = p.replyMarkup?.inline_keyboard[0]?.[0]?.url;
      copiedTo.push({ chatId: p.chatId, url: btnUrl });
      return { message_id: 900 + p.chatId };
    },
    sendMessage: async (p: { chatId: number; text: string }) => {
      editedTexts.push(p.text);
      return { message_id: 400, chat: { id: p.chatId, type: "private" }, date: 1 };
    },
    editMessageText: async (p: { text: string }) => {
      editedTexts.push(p.text);
      return true;
    },
    answerCallbackQuery: async (_id: string, text?: string) => {
      if (text) cbAlerts.push(text);
      return true;
    },
  } as unknown as TelegramClient;

  const sentScreens: string[] = [];
  const mockNav = {
    sendScreen: async (_c: number, _b: string, caption: string) => {
      sentScreens.push(caption);
      return { message_id: 1, chat: { id: 1, type: "private" }, date: 1 };
    },
    editOrSendScreen: async (_m: unknown, _b: string, caption: string) => {
      sentScreens.push(caption);
      return { message_id: 1, chat: { id: 1, type: "private" }, date: 1 };
    },
  } as unknown as BannerNav;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    mockNav,
    "EmojiStudio",
    async () => {},
    new Set([ADMIN_ID]),
  );

  // 1. Non-admin is rejected from adm:home
  await engine.handleUpdate({
    update_id: 1,
    callback_query: {
      id: "na1",
      from: { id: 1, first_name: "User 1" },
      data: "adm:home",
      message: { message_id: 1, chat: { id: 1, type: "private" }, date: 1 },
    },
  });
  assert.ok(cbAlerts.some((t) => t.includes("администратора")));

  // 2. Admin adds a new sponsor channel @vip_sponsor -> immediately gates user #1!
  await engine.handleUpdate({
    update_id: 2,
    callback_query: {
      id: "a1",
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      data: "adm:sp:add",
      message: { message_id: 400, chat: { id: ADMIN_ID, type: "private" }, date: 2 },
    },
  });
  await engine.handleUpdate({
    update_id: 3,
    message: {
      message_id: 401,
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      chat: { id: ADMIN_ID, type: "private" },
      date: 3,
      text: "@vip_sponsor | VIP Спонсор",
    },
  });
  const dyn = storage.getDynamicRequiredChannels(DEFAULT_REQUIRED_CHANNELS);
  assert.equal(dyn.channels.length, 3);
  assert.equal(dyn.channels[2].chatId, "@vip_sponsor");

  // User #1 tries /start -> blocked by the new dynamic sponsor channel!
  await engine.handleUpdate({
    update_id: 4,
    message: {
      message_id: 10,
      from: { id: 1, first_name: "User 1" },
      chat: { id: 1, type: "private" },
      date: 4,
      text: "/start",
    },
  });
  assert.ok(sentScreens[0].includes("VIP Спонсор"));

  // 3. Admin toggles ОП off -> User #1 passes immediately!
  await engine.handleUpdate({
    update_id: 5,
    callback_query: {
      id: "a2",
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      data: "adm:sp:toggle",
      message: { message_id: 400, chat: { id: ADMIN_ID, type: "private" }, date: 5 },
    },
  });
  await engine.handleUpdate({
    update_id: 6,
    message: {
      message_id: 11,
      from: { id: 1, first_name: "User 1" },
      chat: { id: 1, type: "private" },
      date: 6,
      text: "/start",
    },
  });
  assert.ok(sentScreens[1].includes("студия премиум-эмодзи"));

  // 4. Broadcast wizard: start -> send promo -> add URL button -> confirm & launch -> run 2 alarm batches
  await engine.handleUpdate({
    update_id: 7,
    callback_query: {
      id: "a3",
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      data: "adm:bcast:start",
      message: { message_id: 400, chat: { id: ADMIN_ID, type: "private" }, date: 7 },
    },
  });
  await engine.handleUpdate({
    update_id: 8,
    message: {
      message_id: 777,
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      chat: { id: ADMIN_ID, type: "private" },
      date: 8,
      text: "Привет! Вышло крупное обновление бота 🔥",
    },
  });
  await engine.handleUpdate({
    update_id: 9,
    callback_query: {
      id: "a4",
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      data: "adm:bcast:btn",
      message: { message_id: 400, chat: { id: ADMIN_ID, type: "private" }, date: 9 },
    },
  });
  await engine.handleUpdate({
    update_id: 10,
    message: {
      message_id: 778,
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      chat: { id: ADMIN_ID, type: "private" },
      date: 10,
      text: "Открыть канал | https://t.me/kazumaiqq",
    },
  });
  await engine.handleUpdate({
    update_id: 11,
    callback_query: {
      id: "a5",
      from: { id: ADMIN_ID, first_name: "kazumaiq" },
      data: "adm:bcast:go",
      message: { message_id: 400, chat: { id: ADMIN_ID, type: "private" }, date: 11 },
    },
  });

  // Slice 1: delivers first 15 users (3 blocked -> 12 delivered), returns broadcast delay (850 ms)
  const delay1 = await processNextJobStep(mockTg, storage as unknown as BotStorage);
  assert.equal(delay1, 850);
  assert.equal(copiedTo.length, 12);

  // Slice 2: delivers remaining 5 users (1 blocked: id=20 -> 4 delivered), finishes & returns null!
  const delay2 = await processNextJobStep(mockTg, storage as unknown as BotStorage);
  assert.equal(delay2, null);
  assert.equal(copiedTo.length, 16);
  assert.ok(copiedTo.every((c) => c.url === "https://t.me/kazumaiqq"));
  assert.ok(editedTexts.at(-1)?.includes("Рассылка завершена!"));
  assert.ok(editedTexts.at(-1)?.includes("Доставлено: <b>16</b>"));
  assert.ok(editedTexts.at(-1)?.includes("Заблокировали / удалены: <b>4</b>"));
  assert.ok(adminHomeKb({ opEnabled: false, channelsCount: 3, hasActiveBroadcast: false }));
});

test("End-to-end Text Banner Studio builds custom emoji pack via alarm job and surfaces in Inline Mode", async () => {
  const storage = createInMemoryStorage();
  storage.ensureUser(303, "designer", "Designer");

  const sentPhotos: Array<{ caption: string }> = [];
  const editedPreviews: Array<{ caption: string }> = [];
  const uploadedTiles: number[] = [];
  let createdShortName = "";
  const sentMessages: Array<{ text: string }> = [];
  const inlineResults: InlineQueryResult[][] = [];

  const mockTg = {
    getMe: async () => ({ id: 999, is_bot: true, first_name: "Bot", username: "studio_test_bot" }),
    sendPhoto: async (p: { caption: string }) => {
      sentPhotos.push({ caption: p.caption });
      return { message_id: 500, chat: { id: 303, type: "private" }, date: 1 };
    },
    sendMessage: async (p: { chatId: number; text: string }) => {
      sentMessages.push({ text: p.text });
      return { message_id: 510 + sentMessages.length, chat: { id: p.chatId, type: "private" }, date: 1 };
    },
    editMessageText: async () => true,
    deleteMessage: async () => {},
    answerCallbackQuery: async () => true,
    uploadStickerFile: async () => {
      const idx = uploadedTiles.length + 1;
      uploadedTiles.push(idx);
      return { file_id: `tile_fid_${idx}` };
    },
    createNewStickerSet: async (p: { name: string }) => {
      createdShortName = p.name;
      return true;
    },
    getStickerSet: async (name: string) => ({
      name,
      title: "Баннер: ПРАЙС",
      stickers: uploadedTiles.map((idx) => ({
        file_id: `sf_${idx}`,
        file_unique_id: `su_${idx}`,
        width: 100,
        height: 100,
        emoji: "🔤",
        custom_emoji_id: `bnr_eid_${idx}`,
      })),
    }),
    answerInlineQuery: async (p: { results: InlineQueryResult[] }) => {
      inlineResults.push(p.results);
      return true;
    },
  } as unknown as TelegramClient;

  const mockNav = {
    sendScreen: async () => ({ message_id: 499, chat: { id: 303, type: "private" }, date: 1 }),
    editOrSendPhotoPreview: async (_m: unknown, _b: Uint8Array, caption: string) => {
      editedPreviews.push({ caption });
      return { message_id: 500, chat: { id: 303, type: "private" }, date: 1 };
    },
  } as unknown as BannerNav;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    mockNav,
    "EmojiStudio",
    async () => {},
    new Set(),
    [],
  );

  // 1. User starts /banner and types "ПРАЙС"
  await engine.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: 303, first_name: "Designer" },
      chat: { id: 303, type: "private" },
      date: 1,
      text: "/banner",
    },
  });
  await engine.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: 303, first_name: "Designer" },
      chat: { id: 303, type: "private" },
      date: 2,
      text: "ПРАЙС",
    },
  });
  assert.equal(sentPhotos.length, 1);
  assert.ok(sentPhotos[0].caption.includes("ПРАЙС"));
  assert.ok(sentPhotos[0].caption.includes("3×1"));

  // 2. Switch style to Gold VIP
  await engine.handleUpdate({
    update_id: 3,
    callback_query: {
      id: "cb_gold",
      from: { id: 303, first_name: "Designer" },
      data: "bnr:style:gold_vip",
      message: { message_id: 500, chat: { id: 303, type: "private" }, date: 3 },
    },
  });
  assert.equal(editedPreviews.length, 1);
  assert.ok(editedPreviews[0].caption.includes("Золотой VIP"));

  // 3. Build banner -> alarm job uploads 3 tiles, publishes pack, sends mosaic, saves to DB
  await engine.handleUpdate({
    update_id: 4,
    callback_query: {
      id: "cb_build",
      from: { id: 303, first_name: "Designer" },
      data: "bnr:build",
      message: { message_id: 500, chat: { id: 303, type: "private" }, date: 4 },
    },
  });
  for (let step = 0; step < 6; step++) {
    const delay = await processNextJobStep(mockTg, storage as unknown as BotStorage);
    if (delay === null) break;
  }
  assert.equal(uploadedTiles.length, 3);
  assert.ok(createdShortName.endsWith("_by_studio_test_bot"));
  assert.ok(sentMessages.some((m) => m.text.includes('<tg-emoji emoji-id="bnr_eid_1">')));

  // 4. Immediately searchable via Inline Mode as a clean pack share card (zero stripped <tg-emoji>)!
  await engine.handleUpdate({
    update_id: 5,
    inline_query: { id: "iq_bnr", from: { id: 303, first_name: "Designer" }, query: "прайс", offset: "" },
  });
  assert.equal(inlineResults.length, 1);
  assert.equal(inlineResults[0].length, 1);
  assert.equal(inlineResults[0][0].type, "article");
  const bnrArticle = inlineResults[0][0] as InlineQueryResultArticle;
  assert.ok(bnrArticle.title.includes("Баннер: ПРАЙС"));
  assert.ok(!bnrArticle.input_message_content.message_text.includes("<tg-emoji"));
  assert.ok(bnrArticle.input_message_content.message_text.includes("https://t.me/addemoji/"));
});

test("Group chats ignore photos/text and redirect explicit /cmd@bot calls to DM + inline picker", async () => {
  const storage = createInMemoryStorage();
  const sentMessages: Array<{ chatId: number; text: string; markup?: InlineKeyboardMarkup }> = [];
  const cbAlerts: Array<{ text?: string; alert: boolean }> = [];

  const mockTg = {
    getMe: async () => ({ id: 999, is_bot: true, first_name: "Emoji Build", username: "CXRNERBOT" }),
    sendMessage: async (p: { chatId: number; text: string; replyMarkup?: InlineKeyboardMarkup }) => {
      sentMessages.push({ chatId: p.chatId, text: p.text, markup: p.replyMarkup });
      return { message_id: 700, chat: { id: p.chatId, type: "supergroup" }, date: 1 };
    },
    answerCallbackQuery: async (_id: string, text?: string, alert = false) => {
      cbAlerts.push({ text, alert });
      return true;
    },
  } as unknown as TelegramClient;

  const engine = new BotEngine(
    mockTg,
    storage as unknown as BotStorage,
    {} as BannerNav,
    "EmojiStudio",
    async () => {},
    new Set(),
    [],
  );

  // 1. Random photo posted in a public group chat -> completely ignored (0 replies!)
  await engine.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: 500, first_name: "Member" },
      chat: { id: -100999, type: "supergroup" },
      date: 1,
      photo: [{ file_id: "grp_photo", file_unique_id: "gu1", width: 800, height: 600 }],
    },
  });
  assert.equal(sentMessages.length, 0);

  // 2. Explicit /packs@CXRNERBOT in group -> tidy redirect card with inline buttons, NOT full studio menu
  await engine.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: 500, first_name: "Member" },
      chat: { id: -100999, type: "supergroup" },
      date: 2,
      text: "/packs@CXRNERBOT",
    },
  });
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes("@CXRNERBOT"));
  assert.equal(sentMessages[0].markup?.inline_keyboard[0][0].switch_inline_query_current_chat, "");
  assert.equal(sentMessages[0].markup?.inline_keyboard[0][1].switch_inline_query_current_chat, "стикеры");
  assert.equal(sentMessages[0].markup?.inline_keyboard[1][0].url, "https://t.me/CXRNERBOT");

  // 3. Stale button press inside group -> alert directing user to private DM
  await engine.handleUpdate({
    update_id: 3,
    callback_query: {
      id: "cb_grp",
      from: { id: 500, first_name: "Member" },
      data: "nav:home",
      message: { message_id: 700, chat: { id: -100999, type: "supergroup" }, date: 3 },
    },
  });
  assert.equal(cbAlerts.length, 1);
  assert.equal(cbAlerts[0].alert, true);
  assert.ok(cbAlerts[0].text?.includes("личных сообщениях"));

  // 4. Main menu Row 2 button is compact so it never truncates on iPhone
  const menu = mainMenuKb();
  assert.equal(menu.inline_keyboard[1][0].text, "Эмодзи-пак");
});

