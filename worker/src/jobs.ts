import { zipEntries } from "./tgs_zip.ts";
import { checkTgs } from "./tgs.ts";
import { packInput } from "./tags.ts";
import { checkWebm, source } from "./pack_media.ts";
/** Batched Durable Object Alarm job runner for Puzzles, Custom Emoji Packs, and Sticker Packs.
 *
 * Splits heavy multi-tile / multi-image builds into fast alarm slices so each invocation stays
 * far below Cloudflare Workers Free's 50-subrequest limit while keeping progress updates silky smooth.
 */

import { E, getEffectId } from "./emojis.ts";
import {
  makeCustomEmoji,
  makeSticker,
  preparePuzzleCanvas,
  slicePuzzleTile,
} from "./image_engine.ts";
import { emojiDoneKb, puzzleDoneKb, stickerDoneKb } from "./keyboards.ts";
import type { BotStorage } from "./storage.ts";
import { TelegramApiError, type BinaryUpload, type TelegramClient } from "./telegram.ts";
import {
  buildPuzzleHtml,
  emojiDoneCaption,
  escapeHtml,
  puzzleDoneCaption,
  renderProgressBar,
  stickerDoneCaption,
} from "./texts.ts";
import {
  normalizeSeamMode,
  type BuildJob,
  type InlineKeyboardMarkup,
  type InputSticker,
  type RgbaImage,
} from "./types.ts";

export const MAX_INITIAL_STICKERS = 50;
export const MAX_EMOJI_PACK_ITEMS = 200;
export const MAX_STICKER_PACK_ITEMS = 120;

const PUZZLE_UPLOAD_BATCH = 6; // 6 concurrent connections = exact Cloudflare Workers connection cap
const EMOJI_UPLOAD_BATCH = 3;
const STICKER_UPLOAD_BATCH = 2;
const APPEND_BATCH = 8;
const BROADCAST_BATCH_SIZE = 15;
const BROADCAST_SLICE_DELAY_MS = 850;

export function generatePackShortName(prefix: string, botUsername: string): string {
  const cleanBot = botUsername.toLowerCase().replace(/[^a-z0-9_]/g, "");
  let cleanPrefix = prefix.toLowerCase().replace(/[^a-z0-9]/g, "") || "pack";
  if (!/^[a-z]/.test(cleanPrefix)) cleanPrefix = `p${cleanPrefix}`;

  const suffix = `_by_${cleanBot}`;
  const maxBody = 64 - suffix.length;
  const randBytes = new Uint8Array(5);
  crypto.getRandomValues(randBytes);
  const token = Array.from(randBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const headMax = Math.max(1, maxBody - token.length - 1);
  const body = `${cleanPrefix.slice(0, headMax)}_${token}`;
  return `${body.slice(0, maxBody)}${suffix}`;
}

export function buildStatus(job: BuildJob): string {
  const total = job.totalItems;
  const stage = {
    prepare: "Подготовка файлов",
    upload: `Подготовлено файлов: ${job.processedCount}/${total}`,
    publish: `Подготовлено файлов: ${total}/${total}. Создание пака`,
    append: job.replaceIds
      ? `Замена: ${job.appendIndex}/${Math.max(job.replaceIds.length, total)}`
      : `Добавлено в пак: ${job.appendIndex}/${total}`,
    finalize: "Проверка готового пака",
  }[job.phase];
  const left = Math.ceil(((job.resumeAt ?? 0) - Date.now()) / 1000);
  if (left <= 0) return stage;
  if (!job.retries || job.pacing) return stage + ". Сборка продолжается.";
  const at = new Date(job.resumeAt!).toISOString().slice(11, 19);
  return `${stage}. Пауза Telegram №${job.retries}. Повторю автоматически через ${left} с (в ${at} UTC). Статус — /status. Повторно отправлять файлы не нужно.`;
}

async function updateProgress(
  tg: TelegramClient,
  job: BuildJob,
  label: string,
  current?: number,
  total?: number,
): Promise<void> {
  if (!job.progressMessageId) return;
  const spinner = (job.processedCount % 2 === 0 ? E.LOADING : E.LOADING_ALT).html();
  let body: string;
  if (current !== undefined && total !== undefined && total > 0) {
    const pct = Math.min(100, Math.round((current * 100) / total));
    const bar = renderProgressBar(current, total, 10);
    body = `${spinner} <b>${label}</b> ${current}/${total}\n<code>${bar}</code> ${pct}%`;
  } else {
    body = `${spinner} <b>${label}</b>`;
  }
  try {
    await tg.editMessageText({
      chatId: job.chatId,
      messageId: job.progressMessageId,
      text: `<blockquote>${body}</blockquote>`,
    });
  } catch {
    // Ignore "message is not modified" or rate-limited transient edits
  }
}

async function failJob(
  tg: TelegramClient,
  storage: BotStorage,
  job: BuildJob,
  errorText: string,
): Promise<void> {
  const htmlErr = `<blockquote>${E.WARNING.html()} ${errorText}</blockquote>`;
  if (job.progressMessageId) {
    try {
      await tg.editMessageText({
        chatId: job.chatId,
        messageId: job.progressMessageId,
        text: htmlErr,
      });
    } catch {
      await tg.sendMessage({ chatId: job.chatId, text: htmlErr });
    }
  } else {
    await tg.sendMessage({ chatId: job.chatId, text: htmlErr });
  }
  storage.deleteJob(job.id);
}

/** Execute one bounded alarm slice for the next queued job.
 *  Returns delay in ms until the next alarm slice, or null when the job queue is idle. */
export async function processNextJobStep(
  tg: TelegramClient,
  storage: BotStorage,
): Promise<number | null> {
  const job = storage.getNextJob();
  if (!job) return null;
  // Other uploads and incoming albums can wake the shared alarm early.
  const wait = (job.resumeAt ?? 0) - Date.now();
  if (wait > 0) return wait;
  const resuming = job.resumeAt && job.retries && !job.pacing;
  delete job.pacing;
  delete job.resumeAt;
  if (resuming) await updateProgress(tg, job, `Возобновляю сборку после паузы №${job.retries}. ${buildStatus(job)}`);

  try {
    if (job.kind === "puzzle") {
      await stepPuzzleJob(tg, storage, job);
    } else if (job.kind === "emoji") {
      await stepEmojiJob(tg, storage, job);
    } else if (job.kind === "sticker") {
      await stepStickerJob(tg, storage, job);
    } else if (job.kind === "broadcast") {
      await stepBroadcastJob(tg, storage, job);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (job.kind !== "broadcast" && err instanceof TelegramApiError && err.statusCode === 429) {
      // Never resurrect a completed pack when only its final notification failed.
      if (storage.hasJob(job.id)) {
        const seconds = Math.max(1, err.retryAfter || Number(/retry after (\d+)/i.exec(err.description)?.[1]) || 60) + 1;
        job.resumeAt = Date.now() + seconds * 1000;
        job.retries++;
        storage.saveJob(job);
        console.warn("Telegram 429", { phase: job.phase, method: err.method, seconds, retries: job.retries });
        const label = buildStatus(job);
        if (job.progressMessageId) await updateProgress(tg, job, label);
        else {
          try { await tg.sendMessage({ chatId: job.chatId, text: label }); }
          catch { /* The saved alarm is independent of status messages. */ }
        }
      }
      return nextDelay(storage);
    }
    if (job.replaceIds && job.shortName && job.targetPackId) {
      try {
        const live = await tg.getStickerSet(job.shortName);
        const ids = live.stickers.flatMap(s => s.custom_emoji_id ? [s.custom_emoji_id] : []);
        storage.updatePackItems(job.targetPackId, live.stickers.length, ids);
      } catch { /* The next editor refresh also synchronizes the live set. */ }
    }
    console.error(`Job ${job.id} (${job.kind}/${job.phase}) failed:`, err);
    await failJob(
      tg,
      storage,
      job,
      job.kind === "broadcast"
        ? `Рассылка прервана ошибкой: <code>${escapeHtml(msg)}</code>`
        : job.replaceIds
          ? `Замена остановлена. Выполнено операций: ${job.appendIndex}. Проверь состав пака. <code>${escapeHtml(msg)}</code>`
        : `Не удалось завершить сборку: <code>${escapeHtml(msg)}</code>\nПопробуй повторить или уменьшить размер.`,
    );
  }

  return nextDelay(storage);
}

function nextDelay(storage: BotStorage): number | null {
  const nextJob = storage.getNextJob();
  if (!nextJob) return null;
  const delay = (nextJob.resumeAt ?? 0) - Date.now();
  if (delay > 0) return delay;
  return nextJob.kind === "broadcast" ? BROADCAST_SLICE_DELAY_MS : 25;
}

async function stepPuzzleJob(
  tg: TelegramClient,
  storage: BotStorage,
  job: BuildJob,
): Promise<void> {
  const cols = job.cols ?? 4;
  const rows = job.rows ?? 4;
  const total = cols * rows;

  if (job.phase === "prepare") {
    if (!job.sourceFileId) throw new Error("Missing source image file_id");
    const raw = await tg.downloadFile(job.sourceFileId);
    const canvas = await preparePuzzleCanvas(raw, cols, rows, {
      fitMode: job.fitMode ?? "fit",
      seamMode: normalizeSeamMode(job.seamMode),
      sharpen: job.sharpen ?? true,
    });
    job.canvasWidth = canvas.width;
    job.canvasHeight = canvas.height;
    storage.saveJobBlob(job.id, new Uint8Array(canvas.data.buffer, canvas.data.byteOffset, canvas.data.byteLength));
    job.phase = "upload";
    storage.saveJob(job);
    await updateProgress(tg, job, "Собираю пак", 0, total);
    return;
  }

  if (job.phase === "upload") {
    const blob = storage.getJobBlob(job.id);
    if (!blob || !job.canvasWidth || !job.canvasHeight) {
      throw new Error("Prepared puzzle canvas missing");
    }
    const mosaic: RgbaImage = {
      width: job.canvasWidth,
      height: job.canvasHeight,
      data: new Uint8ClampedArray(blob.buffer, blob.byteOffset, blob.byteLength),
    };

    const startIdx = job.processedCount;
    const endIdx = Math.min(total, startIdx + PUZZLE_UPLOAD_BATCH);
    const indices: number[] = [];
    for (let i = startIdx; i < endIdx; i++) indices.push(i);

    const seamMode = normalizeSeamMode(job.seamMode);
    const uploaded = await Promise.allSettled(
      indices.map(async (tileIdx) => {
        if (job.uploadedFileIds[tileIdx]) return job.uploadedFileIds[tileIdx];
        const asset = await slicePuzzleTile(mosaic, cols, rows, tileIdx, seamMode);
        const res = await tg.uploadStickerFile(
          job.userId,
          {
            bytes: asset.data,
            filename: asset.filename,
            contentType: asset.mimeExt === "png" ? "image/png" : "image/webp",
          },
          "static",
        );
        return res.file_id;
      }),
    );

    for (const [i, result] of uploaded.entries()) {
      if (result.status === "fulfilled") job.uploadedFileIds[startIdx + i] = result.value;
    }
    const failed = uploaded.find(r => r.status === "rejected");
    if (failed) throw failed.reason;
    job.processedCount = endIdx;

    if (endIdx < total) {
      storage.saveJob(job);
      if (job.animated) {
        await updateProgress(tg, job, "Собираю пак", endIdx, total);
      }
      return;
    }

    job.phase = "publish";
    storage.saveJob(job);
    await updateProgress(tg, job, "Публикую эмодзи-пак", total, total);
    return;
  }

  if (job.phase === "publish") {
    const me = await tg.getMe();
    if (!me.username) throw new Error("Bot must have a username");
    const shortName = generatePackShortName("pzl", me.username);
    const title = (job.customTitle || `Пазл ${cols}×${rows} by @${me.username}`).slice(0, 64);

    const firstBatch: InputSticker[] = job.uploadedFileIds
      .slice(0, MAX_INITIAL_STICKERS)
      .map((fid) => ({
        sticker: fid,
        format: "static",
        emoji_list: [job.fallbackEmoji],
      }));

    await tg.createNewStickerSet({
      userId: job.userId,
      name: shortName,
      title,
      stickers: firstBatch,
      stickerType: "custom_emoji",
    });

    job.shortName = shortName;
    job.packTitle = title;
    job.appendIndex = firstBatch.length;
    job.phase = job.uploadedFileIds.length > MAX_INITIAL_STICKERS ? "append" : "finalize";
    storage.saveJob(job);
    return;
  }

  if (job.phase === "append") {
    if (!job.shortName) throw new Error("Missing pack short_name");
    const endIdx = Math.min(job.uploadedFileIds.length, job.appendIndex + APPEND_BATCH);
    for (let i = job.appendIndex; i < endIdx; i++) {
      await tg.addStickerToSet({
        userId: job.userId,
        name: job.shortName,
        sticker: {
          sticker: job.uploadedFileIds[i],
          format: "static",
          emoji_list: [job.fallbackEmoji],
        },
      });
      job.appendIndex = i + 1;
      storage.saveJob(job);
    }
    if (endIdx >= job.uploadedFileIds.length) {
      job.phase = "finalize";
    }
    storage.saveJob(job);
    return;
  }

  // finalize
  if (!job.shortName || !job.packTitle) throw new Error("Missing pack metadata");
  const set = await tg.getStickerSet(job.shortName);
  const emojiIds = set.stickers
    .map((s) => s.custom_emoji_id)
    .filter((id): id is string => Boolean(id));

  const pack = storage.createPackRecord({
    userId: job.userId,
    packType: "puzzle",
    shortName: job.shortName,
    title: job.packTitle,
    itemsCount: emojiIds.length,
    gridCols: cols,
    gridRows: rows,
    emojiIds,
  });
  storage.incrementStats(job.userId, { puzzles: 1, emojis: emojiIds.length });

  if (job.progressMessageId) {
    await tg.deleteMessage(job.chatId, job.progressMessageId);
  }
  storage.deleteJob(job.id);

  const mosaicHtml = buildPuzzleHtml(emojiIds, cols, rows, job.fallbackEmoji);
  const effectId = getEffectId(job.effectKey);

  // 1. Send bubble-free seamless mosaic message
  await tg.sendMessage({
    chatId: job.chatId,
    text: mosaicHtml,
    messageEffectId: effectId,
  });

  // 2. Send control card underneath
  await tg.sendMessage({
    chatId: job.chatId,
    text: puzzleDoneCaption(pack, cols, rows),
    replyMarkup: puzzleDoneKb(pack),
  });
}

// Older queued ZIP jobs may already be waiting after a full multipart rejection.
// Reduce the next create request and add the remaining entries to that same set.
function initialCount(job: BuildJob): number {
  if (!job.retries || !job.uploadedFileIds.some(id => id.startsWith("attach://"))) return MAX_INITIAL_STICKERS;
  return job.retries === 1 ? 5 : 1;
}

async function zipAttachments(tg: TelegramClient, job: BuildJob, start: number, end: number) {
  if (!job.uploadedFileIds.slice(start, end).some(id => id.startsWith("attach://"))) return undefined;
  const attachments: Record<string, BinaryUpload> = {};
  for (let i = start; i < end; i++) {
    const id = job.uploadedFileIds[i];
    if (!id.startsWith("attach://")) continue;
    const item = source(job.queueFileIds![i]);
    const entry = (await zipEntries(tg, item.id))[item.zipIndex!];
    if (!entry) throw Error("Файл не найден в ZIP");
    attachments[id.slice("attach://".length)] = {
      bytes: entry.bytes, filename: `item_${i}.tgs`, contentType: "application/x-tgsticker",
    };
  }
  return attachments;
}

async function uploadPackItem(tg: TelegramClient, job: BuildJob, value: string, index: number) {
  const item = source(value);
  const emoji = job.kind === "emoji";
  const stem = job.kind + "_" + String(index + 1).padStart(3, "0");
  try {
    const raw = item.zipIndex === undefined
      ? await tg.downloadFile(item.id)
      : (await zipEntries(tg, item.id))[item.zipIndex]?.bytes;
    if (!raw) throw Error("Файл не найден в ZIP");
    if (item.tgs) {
      await checkTgs(raw);
      // Validate in bounded batches, then attach a single ZIP's files directly to
      // createNewStickerSet. Keep only references in SQLite between alarm slices.
      if (item.zipIndex !== undefined && !job.targetPackId && !job.replaceIds &&
          job.totalItems <= MAX_INITIAL_STICKERS &&
          job.queueFileIds!.every(value => source(value).id === item.id)) {
        return { file_id: "attach://tgs_" + index };
      }
      return await tg.uploadStickerFile(job.userId, {
        bytes: raw, filename: stem + ".tgs", contentType: "application/x-tgsticker",
      }, "animated");
    }
    if (item.video) {
      checkWebm(raw, emoji);
      return await tg.uploadStickerFile(job.userId, {
        bytes: raw, filename: stem + ".webm", contentType: "video/webm",
      }, "video");
    }
    const asset = emoji
      ? await makeCustomEmoji(raw, {
          fitMode: job.fitMode ?? "fit", sharpen: job.sharpen ?? true, stem,
        })
      : await makeSticker(raw, {
          outlinePx: job.outlinePx ?? 0, roundedCorners: Boolean(job.rounded),
          shadow: Boolean(job.shadow), squareFit: Boolean(job.squareFit), stem,
        });
    return await tg.uploadStickerFile(job.userId, {
      bytes: asset.data, filename: asset.filename, contentType: "image/" + asset.mimeExt,
    }, "static");
  } catch (error) {
    if (error instanceof TelegramApiError && error.statusCode === 429) throw error;
    throw Error((item.name || "Файл №" + (index + 1)) + ": " +
      (error instanceof Error ? error.message : String(error)));
  }
}

// Only remove excess originals after every new item is in place.
// Use stable unique IDs for comparison and fresh file IDs for Telegram calls.
async function replaceBatch(tg: TelegramClient, storage: BotStorage, job: BuildJob) {
  const name = job.shortName!;
  const old = job.replaceIds!;
  const count = job.uploadedFileIds.length;
  const limit = Math.max(old.length, count);
  // Start deletions in a fresh alarm so we can verify Telegram actually changed the prefix.
  const end = Math.min(limit, job.appendIndex + APPEND_BATCH, job.appendIndex < count ? count : limit);
  const live = await tg.getStickerSet(name);
  const expected = Math.max(old.length, Math.min(job.appendIndex, count)) - Math.max(0, job.appendIndex - count);
  if (live.stickers.length !== expected) throw Error("Состав пака изменился во время замены");
  if (job.appendIndex >= count && live.stickers.slice(0, count).some(s => old.includes(s.file_unique_id))) {
    throw Error("Telegram не заменил все позиции. Удаление оставшихся эмодзи остановлено");
  }
  for (let i = job.appendIndex; i < end; i++) {
    const index = i < count ? i : old.length - 1 - (i - count);
    const current = live.stickers[index];
    if (index < old.length && current?.file_unique_id !== old[index]) {
      throw Error("Порядок исходных эмодзи изменился");
    }
    if (i >= count) {
      await tg.deleteStickerFromSet(current.file_id);
    } else if (i >= old.length) {
      await tg.addStickerToSet({ userId: job.userId, name, sticker: packInput(job, i) });
    } else {
      await tg.replaceStickerInSet(job.userId, name, current.file_id, packInput(job, i));
    }
    job.appendIndex = i + 1;
    storage.saveJob(job);
  }
  if (end === limit) job.phase = "finalize";
  storage.saveJob(job);
}

async function appendPackItems(tg: TelegramClient, storage: BotStorage, job: BuildJob) {
  const paced = job.uploadedFileIds[job.appendIndex]?.startsWith("attach://");
  const end = Math.min(job.uploadedFileIds.length, job.appendIndex + (paced ? 1 : APPEND_BATCH));
  for (let i = job.appendIndex; i < end; i++) {
    await tg.addStickerToSet({
      userId: job.userId, name: job.shortName!, sticker: packInput(job, i),
      attachments: await zipAttachments(tg, job, i, i + 1),
    });
    job.appendIndex = i + 1;
    storage.saveJob(job);
  }
  if (end === job.uploadedFileIds.length) job.phase = "finalize";
  else if (paced) {
    job.pacing = true;
    job.resumeAt = Date.now() + 2500;
  }
  storage.saveJob(job);
  if (paced && (end % 3 === 0 || job.phase === "finalize")) {
    await updateProgress(tg, job, "Добавляю в пак", end, job.totalItems);
  }
}

async function stepEmojiJob(
  tg: TelegramClient,
  storage: BotStorage,
  job: BuildJob,
): Promise<void> {
  const fileIds = job.queueFileIds ?? [];
  const total = fileIds.length;

  if (job.phase === "prepare" || job.phase === "upload") {
    const startIdx = job.processedCount;
    const endIdx = Math.min(total, startIdx + EMOJI_UPLOAD_BATCH);

    for (let i = startIdx; i < endIdx; i++) {
      const uploaded = await uploadPackItem(tg, job, fileIds[i], i);
      job.uploadedFileIds[i] = uploaded.file_id;
      job.processedCount = i + 1;
      storage.saveJob(job);
    }

    job.processedCount = endIdx;
    if (endIdx < total) {
      job.phase = "upload";
      storage.saveJob(job);
      if (job.animated) {
        await updateProgress(tg, job, "Готовлю эмодзи", endIdx, total);
      }
      return;
    }

    job.phase = "publish";
    storage.saveJob(job);
    await updateProgress(tg, job, "Публикую эмодзи-пак", total, total);
    return;
  }

  if (job.phase === "publish") {
    const me = await tg.getMe();
    if (!me.username) throw new Error("Bot must have a username");

    if (job.replaceIds) {
      const pack = storage.getPack(job.targetPackId!, job.userId);
      if (!pack || pack.pack_type !== "emoji" || pack.short_name !== job.targetShortName)
        throw Error("Не удалось проверить владельца пака");
      const live = await tg.getStickerSet(pack.short_name);
      if (live.stickers.length !== job.replaceIds.length ||
          live.stickers.some((item, i) => item.file_unique_id !== job.replaceIds![i])) {
        throw Error("Состав пака изменился после подтверждения. Проверь пак и повтори замену");
      }
      if (new Set(job.uploadedFileIds).size !== total) throw Error("В пачке есть дубликаты");
      job.packTitle = live.title;
      job.shortName = pack.short_name;
      job.phase = "append";
      storage.saveJob(job);
      return;
    }
    if (!job.targetPackId || !job.targetShortName) {
      const shortName = generatePackShortName("emj", me.username);
      const title = (job.customTitle || `Эмодзи by @${me.username}`).slice(0, 64);
      const firstBatch: InputSticker[] = job.uploadedFileIds
        .slice(0, initialCount(job))
        .map((_, i) => packInput(job, i));

      await tg.createNewStickerSet({
        attachments: await zipAttachments(tg, job, 0, firstBatch.length),
        userId: job.userId,
        name: shortName,
        title,
        stickers: firstBatch,
        stickerType: "custom_emoji",
        needsRepainting: Boolean(job.needsRepainting),
      });

      job.shortName = shortName;
      job.packTitle = title;
      job.appendIndex = firstBatch.length;
      job.phase = job.uploadedFileIds.length > firstBatch.length ? "append" : "finalize";
    } else {
      job.shortName = job.targetShortName;
      job.packTitle = job.targetTitle ?? "Эмодзи-пак";
      job.appendIndex = 0;
      job.phase = "append";
    }
    storage.saveJob(job);
    return;
  }

  if (job.phase === "append") {
    if (!job.shortName) throw new Error("Missing pack short_name");
    if (job.replaceIds) {
      await replaceBatch(tg, storage, job);
      return;
    }
    await appendPackItems(tg, storage, job);
    return;
  }

  // finalize
  if (!job.shortName || !job.packTitle) throw new Error("Missing pack metadata");
  const set = await tg.getStickerSet(job.shortName);
  const allIds = set.stickers
    .map((s) => s.custom_emoji_id)
    .filter((id): id is string => Boolean(id));
  if (job.replaceIds && set.stickers.some(s => job.replaceIds!.includes(s.file_unique_id))) {
    throw Error("В паке остались исходные эмодзи. Проверь пачку на повторы");
  }
  if (job.replaceIds && allIds.length !== total) throw Error("Telegram вернул другое число эмодзи");
  const newIds = allIds.slice(-total);

  const createdNew = !job.targetPackId;
  let pack;
  if (createdNew) {
    pack = storage.createPackRecord({
      userId: job.userId,
      packType: "emoji",
      shortName: job.shortName,
      title: job.packTitle,
      itemsCount: allIds.length,
      emojiIds: allIds,
      needsRepainting: Boolean(job.needsRepainting),
    });
  } else {
    storage.updatePackItems(job.targetPackId!, allIds.length, allIds);
    pack = storage.getPack(job.targetPackId!, job.userId);
    if (!pack) throw new Error("Target pack not found");
  }

  storage.incrementStats(job.userId, { emojis: total });
  if (job.progressMessageId) {
    await tg.deleteMessage(job.chatId, job.progressMessageId);
  }
  storage.deleteJob(job.id);

  await tg.sendMessage({
    chatId: job.chatId,
    text: emojiDoneCaption(pack, newIds, job.fallbackEmoji, createdNew, !!job.replaceIds),
    replyMarkup: emojiDoneKb(pack),
    messageEffectId: getEffectId(job.effectKey),
  });
}

async function stepStickerJob(
  tg: TelegramClient,
  storage: BotStorage,
  job: BuildJob,
): Promise<void> {
  const fileIds = job.queueFileIds ?? [];
  const total = fileIds.length;

  if (job.phase === "prepare" || job.phase === "upload") {
    const startIdx = job.processedCount;
    const endIdx = Math.min(total, startIdx + STICKER_UPLOAD_BATCH);

    for (let i = startIdx; i < endIdx; i++) {
      const uploaded = await uploadPackItem(tg, job, fileIds[i], i);
      job.uploadedFileIds[i] = uploaded.file_id;
      job.processedCount = i + 1;
      storage.saveJob(job);
    }

    job.processedCount = endIdx;
    if (endIdx < total) {
      job.phase = "upload";
      storage.saveJob(job);
      if (job.animated) {
        await updateProgress(tg, job, "Готовлю стикеры", endIdx, total);
      }
      return;
    }

    job.phase = "publish";
    storage.saveJob(job);
    await updateProgress(tg, job, "Публикую стикерпак", total, total);
    return;
  }

  if (job.phase === "publish") {
    const me = await tg.getMe();
    if (!me.username) throw new Error("Bot must have a username");

    if (!job.targetPackId || !job.targetShortName) {
      const shortName = generatePackShortName("stk", me.username);
      const title = (job.customTitle || `Стикеры by @${me.username}`).slice(0, 64);
      const firstBatch: InputSticker[] = job.uploadedFileIds
        .slice(0, initialCount(job))
        .map((_, i) => packInput(job, i));

      await tg.createNewStickerSet({
        attachments: await zipAttachments(tg, job, 0, firstBatch.length),
        userId: job.userId,
        name: shortName,
        title,
        stickers: firstBatch,
        stickerType: "regular",
      });

      job.shortName = shortName;
      job.packTitle = title;
      job.appendIndex = firstBatch.length;
      job.phase = job.uploadedFileIds.length > firstBatch.length ? "append" : "finalize";
    } else {
      job.shortName = job.targetShortName;
      job.packTitle = job.targetTitle ?? "Стикерпак";
      job.appendIndex = 0;
      job.phase = "append";
    }
    storage.saveJob(job);
    return;
  }

  if (job.phase === "append") {
    if (!job.shortName) throw new Error("Missing pack short_name");
    await appendPackItems(tg, storage, job);
    return;
  }

  // finalize
  if (!job.shortName || !job.packTitle) throw new Error("Missing pack metadata");
  const set = await tg.getStickerSet(job.shortName);
  const allFileIds = set.stickers.map((s) => s.file_id);
  const newFileIds = allFileIds.slice(-total);

  const createdNew = !job.targetPackId;
  let pack;
  if (createdNew) {
    pack = storage.createPackRecord({
      userId: job.userId,
      packType: "sticker",
      shortName: job.shortName,
      title: job.packTitle,
      itemsCount: allFileIds.length,
      emojiIds: allFileIds,
    });
  } else {
    storage.updatePackItems(job.targetPackId!, allFileIds.length, allFileIds);
    pack = storage.getPack(job.targetPackId!, job.userId);
    if (!pack) throw new Error("Target pack not found");
  }

  storage.incrementStats(job.userId, { stickers: total });
  if (job.progressMessageId) {
    await tg.deleteMessage(job.chatId, job.progressMessageId);
  }
  storage.deleteJob(job.id);

  // Send first newly created sticker as a live preview
  if (newFileIds.length > 0) {
    try {
      await tg.sendSticker({
        chatId: job.chatId,
        sticker: newFileIds[0],
        messageEffectId: getEffectId(job.effectKey),
      });
    } catch {
      // ignore preview failure
    }
  }

  await tg.sendMessage({
    chatId: job.chatId,
    text: stickerDoneCaption(pack, total, createdNew),
    replyMarkup: stickerDoneKb(pack),
  });
}

function isBlockedDeliveryError(err: unknown): boolean {
  if (!(err instanceof TelegramApiError)) return false;
  if (err.statusCode === 403) return true;
  const d = err.description.toLowerCase();
  return (
    d.includes("bot was blocked") ||
    d.includes("user is deactivated") ||
    d.includes("chat not found") ||
    d.includes("can't initiate conversation") ||
    d.includes("forbidden")
  );
}

async function stepBroadcastJob(
  tg: TelegramClient,
  storage: BotStorage,
  job: BuildJob,
): Promise<void> {
  const fromChatId = job.broadcastFromChatId ?? job.chatId;
  const messageId = job.broadcastMessageId;
  if (!messageId) {
    storage.deleteJob(job.id);
    return;
  }

  const cursor = job.broadcastCursorUserId ?? 0;
  const batch = storage.listUserIdsAfter(cursor, BROADCAST_BATCH_SIZE);
  const total = Math.max(1, job.broadcastTotal ?? job.totalItems ?? 1);
  let sent = job.broadcastSent ?? 0;
  let blocked = job.broadcastBlocked ?? 0;
  let failed = job.broadcastFailed ?? 0;

  const replyMarkup: InlineKeyboardMarkup | undefined =
    job.broadcastButtonText && job.broadcastButtonUrl
      ? {
          inline_keyboard: [[{ text: job.broadcastButtonText, url: job.broadcastButtonUrl }]],
        }
      : undefined;

  if (batch.length === 0) {
    storage.deleteJob(job.id);
    const doneText = [
      `${E.CONFETTI.html()} <b>Рассылка завершена!</b>`,
      "",
      `<blockquote>${E.CHECK.html()} Доставлено: <b>${sent}</b>`,
      `${E.CROSS.html()} Заблокировали / удалены: <b>${blocked}</b>`,
      `${E.WARNING.html()} Ошибок отправки: <b>${failed}</b>`,
      `${E.STATS.html()} Обработано: <b>${sent + blocked + failed}</b> из <b>${total}</b></blockquote>`,
    ].join("\n");
    const doneKb: InlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: "В админ-панель", callback_data: "adm:home", style: "primary" }],
      ],
    };
    if (job.progressMessageId) {
      try {
        await tg.editMessageText({
          chatId: job.chatId,
          messageId: job.progressMessageId,
          text: doneText,
          replyMarkup: doneKb,
        });
        return;
      } catch {
        // Fall through to sendMessage
      }
    }
    await tg.sendMessage({ chatId: job.chatId, text: doneText, replyMarkup: doneKb });
    return;
  }

  // Send in gentle 5-way sub-chunks to stay below Cloudflare Workers 6-connection cap & Telegram 30/s limit
  for (let i = 0; i < batch.length; i += 5) {
    const chunk = batch.slice(i, i + 5);
    const results = await Promise.allSettled(
      chunk.map((targetUserId) =>
        tg.copyMessage({
          chatId: targetUserId,
          fromChatId,
          messageId,
          replyMarkup,
        }),
      ),
    );
    for (const r of results) {
      if (r.status === "fulfilled") {
        sent++;
      } else if (isBlockedDeliveryError(r.reason)) {
        blocked++;
      } else {
        failed++;
      }
    }
  }

  job.broadcastCursorUserId = batch[batch.length - 1];
  job.broadcastSent = sent;
  job.broadcastBlocked = blocked;
  job.broadcastFailed = failed;
  job.processedCount = sent + blocked + failed;

  const hasMoreUsers = storage.listUserIdsAfter(job.broadcastCursorUserId, 1).length > 0;
  if (!hasMoreUsers) {
    storage.deleteJob(job.id);
    const doneText = [
      `${E.CONFETTI.html()} <b>Рассылка завершена!</b>`,
      "",
      `<blockquote>${E.CHECK.html()} Доставлено: <b>${sent}</b>`,
      `${E.CROSS.html()} Заблокировали / удалены: <b>${blocked}</b>`,
      `${E.WARNING.html()} Ошибок отправки: <b>${failed}</b>`,
      `${E.STATS.html()} Обработано: <b>${sent + blocked + failed}</b> из <b>${Math.max(total, sent + blocked + failed)}</b></blockquote>`,
    ].join("\n");
    const doneKb: InlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: "В админ-панель", callback_data: "adm:home", style: "primary" }],
      ],
    };
    if (job.progressMessageId) {
      try {
        await tg.editMessageText({
          chatId: job.chatId,
          messageId: job.progressMessageId,
          text: doneText,
          replyMarkup: doneKb,
        });
        return;
      } catch {
        // Fall through to sendMessage
      }
    }
    await tg.sendMessage({ chatId: job.chatId, text: doneText, replyMarkup: doneKb });
    return;
  }

  storage.saveJob(job);

  if (job.progressMessageId) {
    const processed = sent + blocked + failed;
    const pct = Math.min(100, Math.round((processed * 100) / Math.max(total, processed)));
    const bar = renderProgressBar(processed, Math.max(total, processed), 10);
    const spinner = (processed % 2 === 0 ? E.LOADING : E.LOADING_ALT).html();
    const text = [
      `${spinner} <b>Идёт рассылка...</b> ${processed}/${Math.max(total, processed)}`,
      `<code>${bar}</code> ${pct}%`,
      "",
      `<blockquote>${E.CHECK.html()} Доставлено: <b>${sent}</b>  •  ${E.CROSS.html()} Блок: <b>${blocked}</b>  •  ${E.WARNING.html()} Ошибки: <b>${failed}</b></blockquote>`,
    ].join("\n");
    const stopKb: InlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: "Остановить рассылку", callback_data: "adm:bcast:stop", style: "danger" }],
      ],
    };
    try {
      await tg.editMessageText({
        chatId: job.chatId,
        messageId: job.progressMessageId,
        text,
        replyMarkup: stopKb,
      });
    } catch {
      // ignore transient edit error
    }
  }
}
