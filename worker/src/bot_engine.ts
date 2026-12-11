/** Complete Telegram Emoji, Sticker & Seamless Puzzle Studio update handler engine. */

import { E, EFFECTS, getEffectId, nextEffectKey } from "./emojis.ts";
import {
  decodeImage,
  inspectImageHeader,
  parseGridText,
  recommendGrid,
  renderPuzzlePreview,
  renderPuzzlePreviewFromRgba,
  trimTransparentBorders,
} from "./image_engine.ts";
import { MAX_EMOJI_PACK_ITEMS, MAX_STICKER_PACK_ITEMS } from "./jobs.ts";
import {
  backToMenuKb,
  emojiStudioKb,
  mainMenuKb,
  packChooserKb,
  packDeleteConfirmKb,
  packDetailKb,
  packsListKb,
  puzzleConfigKb,
  quickImageKb,
  settingsKb,
  stickerStudioKb,
  subscriptionGateKb,
} from "./keyboards.ts";
import type { BannerNav } from "./media_nav.ts";
import type { BotStorage } from "./storage.ts";
import { TelegramApiError, type TelegramClient } from "./telegram.ts";
import {
  buildPuzzleCopySnippet,
  buildPuzzleHtml,
  emojiStudioCaption,
  escapeHtml,
  infoCaption,
  mainMenuCaption,
  packDetailCaption,
  packsListCaption,
  puzzleConfigCaption,
  puzzleCustomGridPrompt,
  quickImageCaption,
  settingsCaption,
  stickerStudioCaption,
  subscriptionGateCaption,
  uploadPromptCaption,
} from "./texts.ts";
import type {
  BannerName,
  BuildJob,
  ChannelCheckStatus,
  FitMode,
  ImageInfo,
  PackType,
  RequiredChannel,
  SeamMode,
  TgCallbackQuery,
  TgChatMember,
  TgMessage,
  TgUpdate,
} from "./types.ts";

const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg"]);
const OUTLINE_CYCLE = [0, 10, 16];
const PAGE_SIZE = 6;
const SUB_CACHE_TTL_MS = 5 * 60 * 1000;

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
  { command: "emoji", description: "Создать премиум эмодзи-пак" },
  { command: "sticker", description: "Создать стикерпак 512 px" },
  { command: "packs", description: "Мои паки и пазлы" },
  { command: "settings", description: "Эффекты, анимации и качество" },
  { command: "help", description: "О боте и советы по качеству" },
];

export type ScheduleAlarmFn = () => Promise<void>;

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
      if (update.callback_query) {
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

  // --- Image extraction & validation ---

  private async extractImageFromMessage(
    message: TgMessage,
    needDownload: boolean,
  ): Promise<ExtractedImage> {
    let fileId: string | null = null;
    let fileSize: number | undefined;
    let hintInfo: ImageInfo | undefined;

    if (message.document) {
      const doc = message.document;
      const mime = (doc.mime_type ?? "").toLowerCase();
      const ext = getFileExtension(doc.file_name);
      if (!mime.startsWith("image/") && !ALLOWED_EXTS.has(ext)) {
        return {
          fileId: "",
          error: "Этот файл не похож на изображение. Отправь <b>PNG</b>, <b>WebP</b> или <b>JPG</b>.",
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
      if (st.is_animated || st.is_video) {
        return {
          fileId: "",
          error:
            "Анимированные и видео-стикеры не поддерживаются — отправь <b>обычный статичный стикер</b>, <b>PNG</b> или <b>фото</b>.",
        };
      }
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

    if (!needDownload && hintInfo) {
      return { fileId, info: hintInfo };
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

  // --- Mandatory Channel Subscription Gate ---

  private channelsSignature(): string {
    return this.requiredChannels.map((c) => c.chatId.toLowerCase()).join(",");
  }

  private async checkUserSubscriptions(
    userId: number,
    forceFresh = false,
  ): Promise<{ allSubscribed: boolean; statuses: ChannelCheckStatus[] }> {
    if (this.requiredChannels.length === 0) {
      return { allSubscribed: true, statuses: [] };
    }

    const cacheKey = `sub_ok:${userId}`;
    const sig = this.channelsSignature();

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
              statuses: this.requiredChannels.map((channel) => ({ channel, subscribed: true })),
            };
          }
        }
      }
    }

    const statuses: ChannelCheckStatus[] = await Promise.all(
      this.requiredChannels.map(async (channel) => {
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

  private buildAdminSubErrorHint(userId: number, statuses: ChannelCheckStatus[]): string | null {
    if (!this.adminIds.has(userId)) return null;
    const errored = statuses.filter((s) => Boolean(s.error));
    if (errored.length === 0) return null;
    const lines = errored.map(
      (s) =>
        `• <code>${escapeHtml(s.channel.chatId)}</code>: <code>${escapeHtml(s.error!.slice(0, 140))}</code>`,
    );
    lines.push(
      "Добавь бота администратором в указанные каналы (достаточно минимальных прав), иначе Telegram не позволяет проверять подписки.",
    );
    return lines.join("\n");
  }

  private async cbCheckSubscription(cb: TgCallbackQuery): Promise<void> {
    const uid = cb.from.id;
    const msg = cb.message;
    const sub = await this.checkUserSubscriptions(uid, true);

    if (!sub.allSubscribed) {
      const adminHint = this.buildAdminSubErrorHint(uid, sub.statuses);
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          subscriptionGateCaption(this.brandName, sub.statuses, adminHint),
          subscriptionGateKb(sub.statuses),
        );
      }
      const missing = sub.statuses.filter((s) => !s.subscribed).map((s) => s.channel.title);
      const alertText =
        missing.length === 1
          ? `Осталось подписаться на: ${missing[0]}`
          : "Подпишись на оба канала и нажми «Проверить подписку» ещё раз!";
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
    const cmd = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";

    // Always allow admins to inspect stats/diagnostics even before channel admin rights are configured
    if ((cmd === "/admin" || cmd === "/stats") && this.adminIds.has(uid)) {
      await this.cmdAdminStats(message);
      return;
    }

    // Require subscriptions to all mandatory channels before any bot usage
    const sub = await this.checkUserSubscriptions(uid, cmd === "/start");
    if (!sub.allSubscribed) {
      const adminHint = this.buildAdminSubErrorHint(uid, sub.statuses);
      await this.bannerNav.sendScreen(
        message.chat.id,
        "home",
        subscriptionGateCaption(this.brandName, sub.statuses, adminHint),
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
    }

    const fsm = this.storage.getFsm(uid);
    const hasMedia = Boolean(message.photo || message.document || message.sticker);

    // Media inputs by state
    if (hasMedia) {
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
      // Smart quick-upload when no stateful input is active
      await this.onQuickImage(message);
      return;
    }

    // Text inputs by state
    if (text) {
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
    const s = this.storage.getGlobalStats();
    const channelsSummary =
      this.requiredChannels.length > 0
        ? this.requiredChannels.map((c) => escapeHtml(c.chatId)).join(", ")
        : "выключены";
    await this.tg.sendMessage({
      chatId: message.chat.id,
      text:
        `${E.STATS.html()} <b>Админ-статистика ${escapeHtml(this.brandName)}</b>\n\n` +
        `<blockquote>` +
        `${E.BOT.html()} Пользователей: <b>${s.usersTotal}</b>\n` +
        `${E.CARDS_STACK.html()} Паков всего: <b>${s.packsTotal}</b>\n` +
        `${E.PUZZLE.html()} Пазлов собрано: <b>${s.puzzlesTotal}</b>\n` +
        `${E.SMILE_SPARKLE.html()} Эмодзи создано: <b>${s.emojisTotal}</b>\n` +
        `${E.STICKER.html()} Стикеров сделано: <b>${s.stickersTotal}</b>\n` +
        `${E.STOPWATCH.html()} Активных задач: <b>${s.activeJobs}</b>\n` +
        `${E.SHIELD_CHECK.html()} Обязательные каналы: <b>${channelsSummary}</b>` +
        `</blockquote>`,
      replyMarkup: backToMenuKb(),
    });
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
      await this.startEmojiSession(message, uid, null, null, false);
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
      await this.startStickerSession(message, uid, null, null, false);
    }
  }

  private async cmdPacks(message: TgMessage): Promise<void> {
    const from = message.from!;
    this.storage.clearFsm(from.id);
    this.storage.ensureUser(from.id, from.username ?? null, from.first_name ?? "");
    await this.renderPacksPage(message, from.id, "all", 0, false);
  }

  // --- Quick upload ---

  private async onQuickImage(message: TgMessage): Promise<void> {
    const from = message.from!;
    const uid = from.id;
    this.storage.ensureUser(uid, from.username ?? null, from.first_name ?? "");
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
      JSON.stringify({ fileId: extracted.fileId, info: extracted.info }),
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

    if (data === "sub:check") {
      await this.cbCheckSubscription(cb);
      return;
    }

    const sub = await this.checkUserSubscriptions(uid, false);
    if (!sub.allSubscribed) {
      const adminHint = this.buildAdminSubErrorHint(uid, sub.statuses);
      if (msg) {
        await this.bannerNav.editOrSendScreen(
          msg,
          "home",
          subscriptionGateCaption(this.brandName, sub.statuses, adminHint),
          subscriptionGateKb(sub.statuses),
        );
      }
      await this.tg.answerCallbackQuery(cb.id, "Сначала подпишись на оба канала!", true);
      return;
    }

    if (data === "nav:home") {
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
          await this.startEmojiSession(msg, uid, null, null, true);
        }
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "emj:new") {
      if (msg) await this.startEmojiSession(msg, uid, null, null, true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("emj:use:")) {
      const packId = Number(data.split(":")[2]);
      if (msg) await this.startEmojiSession(msg, uid, packId, null, true);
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
          text: `<blockquote>${E.EDIT_EMOJI.html()} Отправь один обычный эмодзи-тег (например, ✨, 🔥 или 💎):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "emj:clear") {
      this.storage.clearQueue("emj", uid);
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
          await this.startStickerSession(msg, uid, null, null, true);
        }
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "stk:new") {
      if (msg) await this.startStickerSession(msg, uid, null, null, true);
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("stk:use:")) {
      const packId = Number(data.split(":")[2]);
      if (msg) await this.startStickerSession(msg, uid, packId, null, true);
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
          text: `<blockquote>${E.EDIT_EMOJI.html()} Отправь один обычный эмодзи-тег для стикеров (например, 🎨, 🔥 или 😎):</blockquote>`,
        });
        this.storage.updateFsmData(uid, { prompt_message_id: prompt.message_id });
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data === "stk:clear") {
      this.storage.clearQueue("stk", uid);
      if (msg) await this.refreshStickerPanel(msg.chat.id, msg.message_id, uid);
      await this.tg.answerCallbackQuery(cb.id, "Очередь очищена");
      return;
    }
    if (data === "stk:publish") {
      await this.cbStickerPublish(cb);
      return;
    }

    // Packs manager
    if (data.startsWith("packs:")) {
      const parts = data.split(":");
      this.storage.clearFsm(uid);
      if (msg) {
        await this.renderPacksPage(msg, uid, parts[1] || "all", Number(parts[2] || 0), true);
      }
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    if (data.startsWith("pack:view:")) {
      const parts = data.split(":");
      const packId = Number(parts[2]);
      const backFilter = parts[3] || "all";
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
      const nxt: SeamMode = user.default_puzzle_seam === "seamless" ? "text_safe" : "seamless";
      user = this.storage.updateUserSetting(uid, "default_puzzle_seam", nxt);
      toast =
        nxt === "seamless"
          ? "Швы по умолчанию: Бесшовные 0px"
          : "Швы по умолчанию: Для текста 3px";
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

  // --- Quick action ---

  private async cbQuickAction(cb: TgCallbackQuery, action: string): Promise<void> {
    const uid = cb.from.id;
    const rawMeta = this.storage.getMeta(`quick:${uid}`);
    if (!rawMeta || !cb.message) {
      await this.tg.answerCallbackQuery(cb.id, "Картинка устарела — отправь её ещё раз", true);
      return;
    }
    const { fileId, info } = JSON.parse(rawMeta) as { fileId: string; info: ImageInfo };

    if (action === "puzzle") {
      const rawBytes = await this.tg.downloadFile(fileId);
      await this.openPuzzleConfigurator(cb.message, uid, fileId, rawBytes, info, false);
    } else if (action === "emoji") {
      await this.startEmojiSession(cb.message, uid, null, fileId, false);
    } else if (action === "sticker") {
      await this.startStickerSession(cb.message, uid, null, fileId, false);
    }
    await this.tg.answerCallbackQuery(cb.id);
  }

  // --- Puzzle Studio ---

  private async onPuzzleImage(message: TgMessage): Promise<void> {
    const uid = message.from!.id;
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
    const trimmed = trimTransparentBorders(decoded, 2);
    const [recCols, recRows] = recommendGrid(trimmed.width, trimmed.height);
    const fitMode = user.default_puzzle_fit;
    const seamMode = user.default_puzzle_seam;
    const sharpen = user.sharpen_enabled;

    this.storage.setMeta(
      `last_pzl:${userId}`,
      JSON.stringify({ fileId, info }),
    );

    const previewBytes = await renderPuzzlePreviewFromRgba(trimmed, recCols, recRows, { fitMode });
    const caption = puzzleConfigCaption({
      info,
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
      img_w: info.width,
      img_h: info.height,
      img_alpha: info.hasAlpha,
      img_fmt: info.sourceFormat,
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
    const seamMode: SeamMode = data.seam_mode === "text_safe" ? "text_safe" : "seamless";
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
      const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode });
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
        const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode });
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
      const nxt: SeamMode = data.seam_mode === "text_safe" ? "seamless" : "text_safe";
      this.storage.updateFsmData(uid, { seam_mode: nxt });
      toast = nxt === "seamless" ? "Бесшовный режим 0px" : "Режим для текста (анти-шов 3px)";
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
    const seamMode: SeamMode = data.seam_mode === "text_safe" ? "text_safe" : "seamless";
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
    const previewBytes = await renderPuzzlePreview(raw, cols, rows, { fitMode });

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
    const title = text.trim().slice(0, 64);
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
      const seamMode: SeamMode = data.seam_mode === "text_safe" ? "text_safe" : "seamless";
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
    const seamMode: SeamMode = data.seam_mode === "text_safe" ? "text_safe" : "seamless";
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
    initialFileId: string | null,
    editExisting: boolean,
  ): Promise<void> {
    const user = this.storage.getUser(userId);
    this.storage.clearQueue("emj", userId);
    const queued = initialFileId ? this.storage.appendQueue("emj", userId, initialFileId) : 0;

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

    const fitMode = user.default_emoji_fit;
    const sharpen = user.sharpen_enabled;
    const needsRepainting = false;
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

    const queued = this.storage.appendQueue("emj", uid, extracted.fileId);
    const { data } = this.storage.getFsm(uid);
    if (typeof data.panel_message_id === "number") {
      await this.refreshEmojiPanel(message.chat.id, data.panel_message_id, uid);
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
    const title = text.trim().slice(0, 64);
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
      prompt_message_id: null,
    });
    await this.refreshEmojiPanel(message.chat.id, null, uid);
  }

  private async cbEmojiPublish(cb: TgCallbackQuery): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const fileIds = this.storage.readQueue("emj", uid);
    if (fileIds.length === 0) {
      await this.tg.answerCallbackQuery(cb.id, "Сначала отправь хотя бы одну картинку!", true);
      return;
    }

    const { data } = this.storage.getFsm(uid);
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
      text: `<blockquote>${E.LOADING.html()} Подготавливаю ${fileIds.length} эмодзи (100×100 px)…</blockquote>`,
    });

    this.storage.clearQueue("emj", uid);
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
    initialFileId: string | null,
    editExisting: boolean,
  ): Promise<void> {
    const user = this.storage.getUser(userId);
    this.storage.clearQueue("stk", userId);
    const queued = initialFileId ? this.storage.appendQueue("stk", userId, initialFileId) : 0;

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

    const queued = this.storage.appendQueue("stk", uid, extracted.fileId);
    const { data } = this.storage.getFsm(uid);
    if (typeof data.panel_message_id === "number") {
      await this.refreshStickerPanel(message.chat.id, data.panel_message_id, uid);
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
    const title = text.trim().slice(0, 64);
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
      prompt_message_id: null,
    });
    await this.refreshStickerPanel(message.chat.id, null, uid);
  }

  private async cbStickerPublish(cb: TgCallbackQuery): Promise<void> {
    if (!cb.message) {
      await this.tg.answerCallbackQuery(cb.id);
      return;
    }
    const uid = cb.from.id;
    if (this.storage.hasActiveJobForUser(uid)) {
      await this.tg.answerCallbackQuery(cb.id, "Дождись завершения текущей сборки!", true);
      return;
    }

    const fileIds = this.storage.readQueue("stk", uid);
    if (fileIds.length === 0) {
      await this.tg.answerCallbackQuery(cb.id, "Сначала отправь хотя бы одну картинку!", true);
      return;
    }

    const { data } = this.storage.getFsm(uid);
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

  // --- Packs Manager ---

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
}
