import { isTgs } from "./tgs.ts";
import type { TgMessage } from "./types.ts";

// Store metadata alongside the id in the existing text queue. Old jobs contain plain ids.
interface Source { zipIndex?: number; tgs?: boolean; emoji?: string; id: string; name: string; video: boolean; order: number }

export function isWebm(message: TgMessage): boolean {
  const doc = message.document ?? message.video;
  return !!message.sticker?.is_video || !!doc && (
    /\.webm$/i.test(doc.file_name ?? "") || doc.mime_type?.toLowerCase() === "video/webm"
  );
}

export function packSource(message: TgMessage, id: string): string {
  const name = (message.document ?? message.video)?.file_name?.slice(0, 120) ?? "";
  return JSON.stringify({ id, name, tgs: isTgs(message), emoji: message.sticker?.emoji, video: isWebm(message), order: message.message_id });
}

export function source(value: string): Source {
  return value.startsWith("{") ? JSON.parse(value) : { id: value, name: "", video: false, order: 0 };
}

export function ordered(values: string[]): string[] {
  const items = values.map(value => ({ value, ...source(value) }));
  const numbered = items.every(item => /^\d+/.test(item.name));
  items.sort((a, b) => (numbered && parseInt(a.name, 10) - parseInt(b.name, 10)) || a.order - b.order);
  return items.map(item => item.value);
}

// Read only the EBML metadata. Never scan compressed frames for byte patterns.
export function checkWebm(bytes: Uint8Array, emoji: boolean): void {
  if (bytes.length > 256 * 1024) throw Error("WebM больше 256 КБ");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let pos = 0, width = 0, height = 0, scale = 1e6, duration = 0, interval = 0;
  let vp9 = false, audio = false, webm = false;
  function vint(size: boolean): number {
    const first = bytes[pos++];
    if (!first) throw Error("Повреждён заголовок WebM");
    const n = Math.clz32(first) - 24;
    let value = size ? first & (127 >> n) : first;
    for (let i = 0; i < n; i++) value = value * 256 + view.getUint8(pos++);
    return value;
  }
  const parents = new Set([0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0]);
  function walk(end: number, depth: number) {
    if (depth > 6) throw Error("Некорректная структура WebM");
    while (pos < end) {
      const tag = vint(false);
      const size = vint(true);
      const next = Math.min(pos + size, end);
      const uint = () => {
        let value = 0;
        for (let i = pos; i < next; i++) value = value * 256 + bytes[i];
        return value;
      };
      if (parents.has(tag)) walk(next, depth + 1);
      else if (tag === 0x4282) webm = new TextDecoder().decode(bytes.subarray(pos, next)) === "webm";
      else if (tag === 0x86) vp9 ||= new TextDecoder().decode(bytes.subarray(pos, next)) === "V_VP9";
      else if (tag === 0x83) audio ||= uint() === 2;
      else if (tag === 0xb0) width = uint();
      else if (tag === 0xba) height = uint();
      else if (tag === 0x2ad7b1) scale = uint();
      else if (tag === 0x23e383) interval = uint();
      else if (tag === 0x4489) duration = size === 4 ? view.getFloat32(pos) : view.getFloat64(pos);
      pos = next;
    }
  }
  walk(bytes.length, 0);
  if (!webm || !vp9 || audio || duration * scale > 3e9 || (interval && interval < 33333333)) {
    throw Error("Нужен WebM VP9 без звука, до 3 секунд и 30 FPS");
  }
  if (emoji ? width !== 100 || height !== 100 : Math.max(width, height) !== 512 || !width || !height) {
    throw Error(`WebM ${width}×${height}. Нужно ${emoji ? "100×100 для эмодзи" : "512 по длинной стороне для стикера"}`);
  }
}
