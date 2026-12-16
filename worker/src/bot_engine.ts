import { isZip, MAX_ZIP_BYTES, zipEntries } from "./tgs_zip.ts";
import { isTgs, MAX_TGS_BYTES } from "./tgs.ts";
import { isWebm, ordered, packSource, source } from "./pack_media.ts";
/** Complete Telegram Emoji, Sticker & Seamless Puzzle Studio update handler engine. */

import { E, EFFECTS, getEffectId, nextEffectKey } from "./emojis.ts";
import {
  decodeImage,
  inspectImageHeader,
  makeCustomEmoji,
  parseGridText,
  recommendGrid,
  renderPuzzlePreview,
  renderPuzzlePreviewFromRgba,
  trimTransparentBorders,
} from "./image_engine.ts";
import { buildStatus, MAX_EMOJI_PACK_ITEMS, MAX_STICKER_PACK_ITEMS } from "./jobs.ts";
import {
  adminBroadcastConfirmKb,
  adminHomeKb,
  adminSponsorsKb,
  backToMenuKb,
  bannerStudioKb,
  emojiStudioKb,
  groupRedirectKb,
  mainMenuKb,
  packChooserKb,
  packDeleteConfirmKb,
  packDetailKb,
  packEditorKb,
  packItemDetailKb,
  packsListKb,
  packThumbPromptKb,
  puzzleConfigKb,
  quickAlbumKb,
  quickImageKb,
  settingsKb,
  stickerStudioKb,
  subscriptionGateKb,
} from "./keyboards.ts";
import type { BannerNav } from "./media_nav.ts";
import type { BotStorage } from "./storage.ts";
import { TelegramApiError, type TelegramClient } from "./telegram.ts";
import {
  normalizeBannerStyle,
  recommendBannerGrid,
  renderTextBannerCanvas,
  renderTextBannerPreview,
  type BannerStyleKey,
} from "./text_banner.ts";
import {
  adminAddSponsorPromptCaption,
  adminBroadcastConfirmCaption,
  adminBroadcastPromptCaption,
  adminHomeCaption,
  adminSponsorsCaption,
  bannerPromptCaption,
  bannerStudioCaption,
  buildPuzzleCopySnippet,
  buildPuzzleHtml,
  emojiStudioCaption,
  escapeHtml,
  infoCaption,
  mainMenuCaption,
  packDetailCaption,
  packEditorCaption,
  packItemDetailCaption,
  packsListCaption,
  packThumbPromptCaption,
  puzzleConfigCaption,
  puzzleCustomGridPrompt,
  quickAlbumCaption,
  quickImageCaption,
  settingsCaption,
  stickerStudioCaption,
  subscriptionGateCaption,
  uploadPromptCaption,
} from "./texts.ts";
import {
  nextSeamMode,
  normalizeSeamMode,
  packUrl,
  type BannerName,
  type BuildJob,
  type ChannelCheckStatus,
  type FitMode,
  type ImageInfo,
  type InlineQueryResult,
  type InlineQueryResultCachedSticker,
  type PackType,
  type RequiredChannel,
  type SeamMode,
  type TgCallbackQuery,
  type TgChatMember,
  type TgInlineQuery,
  type TgMessage,
  type TgUpdate,
} from "./types.ts";

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg", ".svg"]);
const OUTLINE_CYCLE = [0, 10, 16];
const PAGE_SIZE = 6;
const EDITOR_PAGE_SIZE = 8;
const SUB_CACHE_TTL_MS = 5 * 60 * 1000;
const ALBUM_DEBOUNCE_MS = 1800;

export const DEFAULT_REQUIRED_CHANNELS: readonly RequiredChannel[] = [
  {
    chatId: "@kazumaiqq",
    title: "Канал разработчика",
    url: "https://t.me/kazumaiqq",
  },
  {
    chatId: "@cxrnermusic",
    title: "Канал спонсора",
    url: "https://t.me/cxrnermusic",
  },
];

export function isChatMemberSubscribed(member: TgChatMember | null | undefined): boolean {
  if (!member) return false;
  const status = member.status;
  if (status === "creator" || status === "administrator" || status === "member") {
    return true;
  }
  if (status === "restricted") {
    return member.is_member === true;
  }
  return false;
}

export function parseRequiredChannels(raw?: string): RequiredChannel[] {
  if (raw === undefined || raw.trim() === "") {
    return [...DEFAULT_REQUIRED_CHANNELS];
  }
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "off" || trimmed.toLowerCase() === "none") {
    return [];
  }
  const result: RequiredChannel[] = [];
  for (const entry of trimmed.split(/[\n,;]+/)) {
    const part = entry.trim();
    if (!part) continue;
    const segments = part.split("|").map((s) => s.trim());
    let chatId = segments[0] ?? "";
    if (!chatId) continue;
    const linkMatch = chatId.match(/^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/?$/i);
    if (linkMatch) {
      chatId = `@${linkMatch[1]}`;
    } else if (!chatId.startsWith("@") && !/^-?\d+$/.test(chatId)) {
      chatId = `@${chatId}`;
    }
    const username = chatId.startsWith("@") ? chatId.slice(1) : "";
    const title = segments[1] || (username ? `@${username}` : chatId);
    const url = segments[2] || (username ? `https://t.me/${username}` : "");
    if (!url) continue;
    result.push({ chatId, title, url });
  }
  return result;
}

export const BOT_COMMANDS = [
  { command: "start", description: "Главное меню студии" },
  { command: "puzzle", description: "Сделать бесшовный пазл" },
  { command: "banner", description: "Текстовый эмодзи-баннер" },
  { command: "emoji", description: "Создать премиум эмодзи-пак" },
  { command: "sticker", description: "Создать стикерпак 512 px" },
  { command: "status", description: "Статус сборки и проверка очереди" },
  { command: "packs", description: "Мои паки и пазлы" },
  { command: "settings", description: "Эффекты, анимации и качество" },
  { command: "help", description: "О боте и советы по качеству" },
];

export type ScheduleAlarmFn = (delayMs?: number) => Promise<void>;

function extractEmojiTag(text: string, fallback = "✨"): string {
  const cleaned = text.trim();
  if (!cleaned) return fallback;
  if (/^[\x00-\x7F]+$/.test(cleaned)) return fallback;
  const token = cleaned.split(/\s+/)[0];
  return token ? Array.from(token).slice(0, 8).join("") : fallback;
}

function getFileExtension(filename?: string): string {
  if (!filename) return "";
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

interface ExtractedImage {
  fileId: string;
  rawBytes?: Uint8Array;
  info?: ImageInfo;
  error?: string;
}

export class BotEngine {
  constructor(
    private readonly tg: TelegramClient,
    private readonly storage: BotStorage,
    private readonly bannerNav: BannerNav,
    private readonly brandName: string,
    private readonly scheduleAlarm: ScheduleAlarmFn,
    private readonly adminIds: ReadonlySet<number> = new Set(),
    private readonly requiredChannels: readonly RequiredChannel[] = DEFAULT_REQUIRED_CHANNELS,
  ) {}

  async handleUpdate(update: TgUpdate): Promise<void> {
    if (!this.storage.markUpdateSeen(update.update_id)) {
      return;
    }

    try {
      if (update.inline_query) {
        await this.onInlineQuery(update.inline_query);
      } else if (update.callback_query) {
        await this.onCallbackQuery(update.callback_query);
      } else if (update.message) {
        await this.onMessage(update.message);
      }
    } catch (err) {
      console.error("Error handling update", update.update_id, err);
      const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
      if (update.callback_query) {
        await this.tg.answerCallbackQuery(update.callback_query.id, "Произошла ошибка", false);
      }
      if (chatId) {
        const msg = err instanceof Error ? err.message : String(err);
        try {
          await this.tg.sendMessage({
            chatId,
            text: `<blockquote>${E.WARNING.html()} Произошла ошибка: <code>${escapeHtml(msg.slice(0, 300))}</code></blockquote>`,
            replyMarkup: backToMenuKb(),
          });
        } catch {
          // ignore secondary failure
        }
      }
    }
  }

  /** Flush any debounced media_group albums whose window expired. Returns next future flushAt or null. */
  async flushDueAlbums(nowMs = Date.now()): Promise<number | null> {
    const due = this.storage.popDuePendingAlbums(nowMs);
    for (const album of due) {
      try {
        if (album.kind === "replace_panel") {
          await this.replacePanel(album.userId);
        } else if (album.kind === "emoji_panel") {
          const fsm = this.storage.getFsm(album.userId);
          if (fsm.state !== "emoji:collecting") continue;
          const mid =
            album.panelMessageId ??
            (typeof fsm.data.panel_message_id === "number" ? fsm.data.panel_message_id : null);
          if (mid) {
            await this.refreshEmojiPanel(album.chatId, mid, album.userId);
          } else {
            const queued = this.storage.countQueue("emj", album.userId);
            const isExisting =
              fsm.data.target_pack_id !== null && fsm.data.target_pack_id !== undefined;
            const panel = await this.bannerNav.sendScreen(
              album.chatId,
              "emoji",
              emojiStudioCaption({
                targetTitle:
                  typeof fsm.data.target_title === "string" ? fsm.data.target_title : null,
                queuedCount: queued,
                fitMode: fsm.data.fit_mode === "cover" ? "cover" : "fit",
                needsRepainting: Boolean(fsm.data.needs_repainting),
                sharpen: fsm.data.sharpen !== false,
                fallbackEmoji: String(fsm.data.fallback_emoji ?? "✨"),
                manualTag: fsm.data.manual_tag === true,
                customTitle:
                  typeof fsm.data.custom_title === "string" ? fsm.data.custom_title : null,
                isExistingPack: isExisting,
              }),
              emojiStudioKb({
                queuedCount: queued,
                fitMode: fsm.data.fit_mode === "cover" ? "cover" : "fit",
                needsRepainting: Boolean(fsm.data.needs_repainting),
                sharpen: fsm.data.sharpen !== false,
                isExistingPack: isExisting,
              }),
            );
            this.storage.updateFsmData(album.userId, { panel_message_id: panel.message_id });
          }
        } else if (album.kind === "sticker_panel") {
          const fsm = this.storage.getFsm(album.userId);
          if (fsm.state !== "sticker:collecting") continue;
          const mid =
            album.panelMessageId ??
            (typeof fsm.data.panel_message_id === "number" ? fsm.data.panel_message_id : null);
          if (mid) {
            await this.refreshStickerPanel(album.chatId, mid, album.userId);
          } else {
            const queued = this.storage.countQueue("stk", album.userId);
            const isExisting =
              fsm.data.target_pack_id !== null && fsm.data.target_pack_id !== undefined;
            const panel = await this.bannerNav.sendScreen(
              album.chatId,
              "sticker",
              stickerStudioCaption({
                targetTitle:
                  typeof fsm.data.target_title === "string" ? fsm.data.target_title : null,
                queuedCount: queued,
                outlinePx: Number(fsm.data.outline_px ?? 0),
                rounded: Boolean(fsm.data.rounded),
                shadow: Boolean(fsm.data.shadow),
                squareFit: Boolean(fsm.data.square_fit),
                fallbackEmoji: String(fsm.data.fallback_emoji ?? "🎨"),
                manualTag: fsm.data.manual_tag === true,
                customTitle:
                  typeof fsm.data.custom_title === "string" ? fsm.data.custom_title : null,
              }),
              stickerStudioKb({
                queuedCount: queued,
                outlinePx: Number(fsm.data.outline_px ?? 0),
                rounded: Boolean(fsm.data.rounded),
                shadow: Boolean(fsm.data.shadow),
                squareFit: Boolean(fsm.data.square_fit),
                isExistingPack: isExisting,
              }),
            );
            this.storage.updateFsmData(album.userId, { panel_message_id: panel.message_id });
          }
        } else if (album.kind === "quick_album") {
          if (album.fileIds.length === 0) continue;
          const fallbackInfo: ImageInfo = album.firstInfo ?? {
            width: 512,
            height: 512,
            hasAlpha: true,
            sourceFormat: "IMAGE",
          };
          const files = ordered(album.fileIds);
          const token = crypto.randomUUID().slice(0, 8);
          this.storage.setMeta(
            `quick:${album.userId}`,
            JSON.stringify({ fileId: files[0], fileIds: files, info: fallbackInfo, token }),
          );
          const items = files.map(source);
          const video = items.some(item => item.video);
          const tgs = items.some(item => item.tgs);
          await this.tg.sendMessage({
            chatId: album.chatId,
            text: quickAlbumCaption(files.length, video, tgs),
            replyMarkup: quickAlbumKb(files.length, token, !items[0].video && !items[0].tgs, tgs),
          });
        }
      } catch (err) {
        console.error("Error flushing pending album for user", album.userId, err);
      }
    }
    return this.storage.getNextPendingAlbumFlushAt();
  }

  // --- Image extraction & validation ---

  private async extractImageFromMessage(
    message: TgMessage,
    needDownload: boolean,
  ): Promise<ExtractedImage> {
    let fileId: string | null = null;
    let fileSize: number | undefined;
    let hintInfo: ImageInfo | undefined;

    if (isTgs(message)) {
      const file = message.document ?? message.sticker!;
      if (needDownload) return { fileId: "", error: "Для пазла или обложки нужна статичная картинка." };
      if ((file.file_size ?? 0) > MAX_TGS_BYTES) {
        return { fileId: "", error: "TGS больше 64 КБ. Уменьши размер и отправь снова." };
      }
      return { fileId: packSource(message, file.file_id) };
    }
    if (isWebm(message)) {
      const video = message.document ?? message.video ?? message.sticker!;
      if (needDownload) return { fileId: "", error: "Для пазла или обложки нужна картинка." };
      if ((video.file_size ?? 0) > 256 * 1024) {
        return { fileId: "", error: "WebM больше 256 КБ. Уменьши размер и отправь снова." };
      }
      return { fileId: packSource(message, video.file_id) };
    }
    if (message.document) {
      const doc = message.document;
      const mime = (doc.mime_type ?? "").toLowerCase();
      const ext = getFileExtension(doc.file_name);
      if (!["image/png", "image/webp", "image/jpeg", "image/svg+xml"].includes(mime) && !ALLOWED_EXTS.has(ext)) {
        return {
          fileId: "",
          error: "Поддерживаются TGS, WebM VP9, PNG, WebP, JPG и SVG.",
        };
      }
      fileId = doc.file_id;
      fileSize = doc.file_size;
    } else if (message.photo && message.photo.length > 0) {
      const largest = message.photo.reduce((best, cur) =>
        cur.width * cur.height > best.width * best.height ? cur : best,
      );
      fileId = largest.file_id;
      fileSize = largest.file_size;
      hintInfo = {
        width: largest.width,
        height: largest.height,
        hasAlpha: false,
        sourceFormat: "JPEG",
      };
    } else if (message.sticker) {
      const st = message.sticker;
      fileId = st.file_id;
      fileSize = st.file_size;
      hintInfo = {
        width: st.width,
        height: st.height,
        hasAlpha: true,
        sourceFormat: "WEBP",
      };
    } else {
      return {
        fileId: "",
        error: "Отправь картинку: <b>PNG файлом</b>, <b>фото</b> или <b>обычный стикер</b>.",
      };
    }

    if (fileSize && fileSize > MAX_DOWNLOAD_BYTES) {
      return {
        fileId: "",
        error:
          "Файл больше 20 МБ — Telegram Bot API не позволяет скачать его. Уменьши размер файла и отправь снова.",
      };
    }

    if (!needDownload) {
      return { fileId: packSource(message, fileId), info: hintInfo };
    }

    let raw: Uint8Array;
    try {
      raw = await this.tg.downloadFile(fileId);
    } catch (err) {
      return {
        fileId: "",
        error: `Не удалось скачать файл из Telegram: <code>${escapeHtml(String(err))}</code>`,
      };
    }

    if (raw.byteLength === 0) {
      return { fileId: "", error: "Получен пустой файл. Попробуй отправить изображение ещё раз." };
    }

    const headerInfo = inspectImageHeader(raw);
    if (headerInfo) {
      return { fileId, rawBytes: raw, info: headerInfo };
    }

    try {
      const decoded = await decodeImage(raw);
      return { fileId, rawBytes: raw, info: decoded.info };
    } catch {
      return {
        fileId: "",
        error:
          "Не удалось прочитать изображение. Попробуй сохранить его как <b>PNG</b>, <b>WebP</b> или <b>JPG</b> и отправить снова.",
      };
    }
  }

  // --- Mandatory Channel Subscription Gate (Dynamic Sponsors / ОП) ---

  private getEffectiveRequiredChannels(): {
    enabled: boolean;
    channels: RequiredChannel[];
    isCustom: boolean;
  } {
    return this.storage.getDynamicRequiredChannels(this.requiredChannels);
  }

  private channelsSignature(enabled: boolean, channels: readonly RequiredChannel[]): string {
    return `${enabled ? "1" : "0"}|${channels.map((c) => c.chatId.toLowerCase()).join(",")}`;
  }

  private async checkUserSubscriptions(
    userId: number,
    forceFresh = false,
  ): Promise<{ allSubscribed: boolean; statuses: ChannelCheckStatus[] }> {
    const { enabled, channels } = this.getEffectiveRequiredChannels();
    if (!enabled || channels.length === 0) {
      return { allSubscribed: true, statuses: [] };
    }

    const cacheKey = `sub_ok:${userId}`;
    const sig = this.channelsSignature(enabled, channels);

    if (!forceFresh) {
      const cached = this.storage.getMeta(cacheKey);
      if (cached) {
        const sepIdx = cached.indexOf("|");
        if (sepIdx > 0) {
          const ts = Number.parseInt(cached.slice(0, sepIdx), 10);
          const cachedSig = cached.slice(sepIdx + 1);
          if (cachedSig === sig && Number.isFinite(ts) && Date.now() - ts < SUB_CACHE_TTL_MS) {
            return {
              allSubscribed: true,
              statuses: channels.map((channel) => ({ channel, subscribed: true })),
            };
          }
        }
      }
    }

    const statuses: ChannelCheckStatus[] = await Promise.all(
      channels.map(async (channel) => {
        try {
          const member = await this.tg.getChatMember(channel.chatId, userId);
          return { channel, subscribed: isChatMemberSubscribed(member) };
        } catch (err) {
          const msg = err instanceof TelegramApiError ? err.description : String(err);
          console.warn("getChatMember failed for", channel.chatId, msg);
          return { channel, subscribed: false, error: msg };
        }
      }),
    );

    const allSubscribed = statuses.every((s) => s.subscribed);
    if (allSubscribed) {
      this.storage.setMeta(cacheKey, `${Date.now()}|${sig}`);
    } else {
      this.storage.deleteMeta(cacheKey);
    }

    return { allSubscribed, statuses };
  }

  // --- Inline Mode (@botname in any chat or channel) ---

  private async onInlineQuery(iq: TgInlineQuery): Promise<void> {
    const uid = iq.from.id;
    const sub = await this.checkUserSubscriptions(uid, false);
    if (!sub.allSubscribed) {
      await this.tg.answerInlineQuery({
        inlineQueryId: iq.id,
        results: [],
        cacheTime: 5,
        isPersonal: true,
        button: {
          text: "Подпишись на каналы в боте",
          start_parameter: "inline_sub",
        },
      });
      return;
    }

    const rawQuery = iq.query.trim();
    const query = rawQuery.toLowerCase().replaceAll("×", "x");

    // Mode A: Real 512px Stickers Picker (`@bot стикеры`, `@bot стикеры <id|name>`, `@bot stickers`, `@bot stk`)
    // Telegram never strips real stickers in InlineQueryResultCachedSticker, so users can fire them into ANY chat!
    const stickerCmdMatch = query.match(/^(?:стикер(?:ы|пак)?|stickers?|stk)(?:\s+(.*))?$/i);
    if (stickerCmdMatch) {
      const subFilter = (stickerCmdMatch[1] ?? "").trim();
      const stickerPacks = this.storage.listPacks(uid, { packType: "sticker", limit: 20 });

      let selectedPacks = stickerPacks;
      if (subFilter) {
        if (/^\d+$/.test(subFilter)) {
          const targetId = Number(subFilter);
          const byId = stickerPacks.filter((p) => p.id === targetId);
          selectedPacks =
            byId.length > 0
              ? byId
              : stickerPacks.filter(
                  (p) =>
                    p.title.toLowerCase().includes(subFilter) ||
                    p.short_name.toLowerCase().includes(subFilter),
                );
        } else {
          selectedPacks = stickerPacks.filter(
            (p) =>
              p.title.toLowerCase().includes(subFilter) ||
              p.short_name.toLowerCase().includes(subFilter),
          );
        }
      }

      const stickerResults: InlineQueryResultCachedSticker[] = [];
      const seenFileIds = new Set<string>();
      let hydratedSets = 0;

      for (const pack of selectedPacks) {
        if (stickerResults.length >= 30) break;
        let fileIds = pack.emoji_ids;
        if (fileIds.length === 0 && hydratedSets < 4) {
          hydratedSets++;
          try {
            const set = await this.tg.getStickerSet(pack.short_name);
            fileIds = set.stickers.map((s) => s.file_id).filter(Boolean);
            this.storage.updatePackItems(pack.id, fileIds.length, fileIds);
          } catch {
            fileIds = [];
          }
        }
        for (let idx = 0; idx < fileIds.length && stickerResults.length < 30; idx++) {
          const fileId = fileIds[idx];
          if (!fileId || seenFileIds.has(fileId)) continue;
          seenFileIds.add(fileId);
          stickerResults.push({
            type: "sticker",
            id: `cstk_${pack.id}_${idx}`,
            sticker_file_id: fileId,
          });
        }
      }

      await this.tg.answerInlineQuery({
        inlineQueryId: iq.id,
        results: stickerResults,
        cacheTime: 5,
        isPersonal: true,
        button: {
          text:
            stickerResults.length > 0
              ? "Создать новый стикерпак"
              : "Создать свой первый стикерпак",
          start_parameter: "inline_new",
        },
      });
      return;
    }

    // Mode B: Clean Pack Share Cards (native Telegram addemoji/addstickers preview + 1-tap install button).
    // IMPORTANT: Per Telegram Bot API 9.4, custom_emoji (<tg-emoji>) and button icon_custom_emoji_id
    // are stripped in answerInlineQuery for all non-Fragment bots (collapsing to plain 🧩🧩🧩🧩).
    // Using clean Unicode + bare t.me/addemoji/... URL with link preview ENABLED renders Telegram's
    // native interactive pack card with real emoji previews and an install button!
    const allPacks = this.storage.listPacks(uid, { limit: 50 });
    const filtered = allPacks.filter((pack) => {
      if (pack.items_count <= 0) return false;
      if (!query) return true;
      const grid = `${pack.grid_cols}x${pack.grid_rows}`;
      const kindKeywords =
        pack.pack_type === "puzzle"
          ? pack.title.toLowerCase().startsWith("баннер:")
            ? "баннер текст пазл"
            : "пазл мозаика"
          : pack.pack_type === "emoji"
            ? "эмодзи emoji"
            : "стикер стикерпак sticker";
      return (
        pack.title.toLowerCase().replaceAll("×", "x").includes(query) ||
        pack.short_name.toLowerCase().includes(query) ||
        grid.includes(query) ||
        kindKeywords.includes(query)
      );
    });

    const results: InlineQueryResult[] = [];
    for (const pack of filtered.slice(0, 25)) {
      const url = packUrl(pack);
      if (pack.pack_type === "puzzle" && pack.grid_cols > 0 && pack.grid_rows > 0) {
        const isBanner = pack.title.toLowerCase().startsWith("баннер:");
        const icon = isBanner ? "🔤" : "🧩";
        const kindLabel = isBanner ? "Эмодзи-баннер" : "Бесшовный пазл";
        results.push({
          type: "article",
          id: `pzl_${pack.id}`,
          title: `${icon} ${pack.title}`,
          description: `${kindLabel} ${pack.grid_cols}×${pack.grid_rows} (${pack.items_count} эмодзи) · Поделиться паком`,
          input_message_content: {
            message_text: `${icon} <b>${escapeHtml(pack.title)}</b> · сетка ${pack.grid_cols}×${pack.grid_rows}\n${url}`,
            parse_mode: "HTML",
          },
          reply_markup: {
            inline_keyboard: [[{ text: "➕ Добавить эмодзи-пак", url }]],
          },
        });
      } else if (pack.pack_type === "emoji") {
        results.push({
          type: "article",
          id: `emj_${pack.id}`,
          title: `✨ ${pack.title}`,
          description: `Эмодзи-пак (${pack.items_count} шт.) · Поделиться паком с превью`,
          input_message_content: {
            message_text: `✨ <b>${escapeHtml(pack.title)}</b> (${pack.items_count} эмодзи)\n${url}`,
            parse_mode: "HTML",
          },
          reply_markup: {
            inline_keyboard: [[{ text: "➕ Добавить эмодзи-пак", url }]],
          },
        });
      } else if (pack.pack_type === "sticker") {
        results.push({
          type: "article",
          id: `stk_${pack.id}`,
          title: `🏷 ${pack.title}`,
          description: `Стикерпак (${pack.items_count} шт.) · Напиши «стикеры» чтобы слать сами стикеры`,
          input_message_content: {
            message_text: `🏷 <b>${escapeHtml(pack.title)}</b> (${pack.items_count} стикеров)\n${url}`,
            parse_mode: "HTML",
          },
          reply_markup: {
            inline_keyboard: [[{ text: "➕ Добавить стикерпак", url }]],
          },
        });
      }
    }

    await this.tg.answerInlineQuery({
      inlineQueryId: iq.id,
      results,
      cacheTime: 5,
      isPersonal: true,
      button: {
        text:
          results.length > 0
            ? "Создать новый пазл, эмодзи или стикер"
            : "Создать первый пак в студии",
        start_parameter: "inline_new",
      },
    });
  }

  private async cbCheckSubscription(cb: TgCallbackQuery): Promise<void> {
    const uid = cb.from.id;
    const msg = cb.message;
    const sub = await this.checkUserSubscriptions(uid, true);

    if (!sub.allSubscribed) {
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          subscriptionGateCaption(this.brandName, sub.statuses),
          subscriptionGateKb(sub.statuses),
        );
      }
      const missing = sub.statuses.filter((s) => !s.subscribed).map((s) => s.channel.title);
      const alertText =
        missing.length === 1
          ? `Осталось подписаться на: ${missing[0]}`
          : "Подпишись на обязательные каналы и нажми «Проверить подписку» ещё раз!";
      await this.tg.answerCallbackQuery(cb.id, alertText, true);
      return;
    }

    this.storage.clearFsm(uid);
    const user = this.storage.ensureUser(uid, cb.from.username ?? null, cb.from.first_name ?? "");
    if (msg) {
      await this.bannerNav.editOrSendScreen(
        msg,
        "home",
        mainMenuCaption(user, this.brandName),
        mainMenuKb(),
      );
    }
    await this.tg.answerCallbackQuery(cb.id, "Подписка подтверждена! Добро пожаловать");
  }

  // --- Messages & Commands ---

  private async onMessage(message: TgMessage): Promise<void> {
    if (!message.from) return;
    const uid = message.from.id;
    const text = message.text?.trim() ?? "";
    const firstToken = text.startsWith("/") ? text.split(/\s+/)[0] : "";
    const cmd = firstToken ? firstToken.split("@")[0].toLowerCase() : "";

    // Never dump personal studio menus or intercept photos inside group / supergroup / channel chats!
    if (message.chat.type !== "private") {
      if (!cmd) return;
      const mentionedTarget = firstToken.includes("@")
        ? firstToken.split("@")[1]?.toLowerCase() ?? ""
        : "";
      let botUsername: string | null = null;
      try {
        const me = await this.tg.getMe();
        botUsername = me.username ?? null;
      } catch {
        botUsername = null;
      }
      // If command explicitly addresses another bot, ignore completely
      if (mentionedTarget && botUsername && mentionedTarget !== botUsername.toLowerCase()) {
        return;
      }
      // Only reply in groups when explicitly addressed via /cmd@OurBot
      if (!mentionedTarget) return;

      const handle = botUsername ? `@${botUsername}` : "бота";
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text:
          `${E.DIAMOND_SPARKLE.html()} <b>${escapeHtml(this.brandName)}</b> работает в личке с ботом.\n\n` +
          `<blockquote>${E.SHARE.html()} Через инлайн <code>${escapeHtml(handle)} </code> можно поделиться своими паками, а через <code>${escapeHtml(handle)} стикеры</code> — отправлять стикеры прямо сюда!</blockquote>`,
        replyMarkup: groupRedirectKb(botUsername),
      });
      return;
    }

    const shared = /^\/start(?:@\w+)?\s+pack_([a-f0-9]{32})$/i.exec(text);
    if (shared) {
      const pack = this.storage.visitPack(shared[1], uid);
      await this.tg.sendMessage({
        chatId: uid,
        text: pack ? `<b>${escapeHtml(pack.title)}</b> · ${pack.items_count} шт.\nОткрой пак и добавь его в Telegram. По желанию подтверди добавление для статистики автора.` : "Ссылка больше не действует.",
        replyMarkup: pack ? { inline_keyboard: [
          [{ text: "Открыть пак", url: packUrl(pack) }],
          [{ text: "Я добавил пак", callback_data: "added:" + shared[1] }],
        ] } : undefined,
      });
      return;
    }

    if (cmd === "/status") {
      const job = this.storage.activeJobForUser(uid);
      if (job) {
        await this.scheduleAlarm(Math.max(25, (job.resumeAt ?? 0) - Date.now()));
        await this.tg.sendMessage({ chatId: uid, text: buildStatus(job) });
      } else {
        const last = this.storage.listPacks(uid, { limit: 1 })[0];
        await this.tg.sendMessage({
          chatId: uid,
          text: "Активной сборки нет. Проверь /packs. Если нужного пака там нет, отправь файлы заново.",
          replyMarkup: last ? { inline_keyboard: [[{
            text: "Последний пак · " + last.title.slice(0, 32), url: packUrl(last),
          }]] } : undefined,
        });
      }
      return;
    }

    const isAdmin = this.adminIds.has(uid);
    const fsmBeforeGate = this.storage.getFsm(uid);

    // Always allow admins to open admin panel, broadcast, or complete admin FSM flows without ОП lockouts
    if (isAdmin) {
      if (cmd === "/admin" || cmd === "/stats") {
        await this.cmdAdminStats(message);
        return;
      }
      if (cmd === "/broadcast") {
        await this.cmdBroadcast(message);
        return;
      }
      if (fsmBeforeGate.state === "admin:waiting_broadcast_post" && cmd !== "/cancel" && cmd !== "/start") {
        await this.onAdminBroadcastPost(message);
        return;
      }
      if (fsmBeforeGate.state === "admin:waiting_sponsor_channel" && text && cmd !== "/cancel" && cmd !== "/start") {
        await this.onAdminAddSponsorChannel(message, text);
        return;
      }
      if (fsmBeforeGate.state === "admin:waiting_broadcast_button" && text && cmd !== "/cancel" && cmd !== "/start") {
        await this.onAdminBroadcastButton(message, text);
        return;
      }
    }

    // Require subscriptions to all mandatory channels before any bot usage
    const sub = await this.checkUserSubscriptions(uid, cmd === "/start");
    if (!sub.allSubscribed) {
      await this.bannerNav.sendScreen(
        message.chat.id,
        "home",
        subscriptionGateCaption(this.brandName, sub.statuses),
        subscriptionGateKb(sub.statuses),
      );
      return;
    }

    // Parse slash command (handles /cmd@botname)
    if (cmd) {
      if (cmd === "/start" || cmd === "/menu" || cmd === "/cancel") {
        await this.cmdStart(message, cmd === "/start");
        return;
      }
      if (cmd === "/puzzle") {
        await this.cmdPuzzle(message);
        return;
      }
      if (cmd === "/banner") {
        await this.cmdBanner(message);
        return;
      }
      if (cmd === "/emoji") {
        await this.cmdEmoji(message);
        return;
      }
      if (cmd === "/sticker") {
        await this.cmdSticker(message);
        return;
      }
      if (cmd === "/packs") {
        await this.cmdPacks(message);
        return;
      }
      if (cmd === "/settings") {
        await this.cmdSettings(message);
        return;
      }
      if (cmd === "/help") {
        await this.cmdHelp(message);
        return;
      }
      if (cmd === "/admin" || cmd === "/stats") {
        await this.cmdAdminStats(message);
        return;
      }
      if (cmd === "/broadcast") {
        await this.cmdBroadcast(message);
        return;
      }
    }

    const fsm = this.storage.getFsm(uid);
    const hasMedia = Boolean(message.photo || message.document || message.sticker || message.video);

    // Media inputs by state
    if (hasMedia) {
      if (message.document && isZip(message.document)) {
        await this.onZip(message);
        return;
      }
      if (fsm.state === "replace:collect") {
        await this.collectReplacement(message);
        return;
      }
      if (fsm.state === "packs:waiting_thumb") {
        await this.onPackThumbImage(message);
        return;
      }
      if (fsm.state === "puzzle:waiting_image" || fsm.state === "puzzle:configuring") {
        await this.onPuzzleImage(message);
        return;
      }
      if (fsm.state === "emoji:collecting") {
        await this.onEmojiImage(message);
        return;
      }
      if (fsm.state === "sticker:collecting") {
        await this.onStickerImage(message);
        return;
      }
      // Smart quick-upload (single image OR debounced album) when no stateful input is active
      await this.onQuickImage(message);
      return;
    }

    // Text inputs by state
    if (text) {
      if (fsm.state === "banner:waiting_text") {
        await this.onBannerText(message, text);
        return;
      }
      if (fsm.state === "banner:waiting_title") {
        await this.onBannerTitle(message, text);
        return;
      }
      if (fsm.state === "puzzle:waiting_custom_grid") {
        await this.onPuzzleCustomGrid(message, text);
        return;
      }
      if (fsm.state === "puzzle:waiting_custom_title") {
        await this.onPuzzleTitle(message, text);
        return;
      }
      if (fsm.state === "emoji:waiting_title") {
        await this.onEmojiTitle(message, text);
        return;
      }
      if (fsm.state === "emoji:waiting_fallback_emoji") {
        await this.onEmojiTag(message, text);
        return;
      }
      if (fsm.state === "sticker:waiting_title") {
        await this.onStickerTitle(message, text);
        return;
      }
      if (fsm.state === "sticker:waiting_fallback_emoji") {
        await this.onStickerTag(message, text);
        return;
      }
      if (fsm.state === "packs:waiting_new_title") {
        await this.onPackNewTitle(message, text);
        return;
      }
      if (fsm.state === "packs:waiting_item_tag") {
        await this.onPackItemTag(message, text);
        return;
      }
      if (fsm.state === "packs:waiting_thumb") {
        await this.tg.sendMessage({
          chatId: message.chat.id,
          text: `<blockquote>${E.INFO.html()} Отправь картинку (PNG, фото или стикер) для обложки пака.</blockquote>`,
        });
        return;
      }
      if (fsm.state === "puzzle:waiting_image") {
        await this.tg.sendMessage({
          chatId: message.chat.id,
          text: `<blockquote>${E.INFO.html()} Жду картинку: отправь <b>PNG файлом</b>, <b>фото</b> или <b>обычный стикер</b>.</blockquote>`,
          replyMarkup: backToMenuKb(),
        });
        return;
      }
    }
  }

  private async cmdStart(message: TgMessage, isStartCmd: boolean): Promise<void> {
    const from = message.from!;
    this.storage.clearFsm(from.id);
    this.storage.clearQueue("replace", from.id);
    this.storage.clearPendingAlbum(from.id);
    this.storage.deleteMeta(`quick:${from.id}`);
    const user = this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");

    if (user.animations_enabled && isStartCmd) {
      const draftId = Math.floor(Math.random() * 1_999_999_999) + 1;
      const ok = await this.tg.sendMessageDraft(
        message.chat.id,
        draftId,
        `${E.DIAMOND_SPARKLE.html()} Запускаю студию…`,
      );
      if (ok) {
        await new Promise((r) => setTimeout(r, 180));
        await this.tg.sendMessageDraft(
          message.chat.id,
          draftId,
          `${E.DIAMOND_SPARKLE.html()} Запускаю студию… ${E.PUZZLE.html()} ${E.SMILE_SPARKLE.html()} ${E.STICKER.html()}`,
        );
      }
    }

    await this.bannerNav.sendScreen(
      message.chat.id,
      "home",
      mainMenuCaption(user, this.brandName),
      mainMenuKb(),
      getEffectId(user.effect_key),
    );
  }

  private async cmdSettings(message: TgMessage): Promise<void> {
    const from = message.from!;
    this.storage.clearFsm(from.id);
    const user = this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");
    await this.bannerNav.sendScreen(
      message.chat.id,
      "home",
      settingsCaption(user),
      settingsKb(user),
    );
  }

  private async cmdHelp(message: TgMessage): Promise<void> {
    this.storage.clearFsm(message.from!.id);
    await this.bannerNav.sendScreen(
      message.chat.id,
      "home",
      infoCaption(this.brandName),
      backToMenuKb(),
    );
  }

  private async cmdAdminStats(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    if (!this.adminIds.has(uid)) {
      return;
    }
    this.storage.clearFsm(uid);
    await this.renderAdminHome(message.chat.id, null);
  }

  private async cmdBroadcast(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    if (!this.adminIds.has(uid)) {
      return;
    }
    const active = this.storage.getActiveBroadcastJob();
    if (active) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Рассылка уже идёт. Останови текущую в админ-панели перед запуском новой.</blockquote>`,
        replyMarkup: adminHomeKb({
          opEnabled: this.getEffectiveRequiredChannels().enabled,
          channelsCount: this.getEffectiveRequiredChannels().channels.length,
          hasActiveBroadcast: true,
        }),
      });
      return;
    }
    const stats = this.storage.getGlobalStats();
    this.storage.setFsmState(uid, "admin:waiting_broadcast_post", {});
    await this.tg.sendMessage({
      chatId: message.chat.id,
      text: adminBroadcastPromptCaption(stats.usersTotal),
      replyMarkup: {
        inline_keyboard: [[{ text: "Отмена", callback_data: "adm:home", style: "danger" }]],
      },
    });
  }

  private async cmdBanner(message: TgMessage): Promise<void> {
    const from = message.from!;
    this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");
    this.storage.setFsmState(from.id, "banner:waiting_text", {});
    await this.bannerNav.sendScreen(
      message.chat.id,
      "puzzle",
      bannerPromptCaption(),
      backToMenuKb(),
    );
  }

  private async cmdPuzzle(message: TgMessage): Promise<void> {
    const from = message.from!;
    this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");
    this.storage.setFsmState(from.id, "puzzle:waiting_image", {});
    await this.bannerNav.sendScreen(
      message.chat.id,
      "upload",
      uploadPromptCaption("puzzle"),
      backToMenuKb(),
    );
  }

  private async cmdEmoji(message: TgMessage): Promise<void> {
    const from = message.from!;
    const uid = from.id;
    this.storage.ensureUser(uid, from.username ?? null, from.first_name ?? "");
    this.storage.clearFsm(uid);
    const existing = this.storage.listPacks(uid, { packType: "emoji", limit: 8 });
    if (existing.length > 0) {
      this.storage.setFsmState(uid, "emoji:choosing_pack", {});
      await this.bannerNav.sendScreen(
        message.chat.id,
        "emoji",
        `${E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи</b>\n\n<blockquote>${E.FOLDER.html()} Создай новый эмодзи-пак или выбери существующий, чтобы добавить новые иконки:</blockquote>`,
        packChooserKb("emoji", existing),
      );
    } else {
      await this.startEmojiSession(message, uid, null, [], false);
    }
  }

  private async cmdSticker(message: TgMessage): Promise<void> {
    const from = message.from!;
    const uid = from.id;
    this.storage.ensureUser(uid, from.username ?? null, from.first_name ?? "");
    this.storage.clearFsm(uid);
    const existing = this.storage.listPacks(uid, { packType: "sticker", limit: 8 });
    if (existing.length > 0) {
      this.storage.setFsmState(uid, "sticker:choosing_pack", {});
      await this.bannerNav.sendScreen(
        message.chat.id,
        "sticker",
        `${E.STICKER.html()} <b>Студия Стикерпаков (512 px)</b>\n\n<blockquote>${E.FOLDER.html()} Создай новый стикерпак или выбери существующий для пополнения:</blockquote>`,
        packChooserKb("sticker", existing),
      );
    } else {
      await this.startStickerSession(message, uid, null, [], false);
    }
  }

  private async cmdPacks(message: TgMessage): Promise<void> {
    const from = message.from!;
    this.storage.clearFsm(from.id);
    this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");
    await this.renderPacksPage(message, from.id, "all", 0, false);
  }

  // --- Quick upload (single image OR clean debounced album) ---

  private async onZip(message: TgMessage) {
    const user = message.from!;
    const uid = user.id;
    const doc = message.document!;
    const warn = (text: string) => this.tg.sendMessage({ chatId: uid, text: escapeHtml(text) });
    const before = this.storage.getFsm(uid);
    if (before.state && !["emoji:collecting", "sticker:collecting", "replace:collect"].includes(before.state)) {
      await warn("Заверши текущий шаг или отправь /cancel, затем пришли ZIP с TGS.");
      return;
    }
    if ((doc.file_size ?? 0) > MAX_ZIP_BYTES) {
      await warn("ZIP больше 16 МБ");
      return;
    }
    const entries = await zipEntries(this.tg, doc.file_id);
    const { state, data } = this.storage.getFsm(uid);
    if (before.state !== state || before.data.token !== data.token ||
        before.data.panel_message_id !== data.panel_message_id || before.data.target_pack_id !== data.target_pack_id) {
      await warn("Режим изменился во время загрузки. Пришли ZIP ещё раз.");
      return;
    }
    this.storage.ensureUser(uid, user.username ?? null, user.first_name ?? "");
    const files = ordered(entries.map(({ name }, zipIndex) => JSON.stringify({
      id: doc.file_id, zipIndex, name, order: message.message_id, tgs: true, video: false,
    })));
    if (!state) {
      const pending = this.storage.upsertPendingAlbum({
        userId: uid, chatId: uid, kind: "quick_album", mediaGroupId: String(message.message_id),
        fileId: files[0], archiveFiles: files, maxItems: MAX_EMOJI_PACK_ITEMS,
        flushAt: Date.now() + ALBUM_DEBOUNCE_MS,
      });
      if (!pending.fileIds.includes(files[0])) {
        await warn("В пачке будет больше 200 файлов. ZIP не добавлен.");
      } else {
        this.storage.deleteMeta(`quick:${uid}`);
      }
      await this.scheduleAlarm(ALBUM_DEBOUNCE_MS);
      return;
    }
    const prefix = state === "replace:collect" ? "replace" : state === "emoji:collecting" ? "emj" : "stk";
    const limit = prefix === "stk" ? MAX_STICKER_PACK_ITEMS : MAX_EMOJI_PACK_ITEMS;
    const remaining = limit - this.storage.countQueue(prefix, uid);
    if (files.length > remaining) {
      await warn(`В очереди осталось мест: ${remaining}. В ZIP файлов: ${files.length}. Архив не добавлен.`);
      return;
    }
    for (const file of files) this.storage.appendQueue(prefix, uid, file);
    this.storage.clearPendingAlbum(uid);
    if (prefix === "replace") {
      this.storage.updateFsmData(uid, { confirm: null, originals: null });
      await this.replacePanel(uid);
    } else if (prefix === "emj") {
      await this.refreshEmojiPanel(uid, null, uid);
    } else {
      await this.refreshStickerPanel(uid, null, uid);
    }
  }

  private async onQuickImage(message: TgMessage): Promise<void> {
    const from = message.from!;
    const uid = from.id;
    this.storage.ensureUser(uid, from.username ?? null, from.first_name ?? "");

    if (message.media_group_id || message.document || message.video || isWebm(message) || isTgs(message)) {
      const extracted = await this.extractImageFromMessage(message, false);
      if (extracted.error || !extracted.fileId) {
        await this.tg.sendMessage({ chatId: message.chat.id, text: extracted.error ?? "Файл пропущен" });
        return;
      }
      this.storage.deleteMeta(`quick:${uid}`);
      const pending = this.storage.upsertPendingAlbum({
        userId: uid,
        chatId: message.chat.id,
        kind: "quick_album",
        mediaGroupId: message.media_group_id ?? String(message.message_id),
        fileId: extracted.fileId,
        firstInfo: extracted.info ?? null,
        flushAt: Date.now() + ALBUM_DEBOUNCE_MS,
        maxItems: MAX_EMOJI_PACK_ITEMS,
      });
      if (!pending.fileIds.includes(extracted.fileId)) {
        await this.tg.sendMessage({ chatId: message.chat.id, text: "Лимит пачки — 200 файлов. Лишний файл не добавлен." });
      }
      await this.scheduleAlarm(ALBUM_DEBOUNCE_MS);
      return;
    }

    const extracted = await this.extractImageFromMessage(message, true);
    if (extracted.error || !extracted.fileId || !extracted.info) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${extracted.error ?? "Не удалось обработать картинку."}</blockquote>`,
      });
      return;
    }

    this.storage.setMeta(
      `quick:${uid}`,
      JSON.stringify({
        fileId: extracted.fileId,
        fileIds: [extracted.fileId],
        info: extracted.info,
      }),
    );
    await this.tg.sendMessage({
      chatId: message.chat.id,
      text: quickImageCaption(extracted.info),
      replyMarkup: quickImageKb(),
    });
  }

  // --- Callback Router ---

  private async onCallbackQuery(cb: TgCallbackQuery): Promise<void> {
    const data = cb.data ?? "";
    const uid = cb.from.id;
    const msg = cb.message;

    if (msg && msg.chat.type !== "private") {
      await this.tg.answerCallbackQuery(
        cb.id,
        "Студия работает в личных сообщениях с ботом — открой бота в ЛС!",
        true,
      );
      return;
    }

    if (/^added:[a-f0-9]{32}$/.test(data)) {
      const pack = this.storage.visitPack(data.slice(6), uid, true);
      await this.tg.answerCallbackQuery(cb.id, !pack ? "Пак недоступен" :
        pack.user_id === uid ? "Автор не учитывается" : "Спасибо! Твоя отметка учтена один раз.");
      return;
    }
    if (data === "sub:check") {
      await this.cbCheckSubscription(cb);
      return;
    }

    // Admin dashboard callbacks always bypass ОП gate for configured admins
    if (data.startsWith("adm:")) {
      await this.cbAdminRoute(cb, data);
      return;
    }

    const sub = await this.checkUserSubscriptions(uid, false);
    if (!sub.allSubscribed) {
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          subscriptionGateCaption(this.brandName, sub.statuses),
          subscriptionGateKb(sub.statuses),
        );
      }
      await this.tg.answerCallbackQuery(cb.id, "Сначала подпишись на обязательные каналы!", true);
      return;
    }

    if (data === "nav:home") {
      this.storage.clearFsm(uid);
      this.storage.clearPendingAlbum(uid);
      this.storage.deleteMeta(`quick:${uid}`);
      const user = this.storage.ensureUser(uid, cb.from.username ?? null, cb.from.first_name ?? "");
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          mainMenuCaption(user, this.brandName),
          mainMenuKb(),
        );
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "nav:settings") {
      this.storage.clearFsm(uid);
      const user = this.storage.getUser(uid);
      if (msg) {
        await this.bannerNav.editOrSendScreen(msg, "home", settingsCaption(user), settingsKb(user));
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "nav:info") {
      this.storage.clearFsm(uid);
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          infoCaption(this.brandName),
          backToMenuKb(),
        );
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data.startsWith("set:")) {
      await this.cbSettingsToggle(cb, data.split(":")[1]);
      return;
    }

    if (data.startsWith("quick:")) {
      await this.cbQuickAction(cb, data.split(":")[1]);
      return;
    }

    // Text Emoji Banner Studio
    if (data === "mode:banner") {
      this.storage.setFsmState(uid, "banner:waiting_text", {});
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "puzzle",
          bannerPromptCaption(),
          backToMenuKb(),
        );
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("bnr:")) {
      await this.cbBannerRoute(cb, data);
      return;
    }

    // Puzzle
    if (data === "mode:puzzle") {
      this.storage.setFsmState(uid, "puzzle:waiting_image", {});
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "upload",
          uploadPromptCaption("puzzle"),
          backToMenuKb(),
        );
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pzl:grid:")) {
      const parts = data.split(":");
      await this.cbPuzzleGrid(cb, Number(parts[2]), Number(parts[3]));
      return;
    }
    if (data.startsWith("pzl:toggle:")) {
      await this.cbPuzzleToggle(cb, data.split(":")[2]);
      return;
    }
    if (data === "pzl:custom") {
      this.storage.setFsmState(uid, "puzzle:waiting_custom_grid");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: puzzleCustomGridPrompt(),
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "pzl:title") {
      this.storage.setFsmState(uid, "puzzle:waiting_custom_title");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.PENCIL.html()} Отправь название для эмодзи-пака (до 64 символов):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "pzl:reslice") {
      await this.cbPuzzleReslice(cb);
      return;
    }
    if (data === "pzl:build") {
      await this.cbPuzzleBuild(cb);
      return;
    }

    // Emoji Pack Studio
    if (data === "mode:emoji") {
      this.storage.clearFsm(uid);
      const existing = this.storage.listPacks(uid, { packType: "emoji", limit: 8 });
      if (msg) {
        if (existing.length > 0) {
          this.storage.setFsmState(uid, "emoji:choosing_pack", {});
          await this.bannerNav.editOrSendScreen(
            msg,
            "emoji",
            `${E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи</b>\n\n<blockquote>${E.FOLDER.html()} Создай новый эмодзи-пак или выбери существующий для пополнения:</blockquote>`,
            packChooserKb("emoji", existing),
          );
        } else {
          await this.startEmojiSession(msg, uid, null, [], true);
        }
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "emj:new") {
      if (msg) await this.startEmojiSession(msg, uid, null, [], true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("emj:use:")) {
      const packId = Number(data.split(":")[2]);
      if (msg) await this.startEmojiSession(msg, uid, packId, [], true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("emj:toggle:")) {
      await this.cbEmojiToggle(cb, data.split(":")[2]);
      return;
    }
    if (data === "emj:title") {
      this.storage.setFsmState(uid, "emoji:waiting_title");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.PENCIL.html()} Введи название нового эмодзи-пака (до 64 символов):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "emj:tag") {
      this.storage.setFsmState(uid, "emoji:waiting_fallback_emoji");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.EDIT_EMOJI.html()} Отправь общий тег вместо автотегов для всей пачки (например, ✨, 🔥 или 💎):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "emj:clear") {
      this.storage.clearQueue("emj", uid);
      this.storage.clearPendingAlbum(uid);
      if (msg) await this.refreshEmojiPanel(msg.chat.id, msg.message_id, uid);
      await this.tg.answerCallbackQuery(cb.id, "Очередь очищена");
      return;
    }
    if (data === "emj:publish") {
      await this.cbEmojiPublish(cb);
      return;
    }

    // Sticker Pack Studio
    if (data === "mode:sticker") {
      this.storage.clearFsm(uid);
      const existing = this.storage.listPacks(uid, { packType: "sticker", limit: 8 });
      if (msg) {
        if (existing.length > 0) {
          this.storage.setFsmState(uid, "sticker:choosing_pack", {});
          await this.bannerNav.editOrSendScreen(
            msg,
            "sticker",
            `${E.STICKER.html()} <b>Студия Стикерпаков (512 px)</b>\n\n<blockquote>${E.FOLDER.html()} Создай новый стикерпак или выбери существующий:</blockquote>`,
            packChooserKb("sticker", existing),
          );
        } else {
          await this.startStickerSession(msg, uid, null, [], true);
        }
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "stk:new") {
      if (msg) await this.startStickerSession(msg, uid, null, [], true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("stk:use:")) {
      const packId = Number(data.split(":")[2]);
      if (msg) await this.startStickerSession(msg, uid, packId, [], true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("stk:toggle:")) {
      await this.cbStickerToggle(cb, data.split(":")[2]);
      return;
    }
    if (data === "stk:title") {
      this.storage.setFsmState(uid, "sticker:waiting_title");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.PENCIL.html()} Введи название нового стикерпака (до 64 символов):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "stk:tag") {
      this.storage.setFsmState(uid, "sticker:waiting_fallback_emoji");
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.EDIT_EMOJI.html()} Отправь общий тег вместо автотегов для всей пачки стикеров (например, 🎨, 🔥 или 😎):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "stk:clear") {
      this.storage.clearQueue("stk", uid);
      this.storage.clearPendingAlbum(uid);
      if (msg) await this.refreshStickerPanel(msg.chat.id, msg.message_id, uid);
      await this.tg.answerCallbackQuery(cb.id, "Очередь очищена");
      return;
    }
    if (data === "stk:publish") {
      await this.cbStickerPublish(cb);
      return;
    }

    // Packs manager & Pack Editor
    if (data.startsWith("packs:")) {
      const parts = data.split(":");
      this.storage.clearFsm(uid);
      if (msg) {
        await this.renderPacksPage(msg, uid, parts[1] || "all", Number(parts[2] || 0), true);
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pack:stats:")) {
      await this.showPackStats(cb, Number(data.split(":")[2]));
      return;
    }
    if (data.startsWith("pack:replace:") || data.startsWith("replace:")) {
      await this.replaceAction(cb);
      return;
    }
    if (data.startsWith("pack:view:")) {
      const parts = data.split(":");
      const packId = Number(parts[2]);
      const backFilter = parts[3] || "all";
      if (this.storage.getFsm(uid).state === "replace:collect") {
        this.storage.clearQueue("replace", uid);
        this.storage.clearPendingAlbum(uid);
      }
      const backPage = Number(parts[4] || 0);
      this.storage.clearFsm(uid);
      const pack = this.storage.getPack(packId, uid);
      if (!pack) {
        await this.tg.answerCallbackQuery(cb.id, "Пак не найден или уже удалён", true);
        return;
      }
      const banner: BannerName =
        pack.pack_type === "puzzle"
          ? "puzzle"
          : pack.pack_type === "emoji"
            ? "emoji"
            : "sticker";
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          banner,
          packDetailCaption(pack),
          packDetailKb(pack, backFilter, backPage),
        );
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pack:edit:")) {
      const parts = data.split(":");
      await this.cbPackEdit(cb, Number(parts[2]), Number(parts[3] || 0));
      return;
    }
    if (data.startsWith("pack:item:")) {
      const parts = data.split(":");
      await this.cbPackItem(cb, Number(parts[2]), Number(parts[3]), Number(parts[4] || 0));
      return;
    }
    if (data.startsWith("pack:itemmove:")) {
      const parts = data.split(":");
      await this.cbPackItemMove(
        cb,
        Number(parts[2]),
        Number(parts[3]),
        Number(parts[4]),
        Number(parts[5] || 0),
      );
      return;
    }
    if (data.startsWith("pack:itemtag:")) {
      const parts = data.split(":");
      await this.cbPackItemTagPrompt(cb, Number(parts[2]), Number(parts[3]), Number(parts[4] || 0));
      return;
    }
    if (data.startsWith("pack:itemdel:")) {
      const parts = data.split(":");
      await this.cbPackItemDelete(cb, Number(parts[2]), Number(parts[3]), Number(parts[4] || 0));
      return;
    }
    if (data.startsWith("pack:itemshow:")) {
      const parts = data.split(":");
      await this.cbPackItemShow(cb, Number(parts[2]), Number(parts[3]));
      return;
    }
    if (data.startsWith("pack:itemthumb:")) {
      const parts = data.split(":");
      await this.cbPackItemThumb(cb, Number(parts[2]), Number(parts[3]));
      return;
    }
    if (data.startsWith("pack:thumbclear:")) {
      await this.cbPackThumbClear(cb, Number(data.split(":")[2]));
      return;
    }
    if (data.startsWith("pack:thumb:")) {
      await this.cbPackThumbPrompt(cb, Number(data.split(":")[2]));
      return;
    }
    if (data.startsWith("pack:sendpuzzle:")) {
      const packId = Number(data.split(":")[2]);
      const pack = this.storage.getPack(packId, uid);
      if (!pack || pack.pack_type !== "puzzle" || pack.emoji_ids.length === 0) {
        await this.tg.answerCallbackQuery(cb.id, "Не удалось восстановить этот пазл", true);
        return;
      }
      const user = this.storage.getUser(uid);
      if (msg) {
        await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: buildPuzzleHtml(pack.emoji_ids, pack.grid_cols, pack.grid_rows),
          messageEffectId: getEffectId(user.effect_key),
        });
      }
      await this.tg.answerCallbackQuery(cb.id, "Пазл отправлен в чат!");
      return;
    }
    if (data.startsWith("pack:code:")) {
      const packId = Number(data.split(":")[2]);
      const pack = this.storage.getPack(packId, uid);
      if (!pack || pack.emoji_ids.length === 0) {
        await this.tg.answerCallbackQuery(cb.id, "Для этого пака нет кода эмодзи", true);
        return;
      }
      const cols = pack.grid_cols || Math.min(8, pack.emoji_ids.length);
      const rows = pack.grid_rows || Math.ceil(pack.emoji_ids.length / Math.max(1, cols));
      let snippet = buildPuzzleCopySnippet(pack.emoji_ids, cols, rows);
      if (snippet.length > 3600) snippet = `${snippet.slice(0, 3600)}\n…`;
      if (msg) {
        await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `${E.CODE.html()} <b>HTML-код для бота / канала</b> (${escapeHtml(pack.title)}):\n\n<blockquote expandable><pre>${snippet}</pre></blockquote>`,
        });
      }
      await this.tg.answerCallbackQuery(cb.id, "HTML-код готов!");
      return;
    }
    if (data.startsWith("pack:rename:")) {
      const packId = Number(data.split(":")[2]);
      const pack = this.storage.getPack(packId, uid);
      if (!pack) {
        await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
        return;
      }
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.EDIT.html()} Введи новое название для «<b>${escapeHtml(pack.title)}</b>» (до 64 символов):</blockquote>`,
        });
        this.storage.setFsmState(uid, "packs:waiting_new_title", {
          rename_pack_id: packId,
          prompt_message_id: prompt.message_id,
        });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pack:delask:")) {
      const packId = Number(data.split(":")[2]);
      const pack = this.storage.getPack(packId, uid);
      if (!pack) {
        await this.tg.answerCallbackQuery(cb.id, "Пак уже удалён", true);
        return;
      }
      if (msg) {
        await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.WARNING.html()} Удалить пак «<b>${escapeHtml(pack.title)}</b>» из Telegram навсегда?</blockquote>`,
          replyMarkup: packDeleteConfirmKb(packId),
        });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pack:delok:")) {
      const packId = Number(data.split(":")[2]);
      const pack = this.storage.getPack(packId, uid);
      if (!pack) {
        await this.tg.answerCallbackQuery(cb.id, "Пак уже удалён", true);
        return;
      }
      try {
        await this.tg.deleteStickerSet(pack.short_name);
      } catch (err) {
        if (!(err instanceof TelegramApiError && err.statusCode === 400)) throw err;
      }
      this.storage.deletePackRecord(packId, uid);
      if (msg) {
        try {
          await this.tg.editMessageText({
            chatId: msg.chat.id,
            messageId: msg.message_id,
            text: `<blockquote>${E.CHECK.html()} Пак успешно удалён из Telegram и твоей коллекции.</blockquote>`,
            replyMarkup: backToMenuKb(),
          });
        } catch {
          await this.tg.sendMessage({
            chatId: msg.chat.id,
            text: `<blockquote>${E.CHECK.html()} Пак успешно удалён.</blockquote>`,
            replyMarkup: backToMenuKb(),
          });
        }
      }
      await this.tg.answerCallbackQuery(cb.id, "Удалено");
      return;
    }

    await this.tg.answerCallbackQuery(cb.id);
  }

  // --- Settings toggle ---

  private async cbSettingsToggle(cb: TgCallbackQuery, key: string): Promise<void> {
    const uid = cb.from.id;
    let user = this.storage.getUser(uid);
    let toast = "Сохранено";

    if (key === "effect") {
      const nxt = nextEffectKey(user.effect_key);
      user = this.storage.updateUserSetting(uid, "effect_key", nxt);
      const eff = EFFECTS[nxt];
      toast = `Эффект: ${eff.iconEmoji} ${eff.title}`;
    } else if (key === "animations") {
      const nxt = !user.animations_enabled;
      user = this.storage.updateUserSetting(uid, "animations_enabled", nxt);
      toast = nxt ? "Анимации включены" : "Анимации выключены";
    } else if (key === "sharpen") {
      const nxt = !user.sharpen_enabled;
      user = this.storage.updateUserSetting(uid, "sharpen_enabled", nxt);
      toast = nxt ? "Чёткость HD включена" : "Чёткость HD выключена";
    } else if (key === "pzl_fit") {
      const nxt: FitMode = user.default_puzzle_fit === "fit" ? "cover" : "fit";
      user = this.storage.updateUserSetting(uid, "default_puzzle_fit", nxt);
      toast = nxt === "fit" ? "Пазл по умолчанию: Fit" : "Пазл по умолчанию: Crop";
    } else if (key === "pzl_seam") {
      const nxt: SeamMode = nextSeamMode(user.default_puzzle_seam);
      user = this.storage.updateUserSetting(uid, "default_puzzle_seam", nxt);
      toast =
        nxt === "ios_fix"
          ? "Швы по умолчанию: iPhone / iOS (без сдвига строк)"
          : nxt === "seamless"
            ? "Швы по умолчанию: ПК / Android (1:1)"
            : "Швы по умолчанию: Для текста (3px)";
    }

    if (cb.message) {
      await this.bannerNav.editOrSendScreen(
        cb.message,
        "home",
        settingsCaption(user),
        settingsKb(user),
      );
    }
    await this.tg.answerCallbackQuery(cb.id, toast);
  }

  private async showPackStats(cb: TgCallbackQuery, id: number) {
    const pack = this.storage.getPack(id, cb.from.id);
    if (!pack) return this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
    await this.tg.answerCallbackQuery(cb.id);
    const me = await this.tg.getMe();
    const link = `https://t.me/${me.username}?start=pack_${this.storage.packLink(id)}`;
    const { visitors, confirmed } = this.storage.packReach(id);
    await this.tg.sendMessage({
      chatId: cb.from.id,
      text: [
        `<b>${escapeHtml(pack.title)}</b> · ${pack.items_count} шт.`,
        `Уникальных посетителей по ссылке: <b>${visitors}</b>`,
        `Нажали «Я добавил пак»: <b>${confirmed}</b>`,
        "",
        "Поделись этой ссылкой для подсчёта переходов через бота",
        `<code>${link}</code>`,
        "",
        "Telegram не передаёт боту число установок. Отметки добровольные. Прямые ссылки и твои переходы не учитываются.",
      ].join("\n"),
      replyMarkup: { inline_keyboard: [
        [{ text: "Поделиться ссылкой", url: "https://t.me/share/url?url=" + encodeURIComponent(link) }],
        [{ text: "Открыть @Stickers", url: "https://t.me/Stickers" },
         { text: "Обновить", callback_data: `pack:stats:${id}` }],
      ] },
    });
  }

  private async replacePanel(uid: number) {
    const { state, data } = this.storage.getFsm(uid);
    if (state !== "replace:collect") return;
    const count = this.storage.countQueue("replace", uid);
    const rows = [];
    if (count) rows.push([{ text: `Проверить замену · ${count}`, callback_data: `replace:review:${data.token}` }]);
    rows.push([{ text: "Отмена", callback_data: `pack:view:${data.target_pack_id}:all:0` }]);
    await this.tg.sendMessage({
      chatId: uid,
      text: `<b>Замена эмодзи · ${escapeHtml(String(data.title))}</b>\n\nЗагружено: ${count} / 200. Пришли альбомы или ZIP с TGS. Файлы с номерами расставлю по возрастанию. Ссылка сохранится.\n\nПосле проверки потребуется подтверждение.`,
      replyMarkup: { inline_keyboard: rows },
    });
  }

  private async collectReplacement(message: TgMessage) {
    const uid = message.from!.id;
    const file = await this.extractImageFromMessage(message, false);
    if (this.storage.getFsm(uid).state !== "replace:collect") return;
    if (!file.fileId || this.storage.countQueue("replace", uid) >= MAX_EMOJI_PACK_ITEMS) {
      await this.tg.sendMessage({ chatId: uid, text: file.error || "Достигнут лимит 200 эмодзи." });
      return;
    }
    this.storage.appendQueue("replace", uid, file.fileId);
    this.storage.updateFsmData(uid, { confirm: null, originals: null });
    this.storage.upsertPendingAlbum({
      userId: uid, chatId: uid, kind: "replace_panel", fileId: file.fileId,
      mediaGroupId: message.media_group_id ?? String(message.message_id),
      flushAt: Date.now() + ALBUM_DEBOUNCE_MS,
    });
    await this.scheduleAlarm(ALBUM_DEBOUNCE_MS);
  }

  private async replaceAction(cb: TgCallbackQuery) {
    const uid = cb.from.id;
    const [, action, token] = cb.data!.split(":");
    const { state, data } = this.storage.getFsm(uid);
    const id = action === "replace" ? Number(token) : Number(data.target_pack_id);
    const pack = this.storage.getPack(id, uid);
    if (!pack || pack.pack_type !== "emoji" || this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Пак недоступен или сборка ещё идёт", true);
      return;
    }
    if (action === "replace") {
      this.storage.clearQueue("replace", uid);
      this.storage.clearPendingAlbum(uid);
      this.storage.deleteMeta(`quick:${uid}`);
      this.storage.setFsmState(uid, "replace:collect", {
        target_pack_id: id, title: pack.title, token: crypto.randomUUID(),
      });
      await this.tg.answerCallbackQuery(cb.id);
      await this.replacePanel(uid);
      return;
    }
    const files = ordered(this.storage.readQueue("replace", uid));
    if (state !== "replace:collect" || !files.length || !token ||
        token !== (action === "review" ? data.token : data.confirm)) {
      await this.tg.answerCallbackQuery(cb.id, "Очередь изменилась. Проверь замену заново.", true);
      return;
    }
    if (action === "review") {
      await this.tg.answerCallbackQuery(cb.id);
      const live = await this.tg.getStickerSet(pack.short_name);
      const current = this.storage.getFsm(uid);
      if (current.state !== state || current.data.token !== token ||
          this.storage.countQueue("replace", uid) !== files.length) return;
      const originals = live.stickers.map(s => s.file_unique_id);
      const confirm = crypto.randomUUID();
      this.storage.updateFsmData(uid, { originals, confirm });
      const extra = Math.max(0, originals.length - files.length);
      await this.tg.sendMessage({
        chatId: uid,
        text: `<b>${escapeHtml(pack.title)}</b>\nБыло: ${originals.length} · Станет: ${files.length}\n` +
          (extra ? `Лишние старые эмодзи будут удалены: ${extra}.\n` : "") +
          "Все старые эмодзи будут заменены. Отменить операцию нельзя. Telegram применяет изменения по одному.",
        replyMarkup: { inline_keyboard: [
          [{ text: "Подтвердить замену", callback_data: `replace:confirm:${confirm}`, style: "danger" }],
          [{ text: "Отмена", callback_data: `pack:view:${id}:all:0` }],
        ] },
      });
      return;
    }
    if (action !== "confirm" || !Array.isArray(data.originals)) return;
    this.storage.clearFsm(uid);
    this.storage.clearQueue("replace", uid);
    this.storage.clearPendingAlbum(uid);
    const user = this.storage.getUser(uid);
    const job: BuildJob = {
      id: `replace_${uid}_${Date.now()}`, kind: "emoji", phase: "upload", userId: uid, chatId: uid,
      targetPackId: id, targetShortName: pack.short_name, targetTitle: pack.title,
      replaceIds: data.originals, queueFileIds: files, totalItems: files.length,
      processedCount: 0, uploadedFileIds: [], appendIndex: 0, retries: 0, createdAt: Date.now(),
      animated: user.animations_enabled, effectKey: user.effect_key, fallbackEmoji: "✨",
      progressMessageId: null, fitMode: user.default_emoji_fit, sharpen: user.sharpen_enabled,
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm();
    await this.tg.answerCallbackQuery(cb.id, "Проверяю файлы и обновляю пак");
  }

  // --- Quick action ---

  private async cbQuickAction(cb: TgCallbackQuery, action: string): Promise<void> {
    const uid = cb.from.id;
    const rawMeta = this.storage.getMeta(`quick:${uid}`);
    if (!rawMeta || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Картинка устарела — отправь её ещё раз", true);
      return;
    }
    const parsed = JSON.parse(rawMeta) as {
      fileId: string;
      fileIds?: string[];
      token?: string;
      info: ImageInfo;
    };
    if (parsed.token !== cb.data?.split(":")[2]) {
      await this.tg.answerCallbackQuery(cb.id, "Выбери действие под последней пачкой", true);
      return;
    }
    const allIds =
      Array.isArray(parsed.fileIds) && parsed.fileIds.length > 0
        ? parsed.fileIds
        : [parsed.fileId];

    const sticker = action === "name_sticker" || action === "fast_sticker" || action === "album_sticker";
    if (sticker && allIds.length > MAX_STICKER_PACK_ITEMS) {
      await this.tg.answerCallbackQuery(cb.id, "В стикерпак помещается до 120 файлов", true);
      return;
    }
    if (action === "name_emoji" || action === "name_sticker") {
      this.storage.deleteMeta(`quick:${uid}`);
      await this.tg.answerCallbackQuery(cb.id);
      if (sticker) await this.startStickerSession(cb.message, uid, null, allIds, false);
      else await this.startEmojiSession(cb.message, uid, null, allIds, false);
      this.storage.setFsmState(uid, sticker ? "sticker:waiting_title" : "emoji:waiting_title");
      const prompt = await this.tg.sendMessage({ chatId: uid, text: "Введи название пака до 64 символов. Затем нажми «Опубликовать»." });
      this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      return;
    }
    if (action === "fast_emoji" || action === "fast_sticker") {
      if (!parsed.token || this.storage.hasActiveJobForUser(uid)) {
        await this.tg.answerCallbackQuery(cb.id, "Проверь последнюю пачку или дождись сборки", true);
        return;
      }
      this.storage.deleteMeta(`quick:${uid}`);
      if (sticker) await this.cbStickerPublish(cb, allIds);
      else await this.cbEmojiPublish(cb, allIds);
      return;
    }
    if (action === "puzzle") {
      const id = source(allIds[0]).id;
      const rawBytes = await this.tg.downloadFile(id);
      const info = inspectImageHeader(rawBytes) ?? (await decodeImage(rawBytes)).info;
      await this.openPuzzleConfigurator(cb.message, uid, id, rawBytes, info, false);
    } else if (action === "emoji" || action === "album_emoji") {
      this.storage.deleteMeta(`quick:${uid}`);
      await this.startEmojiSession(cb.message, uid, null, allIds, false);
    } else if (action === "sticker" || action === "album_sticker") {
      this.storage.deleteMeta(`quick:${uid}`);
      await this.startStickerSession(cb.message, uid, null, allIds, false);
    }
    await this.tg.answerCallbackQuery(cb.id);
  }

  // --- Puzzle Studio ---

  private async onPuzzleImage(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    // If user sends an album in puzzle mode, configure only the 1st photo instead of spawning N configurators
    if (message.media_group_id) {
      const seenKey = `pzl_grp:${uid}`;
      if (this.storage.getMeta(seenKey) === message.media_group_id) {
        return;
      }
      this.storage.setMeta(seenKey, message.media_group_id);
    }

    const extracted = await this.extractImageFromMessage(message, true);
    if (extracted.error || !extracted.fileId || !extracted.rawBytes || !extracted.info) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${extracted.error ?? "Не удалось обработать фото."}</blockquote>`,
      });
      return;
    }
    await this.openPuzzleConfigurator(
      message,
      uid,
      extracted.fileId,
      extracted.rawBytes,
      extracted.info,
      false,
    );
  }

  private async openPuzzleConfigurator(
    message: TgMessage,
    userId: number,
    fileId: string,
    rawBytes: Uint8Array,
    info: ImageInfo,
    editExisting: boolean,
  ): Promise<void> {
    const user = this.storage.getUser(userId);
    const { image: decoded } = await decodeImage(rawBytes);
    const trimmed = trimTransparentBorders(decoded);
    const effectiveInfo: ImageInfo = {
      ...info,
      width: trimmed.width,
      height: trimmed.height,
    };
    const [recCols, recRows] = recommendGrid(trimmed.width, trimmed.height);
    const fitMode = user.default_puzzle_fit;
    const seamMode = user.default_puzzle_seam;
    const sharpen = user.sharpen_enabled;

    this.storage.setMeta(
      `last_pzl:${userId}`,
      JSON.stringify({ fileId, info: effectiveInfo }),
    );

    const previewBytes = await renderPuzzlePreviewFromRgba(trimmed, recCols, recRows, {
      fitMode,
      seamMode,
    });
    const caption = puzzleConfigCaption({
      info: effectiveInfo,
      cols: recCols,
      rows: recRows,
      recommended: [recCols, recRows],
      fitMode,
      seamMode,
      sharpen,
    });
    const kb = puzzleConfigKb({
      cols: recCols,
      rows: recRows,
      recCols,
      recRows,
      fitMode,
      seamMode,
      sharpen,
    });

    const sent = editExisting
      ? await this.bannerNav.editOrSendPhotoPreview(
          message,
          previewBytes,
          caption,
          kb,
          "puzzle_preview.png",
        )
      : await this.tg.sendPhoto({
          chatId: message.chat.id,
          photo: { bytes: previewBytes, filename: "puzzle_preview.png", contentType: "image/png" },
          caption,
          replyMarkup: kb,
        });

    this.storage.setFsmState(userId, "puzzle:configuring", {
      file_id: fileId,
      cols: recCols,
      rows: recRows,
      rec_cols: recCols,
      rec_rows: recRows,
      fit_mode: fitMode,
      seam_mode: seamMode,
      sharpen,
      custom_title: null,
      img_w: effectiveInfo.width,
      img_h: effectiveInfo.height,
      img_alpha: effectiveInfo.hasAlpha,
      img_fmt: effectiveInfo.sourceFormat,
      panel_message_id: sent.message_id,
    });
  }

  private async refreshPuzzleConfigurator(
    message: TgMessage,
    userId: number,
    rerenderPreview: boolean,
  ): Promise<boolean> {
    const { data } = this.storage.getFsm(userId);
    const fileId = typeof data.file_id === "string" ? data.file_id : null;
    if (!fileId) return false;

    const cols = Number(data.cols ?? 4);
    const rows = Number(data.rows ?? 4);
    const recCols = Number(data.rec_cols ?? cols);
    const recRows = Number(data.rec_rows ?? rows);
    const fitMode: FitMode = data.fit_mode === "cover" ? "cover" : "fit";
    const seamMode: SeamMode = normalizeSeamMode(data.seam_mode);
    const sharpen = data.sharpen !== false;
    const customTitle = typeof data.custom_title === "string" ? data.custom_title : null;
    const info: ImageInfo = {
      width: Number(data.img_w ?? 1000),
      height: Number(data.img_h ?? 1000),
      hasAlpha: Boolean(data.img_alpha),
      sourceFormat: String(data.img_fmt ?? "PNG"),
    };

    const caption = puzzleConfigCaption({
      info,
      cols,
      rows,
      recommended: [recCols, recRows],
      fitMode,
      seamMode,
      sharpen,
      customTitle,
    });
    const kb = puzzleConfigKb({
      cols,
      rows,
      recCols,
      recRows,
      fitMode,
      seamMode,
      sharpen,
    });

    if (rerenderPreview) {
      const raw = await this.tg.downloadFile(fileId);
      const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode, seamMode });
      await this.bannerNav.editOrSendPhotoPreview(
        message,
        previewBytes,
        caption,
        kb,
        "puzzle_preview.png",
      );
    } else {
      try {
        await this.tg.editMessageCaption({
          chatId: message.chat.id,
          messageId: message.message_id,
          caption,
          replyMarkup: kb,
        });
      } catch {
        const raw = await this.tg.downloadFile(fileId);
        const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode, seamMode });
        await this.bannerNav.editOrSendPhotoPreview(
          message,
          previewBytes,
          caption,
          kb,
          "puzzle_preview.png",
        );
      }
    }
    return true;
  }

  private async cbPuzzleGrid(cb: TgCallbackQuery, cols: number, rows: number): Promise<void> {
    const uid = cb.from.id;
    this.storage.setFsmState(uid, "puzzle:configuring");
    this.storage.updateFsmData(uid, { cols, rows });
    if (cb.message) {
      const ok = await this.refreshPuzzleConfigurator(cb.message, uid, true);
      if (!ok) {
        await this.tg.answerCallbackQuery(cb.id, "Картинка устарела — отправь её снова", true);
        return;
      }
    }
    await this.tg.answerCallbackQuery(cb.id, `Сетка ${cols}×${rows} (${cols * rows} эмодзи)`);
  }

  private async cbPuzzleToggle(cb: TgCallbackQuery, field: string): Promise<void> {
    const uid = cb.from.id;
    const { data } = this.storage.getFsm(uid);
    let rerender = false;
    let toast = "Обновлено";

    if (field === "fit") {
      const nxt: FitMode = data.fit_mode === "cover" ? "fit" : "cover";
      this.storage.updateFsmData(uid, { fit_mode: nxt });
      rerender = true;
      toast = nxt === "fit" ? "Пропорции сохранены (Fit)" : "Заполнение сетки (Crop)";
    } else if (field === "seam") {
      const nxt: SeamMode = nextSeamMode(normalizeSeamMode(data.seam_mode));
      this.storage.updateFsmData(uid, { seam_mode: nxt });
      rerender = true;
      toast =
        nxt === "ios_fix"
          ? "Режим iPhone / iOS (без сдвига строк)"
          : nxt === "seamless"
            ? "Режим ПК / Android (классика 1:1)"
            : "Режим для текста (отступ 3px)";
    } else if (field === "sharpen") {
      const nxt = data.sharpen === false;
      this.storage.updateFsmData(uid, { sharpen: nxt });
      toast = nxt ? "Чёткость HD включена" : "Чёткость HD выключена";
    }

    if (cb.message) {
      const ok = await this.refreshPuzzleConfigurator(cb.message, uid, rerender);
      if (!ok) {
        await this.tg.answerCallbackQuery(cb.id, "Картинка устарела — отправь её снова", true);
        return;
      }
    }
    await this.tg.answerCallbackQuery(cb.id, toast);
  }

  private async onPuzzleCustomGrid(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const { grid, error } = parseGridText(text);
    if (error || !grid) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${error}</blockquote>`,
      });
      return;
    }

    const [cols, rows] = grid;
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);

    const fileId = typeof data.file_id === "string" ? data.file_id : null;
    if (!fileId) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Исходник не найден. Отправь картинку ещё раз.</blockquote>`,
        replyMarkup: backToMenuKb(),
      });
      return;
    }

    const fitMode: FitMode = data.fit_mode === "cover" ? "cover" : "fit";
    const seamMode: SeamMode = normalizeSeamMode(data.seam_mode);
    const sharpen = data.sharpen !== false;
    const recCols = Number(data.rec_cols ?? cols);
    const recRows = Number(data.rec_rows ?? rows);
    const customTitle = typeof data.custom_title === "string" ? data.custom_title : null;
    const info: ImageInfo = {
      width: Number(data.img_w ?? 1000),
      height: Number(data.img_h ?? 1000),
      hasAlpha: Boolean(data.img_alpha),
      sourceFormat: String(data.img_fmt ?? "PNG"),
    };

    const raw = await this.tg.downloadFile(fileId);
    const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode, seamMode });

    if (typeof data.panel_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.panel_message_id);
    }

    const sent = await this.tg.sendPhoto({
      chatId: message.chat.id,
      photo: { bytes: previewBytes, filename: "puzzle_preview.png", contentType: "image/png" },
      caption: puzzleConfigCaption({
        info,
        cols,
        rows,
        recommended: [recCols, recRows],
        fitMode,
        seamMode,
        sharpen,
        customTitle,
      }),
      replyMarkup: puzzleConfigKb({
        cols,
        rows,
        recCols,
        recRows,
        fitMode,
        seamMode,
        sharpen,
      }),
    });

    this.storage.setFsmState(uid, "puzzle:configuring", {
      ...data,
      cols,
      rows,
      prompt_message_id: null,
      panel_message_id: sent.message_id,
    });
  }

  private async onPuzzleTitle(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const title = Array.from(text.trim()).slice(0, 64).join("");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);

    this.storage.setFsmState(uid, "puzzle:configuring", {
      ...data,
      custom_title: title,
      prompt_message_id: null,
    });

    if (typeof data.panel_message_id === "number") {
      const cols = Number(data.cols ?? 4);
      const rows = Number(data.rows ?? 4);
      const recCols = Number(data.rec_cols ?? cols);
      const recRows = Number(data.rec_rows ?? rows);
      const fitMode: FitMode = data.fit_mode === "cover" ? "cover" : "fit";
      const seamMode: SeamMode = normalizeSeamMode(data.seam_mode);
      const sharpen = data.sharpen !== false;
      const info: ImageInfo = {
        width: Number(data.img_w ?? 1000),
        height: Number(data.img_h ?? 1000),
        hasAlpha: Boolean(data.img_alpha),
        sourceFormat: String(data.img_fmt ?? "PNG"),
      };
      try {
        await this.tg.editMessageCaption({
          chatId: message.chat.id,
          messageId: data.panel_message_id,
          caption: puzzleConfigCaption({
            info,
            cols,
            rows,
            recommended: [recCols, recRows],
            fitMode,
            seamMode,
            sharpen,
            customTitle: title,
          }),
          replyMarkup: puzzleConfigKb({
            cols,
            rows,
            recCols,
            recRows,
            fitMode,
            seamMode,
            sharpen,
          }),
        });
        return;
      } catch {
        // fall through
      }
    }

    await this.tg.sendMessage({
      chatId: message.chat.id,
      text: `<blockquote>${E.CHECK.html()} Название пака установлено: <b>${escapeHtml(title)}</b></blockquote>`,
    });
  }

  private async cbPuzzleReslice(cb: TgCallbackQuery): Promise<void> {
    const uid = cb.from.id;
    const rawMeta = this.storage.getMeta(`last_pzl:${uid}`);
    if (!rawMeta || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Исходник не найден — отправь картинку снова", true);
      return;
    }
    const { fileId, info } = JSON.parse(rawMeta) as { fileId: string; info: ImageInfo };
    const rawBytes = await this.tg.downloadFile(fileId);
    await this.openPuzzleConfigurator(cb.message, uid, fileId, rawBytes, info, false);
    await this.tg.answerCallbackQuery(cb.id, "Выбери новую сетку!");
  }

  private async cbPuzzleBuild(cb: TgCallbackQuery): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const { data } = this.storage.getFsm(uid);
    const fileId = typeof data.file_id === "string" ? data.file_id : null;
    if (!fileId) {
      await this.tg.answerCallbackQuery(cb.id, "Картинка не найдена — отправь её заново", true);
      return;
    }

    const cols = Number(data.cols ?? 4);
    const rows = Number(data.rows ?? 4);
    const total = cols * rows;
    const fitMode: FitMode = data.fit_mode === "cover" ? "cover" : "fit";
    const seamMode: SeamMode = normalizeSeamMode(data.seam_mode);
    const sharpen = data.sharpen !== false;
    const customTitle = typeof data.custom_title === "string" ? data.custom_title : null;

    await this.tg.answerCallbackQuery(cb.id, `Собираю пазл ${cols}×${rows}...`);
    const user = this.storage.getUser(uid);
    const progressMsg = await this.tg.sendMessage({
      chatId: cb.message.chat.id,
      text: `<blockquote>${E.LOADING.html()} Нарезаю картинку на ${cols}×${rows} (${total} тайлов)…</blockquote>`,
    });

    this.storage.clearFsm(uid);

    const job: BuildJob = {
      id: `pzl_${uid}_${Date.now()}`,
      userId: uid,
      chatId: cb.message.chat.id,
      kind: "puzzle",
      phase: "prepare",
      progressMessageId: progressMsg.message_id,
      animated: user.animations_enabled,
      effectKey: user.effect_key,
      cols,
      rows,
      fitMode,
      seamMode,
      sharpen,
      customTitle,
      fallbackEmoji: "🧩",
      sourceFileId: fileId,
      totalItems: total,
      processedCount: 0,
      uploadedFileIds: [],
      appendIndex: 0,
      retries: 0,
      createdAt: Date.now(),
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm();
  }

  // --- Emoji Pack Studio ---

  private async startEmojiSession(
    message: TgMessage,
    userId: number,
    targetPackId: number | null,
    initialFileIds: string[],
    editExisting: boolean,
  ): Promise<void> {
    const user = this.storage.getUser(userId);
    this.storage.clearQueue("emj", userId);
    this.storage.clearPendingAlbum(userId);
    let queued = 0;
    for (const fid of initialFileIds.slice(0, MAX_EMOJI_PACK_ITEMS)) {
      queued = this.storage.appendQueue("emj", userId, fid);
    }

    let resolvedPackId = targetPackId;
    let targetTitle: string | null = null;
    let needsRepainting = false;
    if (resolvedPackId !== null) {
      const pack = this.storage.getPack(resolvedPackId, userId);
      if (pack) {
        targetTitle = pack.title;
        needsRepainting = pack.needs_repainting;
      } else {
        resolvedPackId = null;
      }
    }

    const fitMode = user.default_emoji_fit;
    const sharpen = user.sharpen_enabled;
    const fallbackEmoji = "✨";

    const caption = emojiStudioCaption({
      targetTitle,
      queuedCount: queued,
      fitMode,
      needsRepainting,
      sharpen,
      fallbackEmoji,
      customTitle: null,
      isExistingPack: resolvedPackId !== null,
    });
    const kb = emojiStudioKb({
      queuedCount: queued,
      fitMode,
      needsRepainting,
      sharpen,
      isExistingPack: resolvedPackId !== null,
    });

    const panel = editExisting
      ? await this.bannerNav.editOrSendScreen(message, "emoji", caption, kb)
      : await this.bannerNav.sendScreen(message.chat.id, "emoji", caption, kb);

    this.storage.setFsmState(userId, "emoji:collecting", {
      target_pack_id: resolvedPackId,
      target_title: targetTitle,
      fit_mode: fitMode,
      needs_repainting: needsRepainting,
      sharpen,
      fallback_emoji: fallbackEmoji,
      custom_title: null,
      panel_message_id: panel.message_id,
    });
  }

  private async refreshEmojiPanel(
    chatId: number,
    fallbackMessageId: number | null,
    userId: number,
  ): Promise<void> {
    const { data } = this.storage.getFsm(userId);
    const queued = this.storage.countQueue("emj", userId);
    const isExisting = data.target_pack_id !== null && data.target_pack_id !== undefined;
    const caption = emojiStudioCaption({
      targetTitle: typeof data.target_title === "string" ? data.target_title : null,
      queuedCount: queued,
      fitMode: data.fit_mode === "cover" ? "cover" : "fit",
      needsRepainting: Boolean(data.needs_repainting),
      sharpen: data.sharpen !== false,
      fallbackEmoji: String(data.fallback_emoji ?? "✨"),
      manualTag: data.manual_tag === true,
      customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
      isExistingPack: isExisting,
    });
    const kb = emojiStudioKb({
      queuedCount: queued,
      fitMode: data.fit_mode === "cover" ? "cover" : "fit",
      needsRepainting: Boolean(data.needs_repainting),
      sharpen: data.sharpen !== false,
      isExistingPack: isExisting,
    });
    const mid =
      fallbackMessageId ?? (typeof data.panel_message_id === "number" ? data.panel_message_id : null);
    if (!mid) return;
    try {
      await this.tg.editMessageCaption({ chatId, messageId: mid, caption, replyMarkup: kb });
    } catch {
      try {
        await this.tg.editMessageText({ chatId, messageId: mid, text: caption, replyMarkup: kb });
      } catch {
        // ignore unmodified
      }
    }
  }

  private async onEmojiImage(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    const extracted = await this.extractImageFromMessage(message, false);
    if (extracted.error || !extracted.fileId) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${extracted.error ?? "Не удалось добавить изображение."}</blockquote>`,
      });
      return;
    }

    if (this.storage.countQueue("emj", uid) >= MAX_EMOJI_PACK_ITEMS) {
      await this.tg.sendMessage({ chatId: message.chat.id, text: "Пак заполнен. Новый файл не добавлен." });
      return;
    }
    const queued = this.storage.appendQueue("emj", uid, extracted.fileId);
    const { data } = this.storage.getFsm(uid);
    const panelMid = typeof data.panel_message_id === "number" ? data.panel_message_id : null;

    // Clean album receiver: debounce panel refresh until the whole media_group finishes arriving
    if (message.media_group_id) {
      this.storage.upsertPendingAlbum({
        userId: uid,
        chatId: message.chat.id,
        kind: "emoji_panel",
        mediaGroupId: message.media_group_id,
        panelMessageId: panelMid,
        fileId: extracted.fileId,
        flushAt: Date.now() + ALBUM_DEBOUNCE_MS,
        maxItems: MAX_EMOJI_PACK_ITEMS,
      });
      await this.scheduleAlarm(ALBUM_DEBOUNCE_MS);
      return;
    }

    if (panelMid !== null) {
      await this.refreshEmojiPanel(message.chat.id, panelMid, uid);
    } else {
      const isExisting = data.target_pack_id !== null && data.target_pack_id !== undefined;
      const panel = await this.bannerNav.sendScreen(
        message.chat.id,
        "emoji",
        emojiStudioCaption({
          targetTitle: typeof data.target_title === "string" ? data.target_title : null,
          queuedCount: queued,
          fitMode: data.fit_mode === "cover" ? "cover" : "fit",
          needsRepainting: Boolean(data.needs_repainting),
          sharpen: data.sharpen !== false,
          fallbackEmoji: String(data.fallback_emoji ?? "✨"),
          manualTag: data.manual_tag === true,
          customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
          isExistingPack: isExisting,
        }),
        emojiStudioKb({
          queuedCount: queued,
          fitMode: data.fit_mode === "cover" ? "cover" : "fit",
          needsRepainting: Boolean(data.needs_repainting),
          sharpen: data.sharpen !== false,
          isExistingPack: isExisting,
        }),
      );
      this.storage.updateFsmData(uid, { panel_message_id: panel.message_id });
    }
  }

  private async cbEmojiToggle(cb: TgCallbackQuery, field: string): Promise<void> {
    const uid = cb.from.id;
    const { data } = this.storage.getFsm(uid);
    let toast = "Обновлено";
    let showAlert = false;

    if (field === "fit") {
      const nxt: FitMode = data.fit_mode === "cover" ? "fit" : "cover";
      this.storage.updateFsmData(uid, { fit_mode: nxt });
      toast = nxt === "fit" ? "Вписать с пропорциями" : "Заполнить квадрат (Crop)";
    } else if (field === "sharpen") {
      const nxt = data.sharpen === false;
      this.storage.updateFsmData(uid, { sharpen: nxt });
      toast = nxt ? "Чёткость HD включена" : "Чёткость HD выключена";
    } else if (field === "repaint") {
      const nxt = !Boolean(data.needs_repainting);
      this.storage.updateFsmData(uid, { needs_repainting: nxt });
      if (nxt) {
        toast =
          "Внимание: монохром-маска перекрашивает ВСЮ картинку в один сплошной цвет (белый/акцент). Используй только для плоских контурных иконок! Для цветных логотипов и фото оставь Выкл.";
        showAlert = true;
      } else {
        toast = "Оригинальные цвета включены";
      }
    }

    if (cb.message) {
      await this.refreshEmojiPanel(cb.message.chat.id, cb.message.message_id, uid);
    }
    await this.tg.answerCallbackQuery(cb.id, toast, showAlert);
  }

  private async onEmojiTitle(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const title = Array.from(text.trim()).slice(0, 64).join("");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.setFsmState(uid, "emoji:collecting", {
      ...data,
      custom_title: title,
      prompt_message_id: null,
    });
    await this.refreshEmojiPanel(message.chat.id, null, uid);
  }

  private async onEmojiTag(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const tag = extractEmojiTag(text, "✨");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.setFsmState(uid, "emoji:collecting", {
      ...data,
      fallback_emoji: tag,
      manual_tag: true,
      prompt_message_id: null,
    });
    await this.refreshEmojiPanel(message.chat.id, null, uid);
  }

  private async cbEmojiPublish(cb: TgCallbackQuery, instant?: string[]): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const fileIds = instant ?? ordered(this.storage.readQueue("emj", uid));
    if (fileIds.length === 0) {
      await this.tg.answerCallbackQuery(cb.id, "Сначала отправь хотя бы одну картинку!", true);
      return;
    }

    const data: Record<string, unknown> = instant ? {} : this.storage.getFsm(uid).data;
    const targetPackId = typeof data.target_pack_id === "number" ? data.target_pack_id : null;
    const targetPack = targetPackId ? this.storage.getPack(targetPackId, uid) : null;
    if (targetPack && targetPack.items_count + fileIds.length > MAX_EMOJI_PACK_ITEMS) {
      const left = Math.max(0, MAX_EMOJI_PACK_ITEMS - targetPack.items_count);
      await this.tg.answerCallbackQuery(
        cb.id,
        `В паке осталось места на ${left} эмодзи (максимум 200).`,
        true,
      );
      return;
    }

    await this.tg.answerCallbackQuery(cb.id, "Создаю премиум-эмодзи...");
    const user = this.storage.getUser(uid);
    const progressMsg = await this.tg.sendMessage({
      chatId: cb.message.chat.id,
      text: `<blockquote>${E.LOADING.html()} Подготавливаю ${fileIds.length} эмодзи…</blockquote>`,
    });

    this.storage.clearQueue("emj", uid);
    if (!instant) this.storage.clearPendingAlbum(uid);
    this.storage.clearFsm(uid);

    const job: BuildJob = {
      id: `emj_${uid}_${Date.now()}`,
      userId: uid,
      chatId: cb.message.chat.id,
      kind: "emoji",
      phase: "upload",
      progressMessageId: progressMsg.message_id,
      animated: user.animations_enabled,
      effectKey: user.effect_key,
      fitMode: data.fit_mode === "cover" ? "cover" : "fit",
      sharpen: data.sharpen !== false,
      needsRepainting: Boolean(data.needs_repainting),
      fallbackEmoji: String(data.fallback_emoji ?? "✨"),
      manualTag: data.manual_tag === true,
      customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
      targetPackId: targetPack ? targetPack.id : null,
      targetShortName: targetPack ? targetPack.short_name : null,
      targetTitle: targetPack ? targetPack.title : null,
      queueFileIds: fileIds,
      totalItems: fileIds.length,
      processedCount: 0,
      uploadedFileIds: [],
      appendIndex: 0,
      retries: 0,
      createdAt: Date.now(),
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm();
  }

  // --- Sticker Pack Studio ---

  private async startStickerSession(
    message: TgMessage,
    userId: number,
    targetPackId: number | null,
    initialFileIds: string[],
    editExisting: boolean,
  ): Promise<void> {
    const user = this.storage.getUser(userId);
    this.storage.clearQueue("stk", userId);
    this.storage.clearPendingAlbum(userId);
    let queued = 0;
    for (const fid of initialFileIds.slice(0, MAX_STICKER_PACK_ITEMS)) {
      queued = this.storage.appendQueue("stk", userId, fid);
    }

    let resolvedPackId = targetPackId;
    let targetTitle: string | null = null;
    if (resolvedPackId !== null) {
      const pack = this.storage.getPack(resolvedPackId, userId);
      if (pack) {
        targetTitle = pack.title;
      } else {
        resolvedPackId = null;
      }
    }

    const outlinePx = user.sticker_outline;
    const rounded = user.sticker_rounded;
    const shadow = user.sticker_shadow;
    const squareFit = user.sticker_square;
    const fallbackEmoji = "🎨";

    const caption = stickerStudioCaption({
      targetTitle,
      queuedCount: queued,
      outlinePx,
      rounded,
      shadow,
      squareFit,
      fallbackEmoji,
      customTitle: null,
    });
    const kb = stickerStudioKb({
      queuedCount: queued,
      outlinePx,
      rounded,
      shadow,
      squareFit,
      isExistingPack: resolvedPackId !== null,
    });

    const panel = editExisting
      ? await this.bannerNav.editOrSendScreen(message, "sticker", caption, kb)
      : await this.bannerNav.sendScreen(message.chat.id, "sticker", caption, kb);

    this.storage.setFsmState(userId, "sticker:collecting", {
      target_pack_id: resolvedPackId,
      target_title: targetTitle,
      outline_px: outlinePx,
      rounded,
      shadow,
      square_fit: squareFit,
      fallback_emoji: fallbackEmoji,
      custom_title: null,
      panel_message_id: panel.message_id,
    });
  }

  private async refreshStickerPanel(
    chatId: number,
    fallbackMessageId: number | null,
    userId: number,
  ): Promise<void> {
    const { data } = this.storage.getFsm(userId);
    const queued = this.storage.countQueue("stk", userId);
    const isExisting = data.target_pack_id !== null && data.target_pack_id !== undefined;
    const caption = stickerStudioCaption({
      targetTitle: typeof data.target_title === "string" ? data.target_title : null,
      queuedCount: queued,
      outlinePx: Number(data.outline_px ?? 0),
      rounded: Boolean(data.rounded),
      shadow: Boolean(data.shadow),
      squareFit: Boolean(data.square_fit),
      fallbackEmoji: String(data.fallback_emoji ?? "🎨"),
      manualTag: data.manual_tag === true,
      customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
    });
    const kb = stickerStudioKb({
      queuedCount: queued,
      outlinePx: Number(data.outline_px ?? 0),
      rounded: Boolean(data.rounded),
      shadow: Boolean(data.shadow),
      squareFit: Boolean(data.square_fit),
      isExistingPack: isExisting,
    });
    const mid =
      fallbackMessageId ?? (typeof data.panel_message_id === "number" ? data.panel_message_id : null);
    if (!mid) return;
    try {
      await this.tg.editMessageCaption({ chatId, messageId: mid, caption, replyMarkup: kb });
    } catch {
      try {
        await this.tg.editMessageText({ chatId, messageId: mid, text: caption, replyMarkup: kb });
      } catch {
        // ignore unmodified
      }
    }
  }

  private async onStickerImage(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    const extracted = await this.extractImageFromMessage(message, false);
    if (extracted.error || !extracted.fileId) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${extracted.error ?? "Не удалось добавить изображение."}</blockquote>`,
      });
      return;
    }

    if (this.storage.countQueue("stk", uid) >= MAX_STICKER_PACK_ITEMS) {
      await this.tg.sendMessage({ chatId: message.chat.id, text: "Пак заполнен. Новый файл не добавлен." });
      return;
    }
    const queued = this.storage.appendQueue("stk", uid, extracted.fileId);
    const { data } = this.storage.getFsm(uid);
    const panelMid = typeof data.panel_message_id === "number" ? data.panel_message_id : null;

    if (message.media_group_id) {
      this.storage.upsertPendingAlbum({
        userId: uid,
        chatId: message.chat.id,
        kind: "sticker_panel",
        mediaGroupId: message.media_group_id,
        panelMessageId: panelMid,
        fileId: extracted.fileId,
        flushAt: Date.now() + ALBUM_DEBOUNCE_MS,
        maxItems: MAX_STICKER_PACK_ITEMS,
      });
      await this.scheduleAlarm(ALBUM_DEBOUNCE_MS);
      return;
    }

    if (panelMid !== null) {
      await this.refreshStickerPanel(message.chat.id, panelMid, uid);
    } else {
      const isExisting = data.target_pack_id !== null && data.target_pack_id !== undefined;
      const panel = await this.bannerNav.sendScreen(
        message.chat.id,
        "sticker",
        stickerStudioCaption({
          targetTitle: typeof data.target_title === "string" ? data.target_title : null,
          queuedCount: queued,
          outlinePx: Number(data.outline_px ?? 0),
          rounded: Boolean(data.rounded),
          shadow: Boolean(data.shadow),
          squareFit: Boolean(data.square_fit),
          fallbackEmoji: String(data.fallback_emoji ?? "🎨"),
          manualTag: data.manual_tag === true,
          customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
        }),
        stickerStudioKb({
          queuedCount: queued,
          outlinePx: Number(data.outline_px ?? 0),
          rounded: Boolean(data.rounded),
          shadow: Boolean(data.shadow),
          squareFit: Boolean(data.square_fit),
          isExistingPack: isExisting,
        }),
      );
      this.storage.updateFsmData(uid, { panel_message_id: panel.message_id });
    }
  }

  private async cbStickerToggle(cb: TgCallbackQuery, field: string): Promise<void> {
    const uid = cb.from.id;
    const { data } = this.storage.getFsm(uid);
    let toast = "Обновлено";

    if (field === "outline") {
      const cur = Number(data.outline_px ?? 0);
      const idx = OUTLINE_CYCLE.indexOf(cur);
      const nxt = idx >= 0 ? OUTLINE_CYCLE[(idx + 1) % OUTLINE_CYCLE.length] : 0;
      this.storage.updateFsmData(uid, { outline_px: nxt });
      toast = nxt === 0 ? "Обводка выключена" : `Белая обводка ${nxt}px`;
    } else if (field === "rounded") {
      const nxt = !Boolean(data.rounded);
      this.storage.updateFsmData(uid, { rounded: nxt });
      toast = nxt ? "Скругление включено" : "Скругление выключено";
    } else if (field === "shadow") {
      const nxt = !Boolean(data.shadow);
      this.storage.updateFsmData(uid, { shadow: nxt });
      toast = nxt ? "Мягкая тень включена" : "Тень выключена";
    } else if (field === "square") {
      const nxt = !Boolean(data.square_fit);
      this.storage.updateFsmData(uid, { square_fit: nxt });
      toast = nxt ? "Квадрат 512×512" : "По исходным пропорциям";
    }

    if (cb.message) {
      await this.refreshStickerPanel(cb.message.chat.id, cb.message.message_id, uid);
    }
    await this.tg.answerCallbackQuery(cb.id, toast);
  }

  private async onStickerTitle(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const title = Array.from(text.trim()).slice(0, 64).join("");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.setFsmState(uid, "sticker:collecting", {
      ...data,
      custom_title: title,
      prompt_message_id: null,
    });
    await this.refreshStickerPanel(message.chat.id, null, uid);
  }

  private async onStickerTag(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const tag = extractEmojiTag(text, "🎨");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.setFsmState(uid, "sticker:collecting", {
      ...data,
      fallback_emoji: tag,
      manual_tag: true,
      prompt_message_id: null,
    });
    await this.refreshStickerPanel(message.chat.id, null, uid);
  }

  private async cbStickerPublish(cb: TgCallbackQuery, instant?: string[]): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const fileIds = instant ?? ordered(this.storage.readQueue("stk", uid));
    if (fileIds.length === 0) {
      await this.tg.answerCallbackQuery(cb.id, "Сначала отправь хотя бы одну картинку!", true);
      return;
    }

    const data: Record<string, unknown> = instant ? {} : this.storage.getFsm(uid).data;
    const targetPackId = typeof data.target_pack_id === "number" ? data.target_pack_id : null;
    const targetPack = targetPackId ? this.storage.getPack(targetPackId, uid) : null;
    if (targetPack && targetPack.items_count + fileIds.length > MAX_STICKER_PACK_ITEMS) {
      const left = Math.max(0, MAX_STICKER_PACK_ITEMS - targetPack.items_count);
      await this.tg.answerCallbackQuery(
        cb.id,
        `В стикерпаке осталось места на ${left} стикеров (максимум 120).`,
        true,
      );
      return;
    }

    await this.tg.answerCallbackQuery(cb.id, "Собираю стикерпак...");
    const user = this.storage.getUser(uid);
    const progressMsg = await this.tg.sendMessage({
      chatId: cb.message.chat.id,
      text: `<blockquote>${E.LOADING.html()} Обрабатываю ${fileIds.length} стикеров в исходном качестве…</blockquote>`,
    });

    this.storage.clearQueue("stk", uid);
    if (!instant) this.storage.clearPendingAlbum(uid);
    this.storage.clearFsm(uid);

    const job: BuildJob = {
      id: `stk_${uid}_${Date.now()}`,
      userId: uid,
      chatId: cb.message.chat.id,
      kind: "sticker",
      phase: "upload",
      progressMessageId: progressMsg.message_id,
      animated: user.animations_enabled,
      effectKey: user.effect_key,
      outlinePx: Number(data.outline_px ?? 0),
      rounded: Boolean(data.rounded),
      shadow: Boolean(data.shadow),
      squareFit: Boolean(data.square_fit),
      fallbackEmoji: String(data.fallback_emoji ?? "🎨"),
      manualTag: data.manual_tag === true,
      customTitle: typeof data.custom_title === "string" ? data.custom_title : null,
      targetPackId: targetPack ? targetPack.id : null,
      targetShortName: targetPack ? targetPack.short_name : null,
      targetTitle: targetPack ? targetPack.title : null,
      queueFileIds: fileIds,
      totalItems: fileIds.length,
      processedCount: 0,
      uploadedFileIds: [],
      appendIndex: 0,
      retries: 0,
      createdAt: Date.now(),
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm();
  }

  // --- Text Emoji Banner Studio ---

  private async onBannerText(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const cleaned = text.trim().slice(0, 60);
    if (!cleaned) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Пришли хотя бы 1 символ для баннера (например: <code>ПРАЙС</code>).</blockquote>`,
      });
      return;
    }

    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }

    const user = this.storage.getUser(uid);
    const style = normalizeBannerStyle(data.style);
    const [cols, rows] = recommendBannerGrid(cleaned);
    const seamMode = user.default_puzzle_seam;
    const customTitle = typeof data.custom_title === "string" ? data.custom_title : null;

    const previewBytes = await renderTextBannerPreview(cleaned, cols, rows, { style, seamMode });
    const caption = bannerStudioCaption({
      text: cleaned,
      style,
      cols,
      rows,
      seamMode,
      customTitle,
    });
    const kb = bannerStudioKb({ style, cols, rows, seamMode });

    const sent = await this.tg.sendPhoto({
      chatId: message.chat.id,
      photo: { bytes: previewBytes, filename: "banner_preview.png", contentType: "image/png" },
      caption,
      replyMarkup: kb,
    });

    this.storage.setFsmState(uid, "banner:configuring", {
      banner_text: cleaned,
      style,
      cols,
      rows,
      seam_mode: seamMode,
      custom_title: customTitle,
      panel_message_id: sent.message_id,
      prompt_message_id: null,
    });
  }

  private async onBannerTitle(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const title = Array.from(text.trim()).slice(0, 64).join("");
    const { data } = this.storage.getFsm(uid);
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);

    this.storage.setFsmState(uid, "banner:configuring", {
      ...data,
      custom_title: title || null,
      prompt_message_id: null,
    });

    if (typeof data.panel_message_id === "number" && typeof data.banner_text === "string") {
      const style = normalizeBannerStyle(data.style);
      const cols = Number(data.cols ?? 4);
      const rows = Number(data.rows ?? 1);
      const seamMode = normalizeSeamMode(data.seam_mode);
      try {
        await this.tg.editMessageCaption({
          chatId: message.chat.id,
          messageId: data.panel_message_id,
          caption: bannerStudioCaption({
            text: data.banner_text,
            style,
            cols,
            rows,
            seamMode,
            customTitle: title || null,
          }),
          replyMarkup: bannerStudioKb({ style, cols, rows, seamMode }),
        });
        return;
      } catch {
        // ignore if unchanged
      }
    }
  }

  private async refreshBannerStudio(message: TgMessage, userId: number): Promise<boolean> {
    const { data } = this.storage.getFsm(userId);
    const bannerText = typeof data.banner_text === "string" ? data.banner_text : null;
    if (!bannerText) return false;
    const style = normalizeBannerStyle(data.style);
    const cols = Number(data.cols ?? 4);
    const rows = Number(data.rows ?? 1);
    const seamMode = normalizeSeamMode(data.seam_mode);
    const customTitle = typeof data.custom_title === "string" ? data.custom_title : null;

    const previewBytes = await renderTextBannerPreview(bannerText, cols, rows, {
      style,
      seamMode,
    });
    const caption = bannerStudioCaption({
      text: bannerText,
      style,
      cols,
      rows,
      seamMode,
      customTitle,
    });
    const kb = bannerStudioKb({ style, cols, rows, seamMode });
    await this.bannerNav.editOrSendPhotoPreview(
      message,
      previewBytes,
      caption,
      kb,
      "banner_preview.png",
    );
    return true;
  }

  private async cbBannerRoute(cb: TgCallbackQuery, data: string): Promise<void> {
    const uid = cb.from.id;
    const msg = cb.message;
    const fsm = this.storage.getFsm(uid);

    if (data.startsWith("bnr:style:")) {
      const nextStyle = normalizeBannerStyle(data.split(":")[2]);
      this.storage.setFsmState(uid, "banner:configuring", {
        ...fsm.data,
        style: nextStyle,
      });
      if (msg) {
        const ok = await this.refreshBannerStudio(msg, uid);
        if (!ok) {
          await this.tg.answerCallbackQuery(cb.id, "Отправь текст баннера заново", true);
          return;
        }
      }
      await this.tg.answerCallbackQuery(cb.id, "Стиль обновлён!");
      return;
    }

    if (data.startsWith("bnr:grid:")) {
      const parts = data.split(":");
      const cols = Math.max(2, Math.min(8, Number(parts[2] || 4)));
      const rows = Math.max(1, Math.min(3, Number(parts[3] || 1)));
      this.storage.setFsmState(uid, "banner:configuring", {
        ...fsm.data,
        cols,
        rows,
      });
      if (msg) {
        const ok = await this.refreshBannerStudio(msg, uid);
        if (!ok) {
          await this.tg.answerCallbackQuery(cb.id, "Отправь текст баннера заново", true);
          return;
        }
      }
      await this.tg.answerCallbackQuery(cb.id, `Сетка ${cols}×${rows}`);
      return;
    }

    if (data === "bnr:toggle:seam") {
      const nxt = nextSeamMode(normalizeSeamMode(fsm.data.seam_mode));
      this.storage.setFsmState(uid, "banner:configuring", {
        ...fsm.data,
        seam_mode: nxt,
      });
      if (msg) {
        const ok = await this.refreshBannerStudio(msg, uid);
        if (!ok) {
          await this.tg.answerCallbackQuery(cb.id, "Отправь текст баннера заново", true);
          return;
        }
      }
      await this.tg.answerCallbackQuery(cb.id, "Режим швов обновлён");
      return;
    }

    if (data === "bnr:text") {
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.KEYBOARD.html()} Введи новый текст для баннера (1–2 строки):</blockquote>`,
        });
        this.storage.setFsmState(uid, "banner:waiting_text", {
          ...fsm.data,
          prompt_message_id: prompt.message_id,
        });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "bnr:title") {
      if (msg) {
        const prompt = await this.tg.sendMessage({
          chatId: msg.chat.id,
          text: `<blockquote>${E.PENCIL.html()} Введи название эмодзи-пака для баннера (до 64 символов):</blockquote>`,
        });
        this.storage.setFsmState(uid, "banner:waiting_title", {
          ...fsm.data,
          prompt_message_id: prompt.message_id,
        });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "bnr:build") {
      await this.cbBannerBuild(cb);
      return;
    }

    await this.tg.answerCallbackQuery(cb.id);
  }

  private async cbBannerBuild(cb: TgCallbackQuery): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const { data } = this.storage.getFsm(uid);
    const bannerText = typeof data.banner_text === "string" ? data.banner_text : null;
    if (!bannerText) {
      await this.tg.answerCallbackQuery(cb.id, "Текст баннера не найден — введи заново", true);
      return;
    }

    const style: BannerStyleKey = normalizeBannerStyle(data.style);
    const cols = Number(data.cols ?? 4);
    const rows = Number(data.rows ?? 1);
    const total = cols * rows;
    const seamMode = normalizeSeamMode(data.seam_mode);
    const defaultTitle = `Баннер: ${bannerText.replace(/\n/g, " ").slice(0, 48)}`;
    const customTitle =
      typeof data.custom_title === "string" && data.custom_title.trim()
        ? data.custom_title.trim().slice(0, 64)
        : defaultTitle;

    await this.tg.answerCallbackQuery(cb.id, `Собираю баннер ${cols}×${rows}...`);
    const user = this.storage.getUser(uid);
    const progressMsg = await this.tg.sendMessage({
      chatId: cb.message.chat.id,
      text: `<blockquote>${E.LOADING.html()} Рендерю текстовый баннер ${cols}×${rows} (${total} эмодзи)…</blockquote>`,
    });

    const canvas = renderTextBannerCanvas(bannerText, cols, rows, { style, seamMode });
    this.storage.clearFsm(uid);

    const jobId = `bnr_${uid}_${Date.now()}`;
    this.storage.saveJobBlob(
      jobId,
      new Uint8Array(canvas.data.buffer, canvas.data.byteOffset, canvas.data.byteLength),
    );

    const job: BuildJob = {
      id: jobId,
      userId: uid,
      chatId: cb.message.chat.id,
      kind: "puzzle",
      phase: "upload",
      progressMessageId: progressMsg.message_id,
      animated: user.animations_enabled,
      effectKey: user.effect_key,
      cols,
      rows,
      fitMode: "cover",
      seamMode,
      sharpen: false,
      customTitle,
      fallbackEmoji: "🔤",
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      totalItems: total,
      processedCount: 0,
      uploadedFileIds: [],
      appendIndex: 0,
      retries: 0,
      createdAt: Date.now(),
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm(25);
  }

  // --- Packs Manager & Pack Editor ---

  private async renderPacksPage(
    message: TgMessage,
    userId: number,
    filterType: string,
    page: number,
    editExisting: boolean,
  ): Promise<void> {
    const dbFilter: PackType | null =
      filterType === "puzzle" || filterType === "emoji" || filterType === "sticker"
        ? filterType
        : null;
    const total = this.storage.countPacks(userId, dbFilter);
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const packs = this.storage.listPacks(userId, {
      packType: dbFilter,
      limit: PAGE_SIZE,
      offset: safePage * PAGE_SIZE,
    });

    const caption = packsListCaption(filterType, total, safePage, totalPages);
    const kb = packsListKb(packs, filterType, safePage, totalPages);
    const banner: BannerName =
      filterType === "puzzle"
        ? "puzzle"
        : filterType === "emoji"
          ? "emoji"
          : filterType === "sticker"
            ? "sticker"
            : "home";

    if (editExisting) {
      await this.bannerNav.editOrSendScreen(message, banner, caption, kb);
    } else {
      await this.bannerNav.sendScreen(message.chat.id, banner, caption, kb);
    }
  }

  private async renderPackEditor(
    message: TgMessage,
    userId: number,
    packId: number,
    page: number,
  ): Promise<boolean> {
    const pack = this.storage.getPack(packId, userId);
    if (!pack) return false;

    const set = await this.tg.getStickerSet(pack.short_name);
    const emojiIds =
      pack.pack_type !== "sticker"
        ? set.stickers
            .map((s) => s.custom_emoji_id)
            .filter((id): id is string => Boolean(id))
        : set.stickers.map((s) => s.file_id).filter(Boolean);
    this.storage.updatePackItems(pack.id, set.stickers.length, emojiIds);
    const freshPack = this.storage.getPack(pack.id, userId) ?? pack;

    const total = set.stickers.length;
    const totalPages = Math.max(1, Math.ceil(total / EDITOR_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const offset = safePage * EDITOR_PAGE_SIZE;
    const slice = set.stickers.slice(offset, offset + EDITOR_PAGE_SIZE);

    const items = slice.map((st, idx) => ({
      index: offset + idx,
      emoji: st.emoji || "⭐",
    }));
    const previewEmojiItems = slice.map((st, idx) => ({
      index: offset + idx,
      emojiId: st.custom_emoji_id,
      fallback: st.emoji || "⭐",
    }));

    const banner: BannerName =
      freshPack.pack_type === "puzzle"
        ? "puzzle"
        : freshPack.pack_type === "emoji"
          ? "emoji"
          : "sticker";

    await this.bannerNav.editOrSendScreen(
      message,
      banner,
      packEditorCaption({
        pack: freshPack,
        total,
        page: safePage,
        totalPages,
        previewEmojiItems,
      }),
      packEditorKb({
        pack: freshPack,
        items,
        page: safePage,
        totalPages,
      }),
    );
    return true;
  }

  private async cbPackEdit(cb: TgCallbackQuery, packId: number, page: number): Promise<void> {
    const uid = cb.from.id;
    this.storage.clearFsm(uid);
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    try {
      const ok = await this.renderPackEditor(cb.message, uid, packId, page);
      if (!ok) {
        await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
        return;
      }
      await this.tg.answerCallbackQuery(cb.id);
    } catch (err) {
      const msg = err instanceof TelegramApiError ? err.description : String(err);
      await this.tg.answerCallbackQuery(cb.id, `Не удалось загрузить пак: ${msg.slice(0, 120)}`, true);
    }
  }

  private async cbPackItem(
    cb: TgCallbackQuery,
    packId: number,
    index: number,
    page: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    const set = await this.tg.getStickerSet(pack.short_name);
    if (index < 0 || index >= set.stickers.length) {
      await this.renderPackEditor(cb.message, uid, packId, page);
      await this.tg.answerCallbackQuery(cb.id, "Элемент обновился — список синхронизирован");
      return;
    }
    const item = set.stickers[index];
    const banner: BannerName = pack.pack_type === "sticker" ? "sticker" : "emoji";
    await this.bannerNav.editOrSendScreen(
      cb.message,
      banner,
      packItemDetailCaption({
        pack,
        index,
        total: set.stickers.length,
        emoji: item.emoji || "⭐",
        customEmojiId: item.custom_emoji_id,
      }),
      packItemDetailKb({
        packId: pack.id,
        index,
        total: set.stickers.length,
        page,
        isSticker: pack.pack_type === "sticker",
      }),
    );
    await this.tg.answerCallbackQuery(cb.id);
  }

  private async cbPackItemMove(
    cb: TgCallbackQuery,
    packId: number,
    fromIdx: number,
    toIdx: number,
    page: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    const set = await this.tg.getStickerSet(pack.short_name);
    if (fromIdx < 0 || fromIdx >= set.stickers.length) {
      await this.tg.answerCallbackQuery(cb.id, "Элемент не найден", true);
      return;
    }
    const clampedTo = Math.max(0, Math.min(set.stickers.length - 1, toIdx));
    await this.tg.setStickerPositionInSet(set.stickers[fromIdx].file_id, clampedTo);

    const updatedSet = await this.tg.getStickerSet(pack.short_name);
    const emojiIds =
      pack.pack_type !== "sticker"
        ? updatedSet.stickers
            .map((s) => s.custom_emoji_id)
            .filter((id): id is string => Boolean(id))
        : updatedSet.stickers.map((s) => s.file_id).filter(Boolean);
    this.storage.updatePackItems(pack.id, updatedSet.stickers.length, emojiIds);

    const newPage = Math.floor(clampedTo / EDITOR_PAGE_SIZE);
    const moved = updatedSet.stickers[clampedTo];
    const banner: BannerName = pack.pack_type === "sticker" ? "sticker" : "emoji";
    if (moved) {
      await this.bannerNav.editOrSendScreen(
        cb.message,
        banner,
        packItemDetailCaption({
          pack,
          index: clampedTo,
          total: updatedSet.stickers.length,
          emoji: moved.emoji || "⭐",
          customEmojiId: moved.custom_emoji_id,
        }),
        packItemDetailKb({
          packId: pack.id,
          index: clampedTo,
          total: updatedSet.stickers.length,
          page: newPage,
          isSticker: pack.pack_type === "sticker",
        }),
      );
    } else {
      await this.renderPackEditor(cb.message, uid, packId, page);
    }
    await this.tg.answerCallbackQuery(cb.id, `Перемещено на позицию #${clampedTo + 1}`);
  }

  private async cbPackItemTagPrompt(
    cb: TgCallbackQuery,
    packId: number,
    index: number,
    page: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    const prompt = await this.tg.sendMessage({
      chatId: cb.message.chat.id,
      text: `<blockquote>${E.EDIT_EMOJI.html()} Отправь новый обычный эмодзи-тег для элемента <b>#${index + 1}</b> (например, 🔥, 💎 или 😎):</blockquote>`,
    });
    this.storage.setFsmState(uid, "packs:waiting_item_tag", {
      pack_id: packId,
      item_index: index,
      page,
      prompt_message_id: prompt.message_id,
    });
    await this.tg.answerCallbackQuery(cb.id);
  }

  private async onPackItemTag(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const { data } = this.storage.getFsm(uid);
    const packId = typeof data.pack_id === "number" ? data.pack_id : null;
    const index = typeof data.item_index === "number" ? data.item_index : 0;
    const page = typeof data.page === "number" ? data.page : 0;

    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.clearFsm(uid);

    if (!packId) return;
    const pack = this.storage.getPack(packId, uid);
    if (!pack) return;

    const tag = extractEmojiTag(text, "⭐");
    try {
      const set = await this.tg.getStickerSet(pack.short_name);
      const item = set.stickers[index];
      if (!item) {
        await this.tg.sendMessage({
          chatId: message.chat.id,
          text: `<blockquote>${E.WARNING.html()} Элемент #${index + 1} не найден в паке.</blockquote>`,
        });
        return;
      }
      await this.tg.setStickerEmojiList(item.file_id, [tag]);
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.CHECK.html()} Тег элемента <b>#${index + 1}</b> обновлён на <b>${escapeHtml(tag)}</b>!</blockquote>`,
        replyMarkup: packItemDetailKb({
          packId: pack.id,
          index,
          total: set.stickers.length,
          page,
          isSticker: pack.pack_type === "sticker",
        }),
      });
    } catch (err) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Не удалось обновить тег: <code>${escapeHtml(String(err))}</code></blockquote>`,
      });
    }
  }

  private async cbPackItemDelete(
    cb: TgCallbackQuery,
    packId: number,
    index: number,
    page: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    const set = await this.tg.getStickerSet(pack.short_name);
    if (set.stickers.length <= 1) {
      await this.tg.answerCallbackQuery(
        cb.id,
        "Нельзя удалить последний элемент — используй «Удалить весь пак».",
        true,
      );
      return;
    }
    if (index < 0 || index >= set.stickers.length) {
      await this.renderPackEditor(cb.message, uid, packId, page);
      await this.tg.answerCallbackQuery(cb.id, "Список обновлён");
      return;
    }
    await this.tg.deleteStickerFromSet(set.stickers[index].file_id);
    await this.renderPackEditor(cb.message, uid, packId, page);
    await this.tg.answerCallbackQuery(cb.id, `Элемент #${index + 1} удалён!`);
  }

  private async cbPackItemShow(
    cb: TgCallbackQuery,
    packId: number,
    index: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    const set = await this.tg.getStickerSet(pack.short_name);
    const item = set.stickers[index];
    if (!item) {
      await this.tg.answerCallbackQuery(cb.id, "Стикер не найден", true);
      return;
    }
    await this.tg.sendSticker({ chatId: cb.message.chat.id, sticker: item.file_id });
    await this.tg.answerCallbackQuery(cb.id, `Стикер #${index + 1} отправлен`);
  }

  private async cbPackItemThumb(
    cb: TgCallbackQuery,
    packId: number,
    index: number,
  ): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message || pack.pack_type === "sticker") {
      await this.tg.answerCallbackQuery(cb.id, "Доступно только для эмодзи-паков", true);
      return;
    }
    const set = await this.tg.getStickerSet(pack.short_name);
    const item = set.stickers[index];
    if (!item?.custom_emoji_id) {
      await this.tg.answerCallbackQuery(cb.id, "Эмодзи не найден", true);
      return;
    }
    try {
      await this.tg.setCustomEmojiStickerSetThumbnail(pack.short_name, item.custom_emoji_id);
      await this.tg.answerCallbackQuery(cb.id, `Эмодзи #${index + 1} установлен обложкой пака!`);
    } catch (err) {
      await this.tg.answerCallbackQuery(
        cb.id,
        `Ошибка обложки: ${String(err).slice(0, 120)}`,
        true,
      );
    }
  }

  private async cbPackThumbPrompt(cb: TgCallbackQuery, packId: number): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    this.storage.setFsmState(uid, "packs:waiting_thumb", {
      thumb_pack_id: packId,
      panel_message_id: cb.message.message_id,
    });
    const banner: BannerName =
      pack.pack_type === "puzzle" ? "puzzle" : pack.pack_type === "emoji" ? "emoji" : "sticker";
    await this.bannerNav.editOrSendScreen(
      cb.message,
      banner,
      packThumbPromptCaption(pack),
      packThumbPromptKb(packId),
    );
    await this.tg.answerCallbackQuery(cb.id);
  }

  private async onPackThumbImage(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    const { data } = this.storage.getFsm(uid);
    const packId = typeof data.thumb_pack_id === "number" ? data.thumb_pack_id : null;
    if (!packId) {
      this.storage.clearFsm(uid);
      return;
    }
    const pack = this.storage.getPack(packId, uid);
    if (!pack) {
      this.storage.clearFsm(uid);
      return;
    }

    const extracted = await this.extractImageFromMessage(message, true);
    if (extracted.error || !extracted.rawBytes) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} ${extracted.error ?? "Не удалось прочитать картинку."}</blockquote>`,
      });
      return;
    }

    try {
      const thumbAsset = await makeCustomEmoji(extracted.rawBytes, {
        fitMode: "fit",
        sharpen: true,
        stem: "thumb",
      });
      const upload = {
        bytes: thumbAsset.data,
        filename: thumbAsset.filename,
        contentType: thumbAsset.mimeExt === "png" ? "image/png" : "image/webp",
      };

      if (pack.pack_type === "sticker") {
        await this.tg.setStickerSetThumbnail({
          name: pack.short_name,
          userId: uid,
          thumbnail: upload,
          format: "static",
        });
      } else {
        // Telegram requires setCustomEmojiStickerSetThumbnail(name, custom_emoji_id) for custom_emoji packs
        const uploaded = await this.tg.uploadStickerFile(uid, upload, "static");
        await this.tg.addStickerToSet({
          userId: uid,
          name: pack.short_name,
          sticker: {
            sticker: uploaded.file_id,
            format: "static",
            emoji_list: ["⭐"],
          },
        });
        const set = await this.tg.getStickerSet(pack.short_name);
        const emojiIds = set.stickers
          .map((s) => s.custom_emoji_id)
          .filter((id): id is string => Boolean(id));
        const newThumbEmojiId = emojiIds[emojiIds.length - 1];
        if (!newThumbEmojiId) {
          throw new Error("Не удалось получить ID добавленного эмодзи для обложки");
        }
        await this.tg.setCustomEmojiStickerSetThumbnail(pack.short_name, newThumbEmojiId);
        this.storage.updatePackItems(pack.id, set.stickers.length, emojiIds);
      }

      this.storage.clearFsm(uid);
      const freshPack = this.storage.getPack(pack.id, uid) ?? pack;
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.CHECK.html()} Обложка пака «<b>${escapeHtml(freshPack.title)}</b>» успешно обновлена!</blockquote>`,
        replyMarkup: packDetailKb(freshPack),
      });
    } catch (err) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Не удалось установить обложку: <code>${escapeHtml(String(err))}</code></blockquote>`,
      });
    }
  }

  private async cbPackThumbClear(cb: TgCallbackQuery, packId: number): Promise<void> {
    const uid = cb.from.id;
    const pack = this.storage.getPack(packId, uid);
    if (!pack || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Пак не найден", true);
      return;
    }
    try {
      if (pack.pack_type === "sticker") {
        await this.tg.setStickerSetThumbnail({
          name: pack.short_name,
          userId: uid,
          format: "static",
        });
      } else {
        await this.tg.setCustomEmojiStickerSetThumbnail(pack.short_name, "");
      }
      this.storage.clearFsm(uid);
      const banner: BannerName =
        pack.pack_type === "puzzle" ? "puzzle" : pack.pack_type === "emoji" ? "emoji" : "sticker";
      await this.bannerNav.editOrSendScreen(
        cb.message,
        banner,
        packDetailCaption(pack),
        packDetailKb(pack),
      );
      await this.tg.answerCallbackQuery(cb.id, "Обложка сброшена к стандартной!");
    } catch (err) {
      await this.tg.answerCallbackQuery(
        cb.id,
        `Ошибка сброса обложки: ${String(err).slice(0, 120)}`,
        true,
      );
    }
  }

  private async onPackNewTitle(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const { data } = this.storage.getFsm(uid);
    const packId = typeof data.rename_pack_id === "number" ? data.rename_pack_id : null;
    if (typeof data.prompt_message_id === "number") {
      await this.tg.deleteMessage(message.chat.id, data.prompt_message_id);
    }
    await this.tg.deleteMessage(message.chat.id, message.message_id);
    this.storage.clearFsm(uid);

    if (!packId) return;
    const newTitle = text.trim().slice(0, 64);
    if (!newTitle) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Название не может быть пустым.</blockquote>`,
      });
      return;
    }

    const pack = this.storage.getPack(packId, uid);
    if (!pack) return;

    try {
      await this.tg.setStickerSetTitle(pack.short_name, newTitle);
      this.storage.updatePackTitle(packId, uid, newTitle);
      const updated = this.storage.getPack(packId, uid);
      if (updated) {
        await this.tg.sendMessage({
          chatId: message.chat.id,
          text: `<blockquote>${E.CHECK.html()} Пак переименован в «<b>${escapeHtml(updated.title)}</b>»!</blockquote>`,
          replyMarkup: packDetailKb(updated),
        });
      }
    } catch (err) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${E.WARNING.html()} Не удалось переименовать пак: <code>${escapeHtml(String(err))}</code></blockquote>`,
      });
    }
  }

  // --- Admin Dashboard (Monetization, Dynamic Sponsors & Broadcasts) ---

  private async renderAdminHome(chatId: number, editMessageId: number | null): Promise<void> {
    const stats = this.storage.getGlobalStats();
    const { enabled, channels } = this.getEffectiveRequiredChannels();
    const text = adminHomeCaption(stats, enabled, channels.length);
    const kb = adminHomeKb({
      opEnabled: enabled,
      channelsCount: channels.length,
      hasActiveBroadcast: stats.hasActiveBroadcast,
    });
    if (editMessageId) {
      try {
        await this.tg.editMessageText({ chatId, messageId: editMessageId, text, replyMarkup: kb });
        return;
      } catch {
        // fall through to sendMessage
      }
    }
    await this.tg.sendMessage({ chatId, text, replyMarkup: kb });
  }

  private async renderAdminSponsors(
    chatId: number,
    editMessageId: number | null,
    checkNotes?: string[],
  ): Promise<void> {
    const { enabled, channels, isCustom } = this.getEffectiveRequiredChannels();
    const text = adminSponsorsCaption(enabled, channels, checkNotes);
    const kb = adminSponsorsKb({ enabled, channels, isCustom });
    if (editMessageId) {
      try {
        await this.tg.editMessageText({ chatId, messageId: editMessageId, text, replyMarkup: kb });
        return;
      } catch {
        // fall through to sendMessage
      }
    }
    await this.tg.sendMessage({ chatId, text, replyMarkup: kb });
  }

  private async cbAdminRoute(cb: TgCallbackQuery, data: string): Promise<void> {
    const uid = cb.from.id;
    if (!this.adminIds.has(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Доступ только для администратора", true);
      return;
    }
    const msg = cb.message;
    if (!msg) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "adm:home") {
      this.storage.clearFsm(uid);
      await this.renderAdminHome(msg.chat.id, msg.message_id);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "adm:sponsors") {
      this.storage.clearFsm(uid);
      await this.renderAdminSponsors(msg.chat.id, msg.message_id);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "adm:sp:toggle") {
      const { enabled } = this.getEffectiveRequiredChannels();
      this.storage.setRequiredChannelsEnabled(!enabled);
      await this.renderAdminSponsors(msg.chat.id, msg.message_id);
      await this.tg.answerCallbackQuery(
        cb.id,
        !enabled ? "Обязательная подписка включена" : "Обязательная подписка выключена",
      );
      return;
    }

    if (data === "adm:sp:add") {
      this.storage.setFsmState(uid, "admin:waiting_sponsor_channel", {
        panel_message_id: msg.message_id,
      });
      await this.tg.sendMessage({
        chatId: msg.chat.id,
        text: adminAddSponsorPromptCaption(),
        replyMarkup: {
          inline_keyboard: [[{ text: "Отмена", callback_data: "adm:sponsors", style: "danger" }]],
        },
      });
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data.startsWith("adm:sp:del:")) {
      const idx = Number(data.split(":")[3]);
      const { channels } = this.getEffectiveRequiredChannels();
      if (!Number.isInteger(idx) || idx < 0 || idx >= channels.length) {
        await this.tg.answerCallbackQuery(cb.id, "Канал не найден", true);
        return;
      }
      const removed = channels[idx];
      const next = channels.filter((_, i) => i !== idx);
      this.storage.setDynamicRequiredChannels(next);
      await this.renderAdminSponsors(msg.chat.id, msg.message_id);
      await this.tg.answerCallbackQuery(cb.id, `Удалён: ${removed.title}`);
      return;
    }

    if (data === "adm:sp:reset") {
      this.storage.resetDynamicRequiredChannels();
      await this.renderAdminSponsors(msg.chat.id, msg.message_id);
      await this.tg.answerCallbackQuery(cb.id, "Каналы сброшены к стандартным");
      return;
    }

    if (data === "adm:sp:check") {
      const { channels } = this.getEffectiveRequiredChannels();
      const me = await this.tg.getMe();
      const notes = await Promise.all(
        channels.map(async (ch) => {
          try {
            const member = await this.tg.getChatMember(ch.chatId, me.id);
            if (member.status === "administrator" || member.status === "creator") {
              return "✅ бот админ";
            }
            return `⚠️ статус: ${escapeHtml(member.status)} (нужен админ)`;
          } catch (err) {
            const desc = err instanceof TelegramApiError ? err.description : String(err);
            return `❌ нет доступа (${escapeHtml(desc.slice(0, 40))})`;
          }
        }),
      );
      await this.renderAdminSponsors(msg.chat.id, msg.message_id, notes);
      await this.tg.answerCallbackQuery(cb.id, "Права проверены!");
      return;
    }

    if (data === "adm:bcast:start") {
      const active = this.storage.getActiveBroadcastJob();
      if (active) {
        await this.tg.answerCallbackQuery(cb.id, "Рассылка уже запущена!", true);
        return;
      }
      const stats = this.storage.getGlobalStats();
      this.storage.setFsmState(uid, "admin:waiting_broadcast_post", {});
      await this.tg.sendMessage({
        chatId: msg.chat.id,
        text: adminBroadcastPromptCaption(stats.usersTotal),
        replyMarkup: {
          inline_keyboard: [[{ text: "Отмена", callback_data: "adm:home", style: "danger" }]],
        },
      });
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "adm:bcast:btn") {
      const fsm = this.storage.getFsm(uid);
      if (typeof fsm.data.bcast_message_id !== "number") {
        await this.tg.answerCallbackQuery(cb.id, "Сначала отправь сообщение для рассылки", true);
        return;
      }
      this.storage.setFsmState(uid, "admin:waiting_broadcast_button", fsm.data);
      await this.tg.sendMessage({
        chatId: msg.chat.id,
        text:
          `<blockquote>${E.LINK.html()} Пришли URL-кнопку в формате:\n` +
          `<code>Текст кнопки | https://t.me/channel</code>\n\n` +
          `Или отправь <code>удалить</code>, чтобы убрать кнопку.</blockquote>`,
      });
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }

    if (data === "adm:bcast:go") {
      await this.cbAdminBroadcastGo(cb);
      return;
    }

    if (data === "adm:bcast:stop") {
      await this.cbAdminBroadcastStop(cb);
      return;
    }

    await this.tg.answerCallbackQuery(cb.id);
  }

  private async onAdminAddSponsorChannel(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const parsed = parseRequiredChannels(text);
    if (parsed.length === 0) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text:
          `<blockquote>${E.WARNING.html()} Не удалось распознать канал.\n` +
          `Пример: <code>@channel</code>, <code>@channel | Название</code> или <code>-100123456 | Спонсор | https://t.me/+invite</code></blockquote>`,
      });
      return;
    }

    const me = await this.tg.getMe();
    const { channels: current } = this.getEffectiveRequiredChannels();
    const updated = [...current];
    const warnings: string[] = [];

    for (const ch of parsed) {
      let resolvedTitle = ch.title;
      // Auto-fetch readable channel title if user didn't pass custom title
      if (resolvedTitle === ch.chatId) {
        try {
          const info = await this.tg.getChat(ch.chatId);
          if (info.title) resolvedTitle = info.title.slice(0, 40);
        } catch {
          // keep default title
        }
      }
      try {
        const m = await this.tg.getChatMember(ch.chatId, me.id);
        if (m.status !== "administrator" && m.status !== "creator") {
          warnings.push(`⚠️ В ${escapeHtml(ch.chatId)} бот пока не админ (подписки не будут проверяться).`);
        }
      } catch {
        warnings.push(`⚠️ Бот не видит ${escapeHtml(ch.chatId)} — добавь бота в админы канала!`);
      }

      const nextItem: RequiredChannel = {
        chatId: ch.chatId,
        title: resolvedTitle,
        url: ch.url,
      };
      const existingIdx = updated.findIndex(
        (item) => item.chatId.toLowerCase() === ch.chatId.toLowerCase(),
      );
      if (existingIdx >= 0) {
        updated[existingIdx] = nextItem;
      } else {
        updated.push(nextItem);
      }
    }

    this.storage.setDynamicRequiredChannels(updated);
    this.storage.clearFsm(uid);

    if (warnings.length > 0) {
      await this.tg.sendMessage({
        chatId: message.chat.id,
        text: `<blockquote>${warnings.join("\n")}</blockquote>`,
      });
    }
    await this.renderAdminSponsors(message.chat.id, null);
  }

  private async onAdminBroadcastPost(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
    const stats = this.storage.getGlobalStats();
    this.storage.setFsmState(uid, "admin:confirm_broadcast", {
      bcast_from_chat_id: message.chat.id,
      bcast_message_id: message.message_id,
      bcast_btn_text: null,
      bcast_btn_url: null,
    });
    await this.tg.sendMessage({
      chatId: message.chat.id,
      text: adminBroadcastConfirmCaption(stats.usersTotal, null, null),
      replyMarkup: adminBroadcastConfirmKb(false),
    });
  }

  private async onAdminBroadcastButton(message: TgMessage, text: string): Promise<void> {
    const uid = message.from!.id;
    const fsm = this.storage.getFsm(uid);
    const trimmed = text.trim();
    let btnText: string | null = null;
    let btnUrl: string | null = null;

    if (!["удалить", "убрать", "clear", "-"].includes(trimmed.toLowerCase())) {
      const parts = trimmed.split("|").map((s) => s.trim());
      if (parts.length < 2 || !/^https?:\/\//i.test(parts[1])) {
        await this.tg.sendMessage({
          chatId: message.chat.id,
          text: `<blockquote>${E.WARNING.html()} Неверный формат. Используй: <code>Текст кнопки | https://t.me/...</code></blockquote>`,
        });
        return;
      }
      btnText = parts[0].slice(0, 48);
      btnUrl = parts[1];
    }

    this.storage.setFsmState(uid, "admin:confirm_broadcast", {
      ...fsm.data,
      bcast_btn_text: btnText,
      bcast_btn_url: btnUrl,
    });
    const stats = this.storage.getGlobalStats();
    await this.tg.sendMessage({
      chatId: message.chat.id,
      text: adminBroadcastConfirmCaption(stats.usersTotal, btnText, btnUrl),
      replyMarkup: adminBroadcastConfirmKb(Boolean(btnText && btnUrl)),
    });
  }

  private async cbAdminBroadcastGo(cb: TgCallbackQuery): Promise<void> {
    const uid = cb.from.id;
    const msg = cb.message;
    if (!msg) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (this.storage.getActiveBroadcastJob()) {
      await this.tg.answerCallbackQuery(cb.id, "Рассылка уже идёт!", true);
      return;
    }
    const { data } = this.storage.getFsm(uid);
    const fromChatId = typeof data.bcast_from_chat_id === "number" ? data.bcast_from_chat_id : null;
    const messageId = typeof data.bcast_message_id === "number" ? data.bcast_message_id : null;
    if (!fromChatId || !messageId) {
      await this.tg.answerCallbackQuery(cb.id, "Пост рассылки устарел — создай заново", true);
      return;
    }

    const total = this.storage.getGlobalStats().usersTotal;
    if (total <= 0) {
      await this.tg.answerCallbackQuery(cb.id, "В базе пока нет пользователей", true);
      return;
    }

    await this.tg.answerCallbackQuery(cb.id, "Запускаю рассылку!");
    const progressMsg = await this.tg.sendMessage({
      chatId: msg.chat.id,
      text: `<blockquote>${E.LOADING.html()} Запускаю рассылку на <b>${total}</b> пользователей…</blockquote>`,
      replyMarkup: {
        inline_keyboard: [
          [{ text: "Остановить рассылку", callback_data: "adm:bcast:stop", style: "danger" }],
        ],
      },
    });

    this.storage.clearFsm(uid);
    const job: BuildJob = {
      id: `bcast_${uid}_${Date.now()}`,
      userId: uid,
      chatId: msg.chat.id,
      kind: "broadcast",
      phase: "upload",
      progressMessageId: progressMsg.message_id,
      animated: true,
      effectKey: "off",
      fallbackEmoji: "📢",
      totalItems: total,
      processedCount: 0,
      uploadedFileIds: [],
      appendIndex: 0,
      retries: 0,
      createdAt: Date.now(),
      broadcastFromChatId: fromChatId,
      broadcastMessageId: messageId,
      broadcastButtonText: typeof data.bcast_btn_text === "string" ? data.bcast_btn_text : null,
      broadcastButtonUrl: typeof data.bcast_btn_url === "string" ? data.bcast_btn_url : null,
      broadcastCursorUserId: 0,
      broadcastTotal: total,
      broadcastSent: 0,
      broadcastBlocked: 0,
      broadcastFailed: 0,
    };
    this.storage.saveJob(job);
    await this.scheduleAlarm(50);
  }

  private async cbAdminBroadcastStop(cb: TgCallbackQuery): Promise<void> {
    const active = this.storage.getActiveBroadcastJob();
    const stoppedCount = this.storage.cancelBroadcastJobs();
    if (stoppedCount === 0) {
      await this.tg.answerCallbackQuery(cb.id, "Активной рассылки нет");
      if (cb.message) await this.renderAdminHome(cb.message.chat.id, cb.message.message_id);
      return;
    }
    const sent = active?.broadcastSent ?? 0;
    const blocked = active?.broadcastBlocked ?? 0;
    if (cb.message) {
      const stopText =
        `${E.WARNING.html()} <b>Рассылка остановлена администратором.</b>\n\n` +
        `<blockquote>${E.CHECK.html()} Успело дойти: <b>${sent}</b>\n` +
        `${E.CROSS.html()} Блок / удалены: <b>${blocked}</b></blockquote>`;
      try {
        await this.tg.editMessageText({
          chatId: cb.message.chat.id,
          messageId: cb.message.message_id,
          text: stopText,
          replyMarkup: {
            inline_keyboard: [
              [{ text: "В админ-панель", callback_data: "adm:home", style: "primary" }],
            ],
          },
        });
      } catch {
        await this.tg.sendMessage({ chatId: cb.message.chat.id, text: stopText });
      }
    }
    await this.tg.answerCallbackQuery(cb.id, "Рассылка остановлена");
  }
}
