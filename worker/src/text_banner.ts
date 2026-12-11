/** Pure-TypeScript SDF vector typography & studio text-banner renderer for Telegram Emoji Banners.
 *
 * Renders razor-sharp Cyrillic + Latin + numeric + symbol display text directly into RGBA canvases
 * with analytical SDF anti-aliasing, metallic/neon gradients, outlines, shadows, and glass pills —
 * zero external fonts, zero native dependencies, < 10 ms on Cloudflare Workers Free.
 */

import {
  CUSTOM_EMOJI_SIZE,
  applyCrispSharpen,
  iosRowStepPx,
  renderPuzzlePreviewFromRgba,
} from "./image_engine.ts";
import type { RgbaImage, SeamMode } from "./types.ts";

export type BannerStyleKey =
  | "neon_purple"
  | "tg_blue"
  | "gold_vip"
  | "fire_red"
  | "clean_white"
  | "transparent";

export interface BannerStylePreset {
  key: BannerStyleKey;
  title: string;
  shortLabel: string;
  pillBgTop: [number, number, number, number] | null;
  pillBgBot: [number, number, number, number] | null;
  pillBorderTop: [number, number, number, number] | null;
  pillBorderBot: [number, number, number, number] | null;
  pillGlow: [number, number, number, number] | null;
  textTop: [number, number, number];
  textBot: [number, number, number];
  outlineColor: [number, number, number, number];
  outlineRatio: number; // relative to strokeRadius
  shadowColor: [number, number, number, number];
  glossAlpha: number;
}

export const BANNER_STYLE_ORDER: readonly BannerStyleKey[] = [
  "neon_purple",
  "tg_blue",
  "gold_vip",
  "fire_red",
  "clean_white",
  "transparent",
];

export const BANNER_STYLES: Record<BannerStyleKey, BannerStylePreset> = {
  neon_purple: {
    key: "neon_purple",
    title: "Неон Фиолет",
    shortLabel: "Неон Фиолет",
    pillBgTop: [34, 18, 58, 255],
    pillBgBot: [14, 10, 28, 255],
    pillBorderTop: [215, 118, 255, 255],
    pillBorderBot: [120, 62, 255, 255],
    pillGlow: [175, 70, 255, 140],
    textTop: [255, 255, 255],
    textBot: [218, 178, 255],
    outlineColor: [24, 10, 44, 245],
    outlineRatio: 0.55,
    shadowColor: [130, 40, 255, 165],
    glossAlpha: 0.16,
  },
  tg_blue: {
    key: "tg_blue",
    title: "Telegram Синий",
    shortLabel: "Синий TG",
    pillBgTop: [46, 166, 255, 255],
    pillBgBot: [22, 110, 224, 255],
    pillBorderTop: [150, 224, 255, 255],
    pillBorderBot: [56, 152, 255, 255],
    pillGlow: [40, 150, 255, 110],
    textTop: [255, 255, 255],
    textBot: [232, 246, 255],
    outlineColor: [12, 58, 132, 185],
    outlineRatio: 0.4,
    shadowColor: [8, 42, 102, 150],
    glossAlpha: 0.2,
  },
  gold_vip: {
    key: "gold_vip",
    title: "Золотой VIP",
    shortLabel: "Золотой VIP",
    pillBgTop: [34, 29, 22, 255],
    pillBgBot: [14, 12, 10, 255],
    pillBorderTop: [255, 226, 130, 255],
    pillBorderBot: [192, 132, 34, 255],
    pillGlow: [245, 182, 58, 120],
    textTop: [255, 244, 196],
    textBot: [238, 172, 52],
    outlineColor: [30, 20, 6, 240],
    outlineRatio: 0.5,
    shadowColor: [185, 120, 15, 145],
    glossAlpha: 0.14,
  },
  fire_red: {
    key: "fire_red",
    title: "Огонь / Красный",
    shortLabel: "Огонь",
    pillBgTop: [236, 56, 56, 255],
    pillBgBot: [152, 20, 44, 255],
    pillBorderTop: [255, 198, 92, 255],
    pillBorderBot: [255, 76, 62, 255],
    pillGlow: [255, 78, 42, 130],
    textTop: [255, 255, 255],
    textBot: [255, 224, 194],
    outlineColor: [68, 8, 18, 225],
    outlineRatio: 0.48,
    shadowColor: [80, 10, 16, 160],
    glossAlpha: 0.18,
  },
  clean_white: {
    key: "clean_white",
    title: "Белый Минимал",
    shortLabel: "Белый",
    pillBgTop: [255, 255, 255, 255],
    pillBgBot: [234, 238, 246, 255],
    pillBorderTop: [255, 255, 255, 255],
    pillBorderBot: [195, 205, 222, 255],
    pillGlow: [180, 196, 225, 80],
    textTop: [26, 30, 44],
    textBot: [48, 54, 78],
    outlineColor: [255, 255, 255, 0],
    outlineRatio: 0,
    shadowColor: [18, 24, 42, 48],
    glossAlpha: 0.12,
  },
  transparent: {
    key: "transparent",
    title: "Без фона (текст)",
    shortLabel: "Без фона",
    pillBgTop: null,
    pillBgBot: null,
    pillBorderTop: null,
    pillBorderBot: null,
    pillGlow: null,
    textTop: [255, 255, 255],
    textBot: [224, 198, 255],
    outlineColor: [16, 10, 30, 255],
    outlineRatio: 0.92,
    shadowColor: [110, 40, 215, 190],
    glossAlpha: 0,
  },
};

export function normalizeBannerStyle(value: unknown): BannerStyleKey {
  if (typeof value === "string" && value in BANNER_STYLES) {
    return value as BannerStyleKey;
  }
  return "neon_purple";
}

export function nextBannerStyle(current: BannerStyleKey): BannerStyleKey {
  const idx = BANNER_STYLE_ORDER.indexOf(current);
  return BANNER_STYLE_ORDER[(idx + 1) % BANNER_STYLE_ORDER.length];
}

// --- Geometric Vector Stroke Font (Cyrillic + Latin + Digits + Punctuation) ---

type Seg = [number, number, number, number];

interface GlyphDef {
  w: number;
  segs: Seg[];
}

function arcSegs(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  steps = 10,
): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i < steps; i++) {
    const a0 = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    const a1 = ((startDeg + ((endDeg - startDeg) * (i + 1)) / steps) * Math.PI) / 180;
    out.push([
      cx + Math.cos(a0) * rx,
      cy + Math.sin(a0) * ry,
      cx + Math.cos(a1) * rx,
      cy + Math.sin(a1) * ry,
    ]);
  }
  return out;
}

function polySegs(pts: Array<[number, number]>): Seg[] {
  const out: Seg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    out.push([pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]]);
  }
  return out;
}

// Standard cap-height: y = 0..14, default width = 10 (center x = 5, mid y = 7).
// All coordinates are clean geometric shapes evaluated analytically via SDF.
const GLYPHS: Record<string, GlyphDef> = {
  " ": { w: 5.2, segs: [] },

  // --- Latin A-Z ---
  A: { w: 10, segs: [[0.6, 14, 5, 0], [5, 0, 9.4, 14], [2.1, 9.5, 7.9, 9.5]] },
  B: {
    w: 10,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 5.6, 0],
      ...arcSegs(5.6, 3.3, 3.2, 3.3, -90, 90, 8),
      [5.6, 6.6, 1.2, 6.6],
      [1.2, 6.6, 6.0, 6.6],
      ...arcSegs(6.0, 10.3, 3.4, 3.7, -90, 90, 8),
      [6.0, 14, 1.2, 14],
    ],
  },
  C: { w: 9.6, segs: [...arcSegs(5.4, 7, 4.4, 7, 42, 318, 16)] },
  D: {
    w: 10,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 4.4, 0],
      ...arcSegs(4.4, 7, 4.8, 7, -90, 90, 12),
      [4.4, 14, 1.2, 14],
    ],
  },
  E: { w: 9, segs: [[1.2, 0, 1.2, 14], [1.2, 0, 8.4, 0], [1.2, 6.8, 7.2, 6.8], [1.2, 14, 8.4, 14]] },
  F: { w: 8.6, segs: [[1.2, 0, 1.2, 14], [1.2, 0, 8.2, 0], [1.2, 6.8, 7.0, 6.8]] },
  G: {
    w: 10.2,
    segs: [
      ...arcSegs(5.4, 7, 4.5, 7, 25, 325, 16),
      [9.4, 10, 9.4, 7.4],
      [9.4, 7.4, 5.6, 7.4],
    ],
  },
  H: { w: 10, segs: [[1.2, 0, 1.2, 14], [8.8, 0, 8.8, 14], [1.2, 6.8, 8.8, 6.8]] },
  I: { w: 4.4, segs: [[2.2, 0, 2.2, 14]] },
  J: {
    w: 8.6,
    segs: [
      [6.8, 0, 6.8, 10.2],
      ...arcSegs(3.8, 10.2, 3.0, 3.8, 0, 165, 10),
    ],
  },
  K: { w: 9.8, segs: [[1.2, 0, 1.2, 14], [8.8, 0, 1.5, 7.5], [3.6, 5.5, 9.0, 14]] },
  L: { w: 8.6, segs: [[1.4, 0, 1.4, 14], [1.4, 14, 8.2, 14]] },
  M: { w: 11.6, segs: [[1.2, 14, 1.2, 0], [1.2, 0, 5.8, 9.2], [5.8, 9.2, 10.4, 0], [10.4, 0, 10.4, 14]] },
  N: { w: 10, segs: [[1.2, 14, 1.2, 0], [1.2, 0, 8.8, 14], [8.8, 14, 8.8, 0]] },
  O: { w: 10.4, segs: [...arcSegs(5.2, 7, 4.4, 7, 0, 360, 18)] },
  P: {
    w: 9.6,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 5.4, 0],
      ...arcSegs(5.4, 3.8, 3.5, 3.8, -90, 90, 10),
      [5.4, 7.6, 1.2, 7.6],
    ],
  },
  Q: {
    w: 10.6,
    segs: [...arcSegs(5.2, 7, 4.4, 7, 0, 360, 18), [6.2, 10.6, 9.8, 14.8]],
  },
  R: {
    w: 9.8,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 5.4, 0],
      ...arcSegs(5.4, 3.7, 3.4, 3.7, -90, 90, 10),
      [5.4, 7.4, 1.2, 7.4],
      [5.2, 7.4, 8.9, 14],
    ],
  },
  S: {
    w: 9.4,
    segs: [
      ...arcSegs(4.8, 3.5, 3.6, 3.5, -20, -255, 10),
      ...arcSegs(4.6, 10.4, 3.8, 3.6, -75, 165, 10),
    ],
  },
  T: { w: 9.6, segs: [[0.6, 0, 9.0, 0], [4.8, 0, 4.8, 14]] },
  U: {
    w: 10,
    segs: [
      [1.2, 0, 1.2, 9.6],
      ...arcSegs(5.0, 9.6, 3.8, 4.4, 180, 0, 10),
      [8.8, 9.6, 8.8, 0],
    ],
  },
  V: { w: 10, segs: [[0.8, 0, 5.0, 14], [5.0, 14, 9.2, 0]] },
  W: { w: 12.8, segs: polySegs([[0.8, 0], [3.4, 14], [6.4, 4.5], [9.4, 14], [12.0, 0]]) },
  X: { w: 9.8, segs: [[1.0, 0, 8.8, 14], [8.8, 0, 1.0, 14]] },
  Y: { w: 9.8, segs: [[0.8, 0, 4.9, 7.2], [9.0, 0, 4.9, 7.2], [4.9, 7.2, 4.9, 14]] },
  Z: { w: 9.4, segs: polySegs([[1.0, 0], [8.6, 0], [1.0, 14], [8.6, 14]]) },

  // --- Cyrillic А-Я + Ё ---
  А: { w: 10, segs: [[0.6, 14, 5, 0], [5, 0, 9.4, 14], [2.1, 9.5, 7.9, 9.5]] },
  Б: {
    w: 9.8,
    segs: [
      [1.2, 0, 8.4, 0],
      [1.2, 0, 1.2, 14],
      [1.2, 6.2, 5.4, 6.2],
      ...arcSegs(5.4, 10.1, 3.6, 3.9, -90, 90, 10),
      [5.4, 14, 1.2, 14],
    ],
  },
  В: {
    w: 10,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 5.6, 0],
      ...arcSegs(5.6, 3.3, 3.2, 3.3, -90, 90, 8),
      [5.6, 6.6, 1.2, 6.6],
      [1.2, 6.6, 6.0, 6.6],
      ...arcSegs(6.0, 10.3, 3.4, 3.7, -90, 90, 8),
      [6.0, 14, 1.2, 14],
    ],
  },
  Г: { w: 8.6, segs: [[1.4, 0, 1.4, 14], [1.4, 0, 8.2, 0]] },
  Д: {
    w: 11.0,
    segs: [
      [2.6, 0, 8.6, 0],
      [8.6, 0, 8.6, 13.6],
      [2.6, 0, 2.2, 9.2],
      [2.2, 9.2, 1.4, 13.6],
      [0.6, 13.6, 10.4, 13.6],
      [0.6, 13.6, 0.6, 15.6],
      [10.4, 13.6, 10.4, 15.6],
    ],
  },
  Е: { w: 9, segs: [[1.2, 0, 1.2, 14], [1.2, 0, 8.4, 0], [1.2, 6.8, 7.2, 6.8], [1.2, 14, 8.4, 14]] },
  Ё: {
    w: 9,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 8.4, 0],
      [1.2, 6.8, 7.2, 6.8],
      [1.2, 14, 8.4, 14],
      [3.0, -2.2, 3.1, -2.2],
      [6.4, -2.2, 6.5, -2.2],
    ],
  },
  Ж: {
    w: 12.6,
    segs: [
      [6.3, 0, 6.3, 14],
      [1.0, 0, 6.3, 7.0],
      [11.6, 0, 6.3, 7.0],
      [6.3, 7.0, 0.8, 14],
      [6.3, 7.0, 11.8, 14],
    ],
  },
  З: {
    w: 9.4,
    segs: [
      ...arcSegs(4.6, 3.4, 3.6, 3.4, -145, 90, 10),
      ...arcSegs(4.8, 10.3, 3.8, 3.7, -90, 145, 10),
    ],
  },
  И: { w: 10.2, segs: [[1.2, 0, 1.2, 14], [1.2, 14, 9.0, 0], [9.0, 0, 9.0, 14]] },
  Й: {
    w: 10.2,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 14, 9.0, 0],
      [9.0, 0, 9.0, 14],
      ...arcSegs(5.1, -2.6, 2.2, 1.5, 15, 165, 6),
    ],
  },
  К: { w: 9.8, segs: [[1.2, 0, 1.2, 14], [8.8, 0, 1.5, 7.5], [3.6, 5.5, 9.0, 14]] },
  Л: {
    w: 10.2,
    segs: [
      [3.0, 0, 9.0, 0],
      [9.0, 0, 9.0, 14],
      [3.0, 0, 2.2, 10.4],
      [2.2, 10.4, 0.8, 14],
    ],
  },
  М: { w: 11.6, segs: [[1.2, 14, 1.2, 0], [1.2, 0, 5.8, 9.2], [5.8, 9.2, 10.4, 0], [10.4, 0, 10.4, 14]] },
  Н: { w: 10, segs: [[1.2, 0, 1.2, 14], [8.8, 0, 8.8, 14], [1.2, 6.8, 8.8, 6.8]] },
  О: { w: 10.4, segs: [...arcSegs(5.2, 7, 4.4, 7, 0, 360, 18)] },
  П: { w: 10, segs: [[1.2, 14, 1.2, 0], [1.2, 0, 8.8, 0], [8.8, 0, 8.8, 14]] },
  Р: {
    w: 9.6,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 0, 5.4, 0],
      ...arcSegs(5.4, 3.8, 3.5, 3.8, -90, 90, 10),
      [5.4, 7.6, 1.2, 7.6],
    ],
  },
  С: { w: 9.6, segs: [...arcSegs(5.4, 7, 4.4, 7, 42, 318, 16)] },
  Т: { w: 9.6, segs: [[0.6, 0, 9.0, 0], [4.8, 0, 4.8, 14]] },
  У: {
    w: 9.8,
    segs: [
      [1.0, 0, 5.0, 8.2],
      [9.0, 0, 3.2, 13.0],
      [3.2, 13.0, 1.4, 14.0],
    ],
  },
  Ф: {
    w: 11.8,
    segs: [
      [5.9, 0, 5.9, 14],
      ...arcSegs(5.9, 6.8, 5.0, 4.5, 0, 360, 16),
    ],
  },
  Х: { w: 9.8, segs: [[1.0, 0, 8.8, 14], [8.8, 0, 1.0, 14]] },
  Ц: {
    w: 10.6,
    segs: [
      [1.2, 0, 1.2, 13.6],
      [8.6, 0, 8.6, 13.6],
      [1.2, 13.6, 9.8, 13.6],
      [9.8, 13.6, 9.8, 15.6],
    ],
  },
  Ч: {
    w: 9.6,
    segs: [
      [1.4, 0, 1.4, 4.8],
      ...arcSegs(4.8, 4.8, 3.4, 3.0, 180, 75, 8),
      [4.8, 7.8, 8.4, 7.8],
      [8.4, 0, 8.4, 14],
    ],
  },
  Ш: {
    w: 12.2,
    segs: [
      [1.2, 0, 1.2, 14],
      [6.1, 0, 6.1, 14],
      [11.0, 0, 11.0, 14],
      [1.2, 14, 11.0, 14],
    ],
  },
  Щ: {
    w: 12.8,
    segs: [
      [1.2, 0, 1.2, 13.6],
      [6.0, 0, 6.0, 13.6],
      [10.8, 0, 10.8, 13.6],
      [1.2, 13.6, 12.0, 13.6],
      [12.0, 13.6, 12.0, 15.6],
    ],
  },
  Ъ: {
    w: 10.8,
    segs: [
      [0.6, 0, 3.0, 0],
      [3.0, 0, 3.0, 14],
      [3.0, 6.4, 6.8, 6.4],
      ...arcSegs(6.8, 10.2, 3.3, 3.8, -90, 90, 10),
      [6.8, 14, 3.0, 14],
    ],
  },
  Ы: {
    w: 12.2,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 6.4, 4.8, 6.4],
      ...arcSegs(4.8, 10.2, 3.1, 3.8, -90, 90, 10),
      [4.8, 14, 1.2, 14],
      [10.8, 0, 10.8, 14],
    ],
  },
  Ь: {
    w: 9.4,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 6.4, 5.2, 6.4],
      ...arcSegs(5.2, 10.2, 3.4, 3.8, -90, 90, 10),
      [5.2, 14, 1.2, 14],
    ],
  },
  Э: {
    w: 9.6,
    segs: [
      ...arcSegs(4.2, 7, 4.4, 7, -135, 135, 16),
      [3.4, 7.0, 8.5, 7.0],
    ],
  },
  Ю: {
    w: 12.6,
    segs: [
      [1.2, 0, 1.2, 14],
      [1.2, 7.0, 4.4, 7.0],
      ...arcSegs(8.1, 7.0, 3.7, 7.0, 0, 360, 16),
    ],
  },
  Я: {
    w: 9.8,
    segs: [
      [8.6, 0, 8.6, 14],
      [8.6, 0, 4.6, 0],
      ...arcSegs(4.6, 3.8, 3.4, 3.8, -90, -270, 10),
      [4.6, 7.6, 8.6, 7.6],
      [4.8, 7.6, 1.0, 14],
    ],
  },

  // --- Digits 0-9 ---
  "0": { w: 9.8, segs: [...arcSegs(4.9, 7, 4.0, 7, 0, 360, 16), [2.5, 11.2, 7.3, 2.8]] },
  "1": { w: 7.4, segs: [[1.6, 3.2, 4.8, 0], [4.8, 0, 4.8, 14], [1.6, 14, 7.0, 14]] },
  "2": {
    w: 9.6,
    segs: [
      ...arcSegs(4.8, 4.0, 3.7, 4.0, -170, 35, 10),
      [7.8, 6.4, 1.0, 14],
      [1.0, 14, 8.8, 14],
    ],
  },
  "3": {
    w: 9.4,
    segs: [
      ...arcSegs(4.6, 3.4, 3.6, 3.4, -145, 90, 10),
      ...arcSegs(4.8, 10.3, 3.8, 3.7, -90, 145, 10),
    ],
  },
  "4": { w: 10, segs: [[7.2, 14, 7.2, 0], [7.2, 0, 1.0, 9.6], [1.0, 9.6, 9.2, 9.6]] },
  "5": {
    w: 9.4,
    segs: [
      [8.2, 0, 1.8, 0],
      [1.8, 0, 1.4, 6.4],
      ...arcSegs(4.7, 9.8, 3.9, 4.2, -130, 150, 12),
    ],
  },
  "6": {
    w: 9.6,
    segs: [
      ...arcSegs(5.4, 7, 4.2, 7, 175, 315, 10),
      ...arcSegs(4.9, 10.0, 3.8, 4.0, 0, 360, 14),
    ],
  },
  "7": { w: 9.2, segs: [[1.0, 0, 8.6, 0], [8.6, 0, 2.8, 14]] },
  "8": {
    w: 9.6,
    segs: [
      ...arcSegs(4.8, 3.5, 3.3, 3.5, 0, 360, 14),
      ...arcSegs(4.8, 10.4, 3.8, 3.6, 0, 360, 14),
    ],
  },
  "9": {
    w: 9.6,
    segs: [
      ...arcSegs(4.8, 4.0, 3.8, 4.0, 0, 360, 14),
      ...arcSegs(4.4, 7, 4.2, 7, -5, 135, 10),
    ],
  },

  // --- Symbols & punctuation ---
  "@": {
    w: 12.6,
    segs: [
      ...arcSegs(6.3, 7.2, 5.4, 6.0, 45, 360, 16),
      ...arcSegs(6.0, 7.2, 2.3, 2.6, 0, 360, 12),
      [8.3, 4.6, 8.3, 9.6],
      [8.3, 9.6, 10.2, 9.6],
      [10.2, 9.6, 11.7, 7.2],
    ],
  },
  "!": { w: 4.4, segs: [[2.2, 0, 2.2, 9.4], [2.2, 13.6, 2.2, 13.7]] },
  "?": {
    w: 8.8,
    segs: [
      ...arcSegs(4.4, 3.6, 3.4, 3.6, -165, 75, 10),
      [5.2, 7.1, 4.4, 9.6],
      [4.4, 13.6, 4.4, 13.7],
    ],
  },
  ".": { w: 4.0, segs: [[2.0, 13.5, 2.0, 13.6]] },
  ",": { w: 4.2, segs: [[2.4, 13.0, 1.2, 15.6]] },
  ":": { w: 4.2, segs: [[2.1, 4.2, 2.1, 4.3], [2.1, 12.4, 2.1, 12.5]] },
  "-": { w: 6.8, segs: [[1.2, 7.2, 5.6, 7.2]] },
  "—": { w: 9.0, segs: [[1.0, 7.2, 8.0, 7.2]] },
  "_": { w: 8.4, segs: [[0.8, 14.2, 7.6, 14.2]] },
  "/": { w: 7.4, segs: [[6.2, 0, 1.2, 14]] },
  "+": { w: 8.8, segs: [[4.4, 3.0, 4.4, 11.4], [0.8, 7.2, 8.0, 7.2]] },
  "#": {
    w: 10.2,
    segs: [
      [3.6, 0.4, 2.2, 13.6],
      [8.0, 0.4, 6.6, 13.6],
      [1.0, 4.8, 9.4, 4.8],
      [0.6, 9.4, 9.0, 9.4],
    ],
  },
  "$": {
    w: 9.6,
    segs: [
      [4.8, -1.2, 4.8, 15.2],
      ...arcSegs(4.8, 3.8, 3.4, 3.2, -20, -255, 10),
      ...arcSegs(4.8, 10.2, 3.5, 3.3, -75, 165, 10),
    ],
  },
  "%": {
    w: 11.2,
    segs: [
      [9.4, 0.6, 1.8, 13.4],
      ...arcSegs(2.8, 3.2, 1.8, 2.0, 0, 360, 10),
      ...arcSegs(8.4, 10.8, 1.8, 2.0, 0, 360, 10),
    ],
  },
  "&": {
    w: 10.6,
    segs: [
      ...arcSegs(4.6, 3.2, 2.6, 2.8, 0, 360, 12),
      [2.6, 5.2, 9.4, 13.6],
      ...arcSegs(4.4, 10.4, 3.4, 3.6, 40, 260, 10),
      [7.4, 12.2, 9.4, 7.8],
    ],
  },
  "★": {
    w: 11.6,
    segs: polySegs([
      [5.8, 0.4],
      [7.4, 5.2],
      [11.0, 5.2],
      [8.0, 8.2],
      [9.2, 13.4],
      [5.8, 10.2],
      [2.4, 13.4],
      [3.6, 8.2],
      [0.6, 5.2],
      [4.2, 5.2],
      [5.8, 0.4],
    ]),
  },
  "♥": {
    w: 11.4,
    segs: [
      ...arcSegs(3.4, 4.4, 2.6, 2.8, 160, 360, 8),
      ...arcSegs(8.0, 4.4, 2.6, 2.8, 180, 380, 8),
      [1.0, 5.6, 5.7, 13.4],
      [10.4, 5.6, 5.7, 13.4],
    ],
  },
  "(": { w: 5.8, segs: [...arcSegs(5.4, 7.0, 3.4, 7.6, 125, 235, 10)] },
  ")": { w: 5.8, segs: [...arcSegs(0.4, 7.0, 3.4, 7.6, -55, 55, 10)] },
};

const FALLBACK_GLYPH: GlyphDef = {
  w: 8.6,
  segs: polySegs([[1.2, 1.0], [7.4, 1.0], [7.4, 13.0], [1.2, 13.0], [1.2, 1.0]]),
};

function normalizeBannerLines(raw: string): string[] {
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line.length > 0)
    .slice(0, 2);

  if (cleaned.length === 0) return ["EMOJI"];
  return cleaned.map((line) => line.slice(0, 22).toUpperCase());
}

/** Auto-pick the cleanest banner grid (1-row seamless on iPhone/Android/PC, or 4×2 for 2-line text). */
export function recommendBannerGrid(text: string): [number, number] {
  const lines = normalizeBannerLines(text);
  if (lines.length >= 2) {
    const longest = Math.max(...lines.map((l) => l.length));
    return longest >= 9 ? [5, 2] : [4, 2];
  }
  const len = lines[0].length;
  if (len <= 5) return [3, 1];
  if (len <= 9) return [4, 1];
  if (len <= 13) return [5, 1];
  return [6, 1];
}

function distToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function sdRoundedBox(
  px: number,
  py: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  r: number,
): number {
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  const mx = qx > 0 ? qx : 0;
  const my = qy > 0 ? qy : 0;
  return Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - r;
}

function smoothAlpha(dist: number, aa = 1.15): number {
  if (dist <= -aa) return 1;
  if (dist >= aa) return 0;
  const t = (aa - dist) / (2 * aa);
  return t * t * (3 - 2 * t);
}

function blendOverPixel(
  buf: Uint8ClampedArray,
  idx: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
): void {
  if (sa <= 0.001) return;
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0.001) return;
  const inv = 1 / outA;
  buf[idx] = Math.round((sr * sa + buf[idx] * da * (1 - sa)) * inv);
  buf[idx + 1] = Math.round((sg * sa + buf[idx + 1] * da * (1 - sa)) * inv);
  buf[idx + 2] = Math.round((sb * sa + buf[idx + 2] * da * (1 - sa)) * inv);
  buf[idx + 3] = Math.round(outA * 255);
}

interface PlacedSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Render a crisp, anti-aliased studio text banner sized exactly to the target emoji grid canvas. */
export function renderTextBannerCanvas(
  rawText: string,
  cols: number,
  rows: number,
  options: { style?: BannerStyleKey; seamMode?: SeamMode } = {},
): RgbaImage {
  const styleKey = normalizeBannerStyle(options.style);
  const preset = BANNER_STYLES[styleKey];
  const seamMode = options.seamMode ?? "ios_fix";
  const pad = seamMode === "text_safe" ? 3 : 0;
  const inner = CUSTOM_EMOJI_SIZE - 2 * pad;
  const stepY = seamMode === "ios_fix" ? iosRowStepPx(cols, rows) : inner;

  const width = cols * inner;
  const height = rows <= 1 ? inner : (rows - 1) * stepY + inner;
  const data = new Uint8ClampedArray(width * height * 4);

  const hasPill = preset.pillBgTop !== null && preset.pillBgBot !== null;
  const pillMarginX = Math.max(4, Math.round(Math.min(width, height) * 0.06));
  const pillMarginY = Math.max(4, Math.round(height * 0.09));
  const pillCx = width / 2;
  const pillCy = height / 2;
  const pillHx = Math.max(10, width / 2 - pillMarginX);
  const pillHy = Math.max(10, height / 2 - pillMarginY);
  const pillRadius = Math.min(pillHy * 0.92, pillHx * 0.42, height * 0.42);
  const borderWidth = Math.max(2.6, Math.min(5.5, height * 0.038));

  // 1. Paint optional glowing rounded pill badge
  if (hasPill) {
    const bgTop = preset.pillBgTop!;
    const bgBot = preset.pillBgBot!;
    const bdTop = preset.pillBorderTop!;
    const bdBot = preset.pillBorderBot!;
    const glow = preset.pillGlow;
    const glowSpread = Math.max(4, pillMarginY * 1.15);

    for (let y = 0; y < height; y++) {
      const py = y + 0.5;
      const ny = Math.max(0, Math.min(1, (py - (pillCy - pillHy)) / Math.max(1, 2 * pillHy)));
      for (let x = 0; x < width; x++) {
        const px = x + 0.5;
        const d = sdRoundedBox(px, py, pillCx, pillCy, pillHx, pillHy, pillRadius);
        const idx = (y * width + x) * 4;

        // Soft outer glow
        if (glow && d > -1 && d < glowSpread) {
          const g = Math.max(0, 1 - Math.max(0, d) / glowSpread);
          const ga = (glow[3] / 255) * g * g * 0.72;
          blendOverPixel(data, idx, glow[0], glow[1], glow[2], ga);
        }

        // Main pill body + gradient border
        const fillCov = smoothAlpha(d, 1.0);
        if (fillCov > 0) {
          const rBg = bgTop[0] + (bgBot[0] - bgTop[0]) * ny;
          const gBg = bgTop[1] + (bgBot[1] - bgTop[1]) * ny;
          const bBg = bgTop[2] + (bgBot[2] - bgTop[2]) * ny;
          blendOverPixel(data, idx, rBg, gBg, bBg, fillCov * (bgTop[3] / 255));

          // Subtle top glass sheen
          if (preset.glossAlpha > 0 && ny < 0.48) {
            const sheen = (1 - ny / 0.48) * preset.glossAlpha * fillCov;
            blendOverPixel(data, idx, 255, 255, 255, sheen);
          }

          // Crisp gradient inner-edge border
          const innerCov = smoothAlpha(d + borderWidth, 1.0);
          const borderCov = Math.max(0, fillCov - innerCov);
          if (borderCov > 0.005) {
            const rBd = bdTop[0] + (bdBot[0] - bdTop[0]) * ny;
            const gBd = bdTop[1] + (bdBot[1] - bdTop[1]) * ny;
            const bBd = bdTop[2] + (bdBot[2] - bdTop[2]) * ny;
            blendOverPixel(data, idx, rBd, gBd, bBd, borderCov * (bdTop[3] / 255));
          }
        }
      }
    }
  }

  // 2. Layout lines of vector glyphs to maximally fit the interior safe box
  const lines = normalizeBannerLines(rawText);
  const tracking = 2.4;
  const lineGapUnits = 5.4;
  const lineHeightUnits = 14.0;

  const measuredLines = lines.map((line) => {
    const glyphs: GlyphDef[] = [];
    let totalW = 0;
    for (const ch of line) {
      const g = GLYPHS[ch] ?? FALLBACK_GLYPH;
      glyphs.push(g);
      totalW += g.w;
    }
    if (glyphs.length > 1) totalW += tracking * (glyphs.length - 1);
    return { glyphs, totalW: Math.max(1, totalW) };
  });

  const maxLineUnitsW = Math.max(...measuredLines.map((l) => l.totalW));
  const totalUnitsH =
    lines.length * lineHeightUnits + Math.max(0, lines.length - 1) * lineGapUnits;

  const hasTopDiacritic = /[ЙЁ]/.test(lines[0]);
  const safeW = hasPill ? (pillHx - borderWidth) * 2 * 0.84 : width * 0.90;
  const safeH = hasPill
    ? (pillHy - borderWidth) * 2 * (hasTopDiacritic ? 0.56 : 0.62)
    : height * (hasTopDiacritic ? 0.66 : 0.72);
  const scale = Math.min(safeW / maxLineUnitsW, safeH / totalUnitsH);

  // Stroke radius scales gracefully with glyph size so thick bold display text never blobs
  const strokeRadius = Math.max(1.8, Math.min(scale * 1.15, height * 0.068));
  const outlineRadius =
    preset.outlineRatio > 0 ? strokeRadius * (1 + preset.outlineRatio) : strokeRadius;
  const shadowOffY = Math.max(1.5, strokeRadius * 0.65);
  const shadowRadius = outlineRadius + Math.max(2.2, strokeRadius * 0.95);

  const placedSegs: PlacedSegment[] = [];
  const blockH = totalUnitsH * scale;
  let curY = (height - blockH) / 2 + (hasTopDiacritic ? scale * 0.85 : 0);

  for (const ml of measuredLines) {
    const lineW = ml.totalW * scale;
    let curX = (width - lineW) / 2;
    for (const g of ml.glyphs) {
      for (const [x1, y1, x2, y2] of g.segs) {
        const sx1 = curX + x1 * scale;
        const sy1 = curY + y1 * scale;
        const sx2 = curX + x2 * scale;
        const sy2 = curY + y2 * scale;
        placedSegs.push({
          x1: sx1,
          y1: sy1,
          x2: sx2,
          y2: sy2,
          minX: Math.min(sx1, sx2),
          maxX: Math.max(sx1, sx2),
          minY: Math.min(sy1, sy2),
          maxY: Math.max(sy1, sy2),
        });
      }
      curX += (g.w + tracking) * scale;
    }
    curY += (lineHeightUnits + lineGapUnits) * scale;
  }

  if (placedSegs.length === 0) {
    return { width, height, data };
  }

  // Compute tight text bounding box so per-pixel SDF only iterates over pixels near text
  const reach = shadowRadius + shadowOffY + 2;
  let bbMinX = width;
  let bbMaxX = 0;
  let bbMinY = height;
  let bbMaxY = 0;
  for (const s of placedSegs) {
    if (s.minX < bbMinX) bbMinX = s.minX;
    if (s.maxX > bbMaxX) bbMaxX = s.maxX;
    if (s.minY < bbMinY) bbMinY = s.minY;
    if (s.maxY > bbMaxY) bbMaxY = s.maxY;
  }

  const yStart = Math.max(0, Math.floor(bbMinY - reach));
  const yEnd = Math.min(height - 1, Math.ceil(bbMaxY + reach));
  const xStart = Math.max(0, Math.floor(bbMinX - reach));
  const xEnd = Math.min(width - 1, Math.ceil(bbMaxX + reach));
  const textSpanY = Math.max(1, bbMaxY - bbMinY);
  const cullPad = reach + 1;

  for (let y = yStart; y <= yEnd; y++) {
    const py = y + 0.5;
    const ny = Math.max(0, Math.min(1, (py - bbMinY) / textSpanY));
    const tr = preset.textTop[0] + (preset.textBot[0] - preset.textTop[0]) * ny;
    const tg = preset.textTop[1] + (preset.textBot[1] - preset.textTop[1]) * ny;
    const tb = preset.textTop[2] + (preset.textBot[2] - preset.textTop[2]) * ny;

    // Pre-filter segments overlapping this scanline (massive speedup!)
    const rowSegs: PlacedSegment[] = [];
    for (const s of placedSegs) {
      if (py >= s.minY - cullPad && py <= s.maxY + cullPad) {
        rowSegs.push(s);
      }
    }
    if (rowSegs.length === 0) continue;

    for (let x = xStart; x <= xEnd; x++) {
      const px = x + 0.5;
      let minDistSq = 1e9;
      let minShadDistSq = 1e9;
      const spy = py - shadowOffY;

      for (const s of rowSegs) {
        if (px < s.minX - cullPad || px > s.maxX + cullPad) continue;
        const dSq = distToSegmentSq(px, py, s.x1, s.y1, s.x2, s.y2);
        if (dSq < minDistSq) minDistSq = dSq;
        const sdSq = distToSegmentSq(px, spy, s.x1, s.y1, s.x2, s.y2);
        if (sdSq < minShadDistSq) minShadDistSq = sdSq;
      }

      if (minDistSq > cullPad * cullPad && minShadDistSq > cullPad * cullPad) continue;

      const idx = (y * width + x) * 4;

      // Drop shadow / neon bloom behind text
      if (preset.shadowColor[3] > 0) {
        const sd = Math.sqrt(minShadDistSq);
        if (sd < shadowRadius) {
          const sFactor = 1 - Math.max(0, sd - outlineRadius * 0.5) / Math.max(1, shadowRadius - outlineRadius * 0.5);
          const sa = (preset.shadowColor[3] / 255) * sFactor * sFactor;
          blendOverPixel(
            data,
            idx,
            preset.shadowColor[0],
            preset.shadowColor[1],
            preset.shadowColor[2],
            sa,
          );
        }
      }

      const d = Math.sqrt(minDistSq);

      // Crisp stroke outline around letters
      if (preset.outlineRatio > 0 && preset.outlineColor[3] > 0) {
        const outCov = smoothAlpha(d - outlineRadius, 1.0);
        if (outCov > 0) {
          blendOverPixel(
            data,
            idx,
            preset.outlineColor[0],
            preset.outlineColor[1],
            preset.outlineColor[2],
            outCov * (preset.outlineColor[3] / 255),
          );
        }
      }

      // Main anti-aliased gradient letter body
      const fillCov = smoothAlpha(d - strokeRadius, 0.95);
      if (fillCov > 0) {
        blendOverPixel(data, idx, tr, tg, tb, fillCov);
      }
    }
  }

  return applyCrispSharpen({ width, height, data }, 0.25, 4);
}

/** Render a dark-checkerboard PNG preview of the text banner with emoji grid cut lines. */
export async function renderTextBannerPreview(
  rawText: string,
  cols: number,
  rows: number,
  options: { style?: BannerStyleKey; seamMode?: SeamMode } = {},
): Promise<Uint8Array> {
  const canvas = renderTextBannerCanvas(rawText, cols, rows, options);
  return renderPuzzlePreviewFromRgba(canvas, cols, rows, {
    fitMode: "cover",
    seamMode: options.seamMode ?? "ios_fix",
    maxPreviewDim: 560,
  });
}
