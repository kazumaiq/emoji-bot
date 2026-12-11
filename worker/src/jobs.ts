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
import type { TelegramClient } from "./telegram.ts";
import {
  buildPuzzleHtml,
  emojiDoneCaption,
  escapeHtml,
  puzzleDoneCaption,
  renderProgressBar,
  stickerDoneCaption,
} from "./texts.ts";
import { normalizeSeamMode, type BuildJob, type InputSticker, type RgbaImage } from "./types.ts";

export const MAX_INITIAL_STICKERS = 50;
export const MAX_EMOJI_PACK_ITEMS = 200;
export const MAX_STICKER_PACK_ITEMS = 120;

const PUZZLE_UPLOAD_BATCH = 6; // 6 concurrent connections = exact Cloudflare Workers connection cap
const EMOJI_UPLOAD_BATCH = 3;
const STICKER_UPLOAD_BATCH = 2;
const APPEND_BATCH = 8;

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

/** Execute one bounded alarm slice for the next queued job. Returns true if more work remains. */
export async function processNextJobStep(
  tg: TelegramClient,
  storage: BotStorage,
): Promise<boolean> {
  const job = storage.getNextJob();
  if (!job) return false;

  try {
    if (job.kind === "puzzle") {
      await stepPuzzleJob(tg, storage, job);
    } else if (job.kind === "emoji") {
      await stepEmojiJob(tg, storage, job);
    } else {
      await stepStickerJob(tg, storage, job);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Job ${job.id} (${job.kind}/${job.phase}) failed:`, err);
    await failJob(
      tg,
      storage,
      job,
      `Не удалось завершить сборку: <code>${escapeHtml(msg)}</code>\nПопробуй повторить или уменьшить размер.`,
    );
  }

  return storage.getNextJob() !== null;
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
    const uploaded = await Promise.all(
      indices.map(async (tileIdx) => {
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

    job.uploadedFileIds.push(...uploaded);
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
    }
    job.appendIndex = endIdx;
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
      const raw = await tg.downloadFile(fileIds[i]);
      const asset = await makeCustomEmoji(raw, {
        fitMode: job.fitMode ?? "fit",
        sharpen: job.sharpen ?? true,
        stem: `emoji_${String(i + 1).padStart(3, "0")}`,
      });
      const uploaded = await tg.uploadStickerFile(
        job.userId,
        {
          bytes: asset.data,
          filename: asset.filename,
          contentType: asset.mimeExt === "png" ? "image/png" : "image/webp",
        },
        "static",
      );
      job.uploadedFileIds.push(uploaded.file_id);
    }

    job.processedCount = endIdx;
    if (endIdx < total) {
      job.phase = "upload";
      storage.saveJob(job);
      if (job.animated) {
        await updateProgress(tg, job, "Загружаю эмодзи", endIdx, total);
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

    if (!job.targetPackId || !job.targetShortName) {
      const shortName = generatePackShortName("emj", me.username);
      const title = (job.customTitle || `Эмодзи by @${me.username}`).slice(0, 64);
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
        needsRepainting: Boolean(job.needsRepainting),
      });

      job.shortName = shortName;
      job.packTitle = title;
      job.appendIndex = firstBatch.length;
      job.phase = job.uploadedFileIds.length > MAX_INITIAL_STICKERS ? "append" : "finalize";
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
    }
    job.appendIndex = endIdx;
    if (endIdx >= job.uploadedFileIds.length) {
      job.phase = "finalize";
    }
    storage.saveJob(job);
    return;
  }

  // finalize
  if (!job.shortName || !job.packTitle) throw new Error("Missing pack metadata");
  const set = await tg.getStickerSet(job.shortName);
  const allIds = set.stickers
    .map((s) => s.custom_emoji_id)
    .filter((id): id is string => Boolean(id));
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
    text: emojiDoneCaption(pack, newIds, job.fallbackEmoji, createdNew),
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
      const raw = await tg.downloadFile(fileIds[i]);
      const asset = await makeSticker(raw, {
        outlinePx: job.outlinePx ?? 0,
        roundedCorners: Boolean(job.rounded),
        shadow: Boolean(job.shadow),
        squareFit: Boolean(job.squareFit),
        stem: `sticker_${String(i + 1).padStart(3, "0")}`,
      });
      const uploaded = await tg.uploadStickerFile(
        job.userId,
        {
          bytes: asset.data,
          filename: asset.filename,
          contentType: asset.mimeExt === "png" ? "image/png" : "image/webp",
        },
        "static",
      );
      job.uploadedFileIds.push(uploaded.file_id);
    }

    job.processedCount = endIdx;
    if (endIdx < total) {
      job.phase = "upload";
      storage.saveJob(job);
      if (job.animated) {
        await updateProgress(tg, job, "Загружаю стикеры", endIdx, total);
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
        stickerType: "regular",
      });

      job.shortName = shortName;
      job.packTitle = title;
      job.appendIndex = firstBatch.length;
      job.phase = job.uploadedFileIds.length > MAX_INITIAL_STICKERS ? "append" : "finalize";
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
    }
    job.appendIndex = endIdx;
    if (endIdx >= job.uploadedFileIds.length) {
      job.phase = "finalize";
    }
    storage.saveJob(job);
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
    });
  } else {
    storage.updatePackItems(job.targetPackId!, allFileIds.length);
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
