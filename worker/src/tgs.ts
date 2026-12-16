import type { TgMessage } from "./types.ts";

export const MAX_TGS_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;

export function isTgs(message: TgMessage): boolean {
  const doc = message.document;
  return !!message.sticker?.is_animated || /\.tgs$/i.test(doc?.file_name ?? "") ||
    /^application\/(?:x-)?tgsticker(?:;|$)/i.test(doc?.mime_type ?? "");
}

// Inspect a bounded, decompressed copy. The original gzip is uploaded verbatim.
export async function checkTgs(bytes: Uint8Array): Promise<void> {
  if (bytes.length > MAX_TGS_BYTES) throw Error("TGS больше 64 КБ");
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw Error("Нужен TGS в формате gzip. Экспортируй анимацию через Bodymovin-TG");
  }
  const reader = new Response(bytes as BodyInit).body!
    .pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0, json = "";
  let data;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BYTES) {
        await reader.cancel();
        break;
      }
      json += decoder.decode(value, { stream: true });
    }
    if (total <= MAX_JSON_BYTES) data = JSON.parse(json + decoder.decode());
  } catch {
    throw Error("Не удалось распаковать TGS или прочитать JSON анимации");
  } finally {
    reader.releaseLock();
  }
  if (total > MAX_JSON_BYTES) throw Error("После распаковки TGS превышает лимит бота 4 МБ");
  if (!Array.isArray(data?.layers) || !data.layers.length) throw Error("В TGS нет слоёв анимации");
  if (data.w !== 512 || data.h !== 512) throw Error("Для TGS нужен холст 512×512, в том числе для эмодзи");
  if (data.fr !== 60) throw Error("Экспортируй TGS с частотой 60 FPS");
  if (!Number.isFinite(data.ip) || !Number.isFinite(data.op) || data.op <= data.ip || data.op - data.ip > 180) {
    throw Error("Проверь длительность TGS. Допустимо до 3 секунд");
  }
}
