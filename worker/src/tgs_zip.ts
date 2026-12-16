import { unzipSync } from "fflate";
import { MAX_TGS_BYTES } from "./tgs.ts";
import type { TelegramClient } from "./telegram.ts";
import type { TgDocument } from "./types.ts";

export const MAX_ZIP_BYTES = 16 * 1024 * 1024;
export function isZip(doc: TgDocument) {
  return /\.zip$/i.test(doc.file_name ?? "") ||
    /^application\/(?:zip|x-zip-compressed)(?:;|$)/i.test(doc.mime_type ?? "");
}

type Entry = { name: string; bytes: Uint8Array };
class ArchiveError extends Error {}

export function unpackTgs(bytes: Uint8Array): Entry[] {
  if (bytes.length > MAX_ZIP_BYTES) throw new ArchiveError("ZIP больше 16 МБ");
  const paths = new Set<string>();
  let scanned = 0;
  try {
    const files = unzipSync(bytes, {
      filter({ name, size, originalSize, compression }) {
        if (++scanned > 1000) throw new ArchiveError("Слишком много записей в ZIP");
        const parts = name.split(/[\\/]/);
        if (!/\.tgs$/i.test(name) || parts.some(p => p.startsWith(".") || p === "__MACOSX")) return false;
        if (paths.has(name)) throw new ArchiveError("В ZIP повторяется путь к файлу");
        if (paths.size >= 200) throw new ArchiveError("В одном ZIP можно отправить до 200 TGS");
        if (size > MAX_TGS_BYTES + 1024 || originalSize > MAX_TGS_BYTES) {
          throw new ArchiveError("Один из TGS больше 64 КБ. Проверь файлы в ZIP");
        }
        if (compression !== 0 && compression !== 8) throw new ArchiveError("Пересобери ZIP со сжатием Deflate");
        paths.add(name);
        return true;
      },
    });
    if (!paths.size) throw new ArchiveError("В ZIP нет файлов .tgs. Отправь архив с TGS внутри");
    return [...paths].map(path => {
      const name = path.split(/[\\/]/).pop()!;
      const data = files[path];
      if (data[0] !== 31 || data[1] !== 139 || data.length > MAX_TGS_BYTES) {
        throw new ArchiveError(`Не удалось прочитать ${name.slice(0, 120)}. Проверь TGS и убери пароль с ZIP`);
      }
      return { name: name.slice(0, 120), bytes: data };
    });
  } catch (err) {
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError("Не удалось открыть ZIP. Отправь обычный ZIP без пароля");
  }
}

// Keep only the latest archive per client in memory. After eviction, the job can
// recover the same ordered entries using the Telegram file_id stored in SQLite.
const cache = new WeakMap<TelegramClient, { id: string; entries: Entry[] }>();
export async function zipEntries(tg: TelegramClient, id: string): Promise<Entry[]> {
  const prev = cache.get(tg);
  if (prev?.id === id) return prev.entries;
  const entries = unpackTgs(await tg.downloadFile(id));
  cache.set(tg, { id, entries });
  return entries;
}
