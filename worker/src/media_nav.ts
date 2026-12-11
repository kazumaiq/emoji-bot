/** Single-window animated studio banner navigation with Workers Static Assets + SQLite file_id caching. */

import type { BotStorage } from "./storage.ts";
import type { BinaryUpload, TelegramClient } from "./telegram.ts";
import type { BannerName, InlineKeyboardMarkup, TgMessage } from "./types.ts";

export class BannerNav {
  private readonly memCache = new Map<string, string>();

  constructor(
    private readonly tg: TelegramClient,
    private readonly storage: BotStorage,
    private readonly assets: Fetcher | undefined,
    private readonly brandName: string,
  ) {}

  private cacheKey(name: BannerName): string {
    const safe =
      this.brandName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "") || "studio";
    return `${name}_${safe}`;
  }

  private async loadStaticBanner(name: BannerName): Promise<BinaryUpload | null> {
    if (!this.assets) return null;
    try {
      const resp = await this.assets.fetch(`https://assets.local/banners/${name}.mp4`);
      if (!resp.ok) return null;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength < 512) return null;
      return {
        bytes,
        filename: `${name}.mp4`,
        contentType: "video/mp4",
      };
    } catch {
      return null;
    }
  }

  private async resolveMedia(name: BannerName): Promise<string | BinaryUpload | null> {
    const key = this.cacheKey(name);
    const inMem = this.memCache.get(key);
    if (inMem) return inMem;
    const cached = this.storage.getBannerFileId(key);
    if (cached) {
      this.memCache.set(key, cached);
      return cached;
    }
    return this.loadStaticBanner(name);
  }

  private rememberFromMessage(name: BannerName, msg: TgMessage): void {
    const fileId = msg.animation?.file_id ?? msg.document?.file_id ?? null;
    if (!fileId) return;
    const key = this.cacheKey(name);
    this.memCache.set(key, fileId);
    this.storage.setBannerFileId(key, fileId);
  }

  async sendScreen(
    chatId: number,
    banner: BannerName,
    caption: string,
    replyMarkup: InlineKeyboardMarkup,
    messageEffectId?: string | null,
  ): Promise<TgMessage> {
    const media = await this.resolveMedia(banner);
    if (media) {
      try {
        const sent = await this.tg.sendAnimation({
          chatId,
          animation: media,
          caption,
          replyMarkup,
          messageEffectId,
        });
        this.rememberFromMessage(banner, sent);
        return sent;
      } catch {
        // Retry fresh upload from ASSETS in case cached file_id became stale
        if (typeof media === "string") {
          const fresh = await this.loadStaticBanner(banner);
          if (fresh) {
            try {
              const sent = await this.tg.sendAnimation({
                chatId,
                animation: fresh,
                caption,
                replyMarkup,
                messageEffectId: null,
              });
              this.rememberFromMessage(banner, sent);
              return sent;
            } catch {
              // Fall through to plain message
            }
          }
        }
      }
    }

    // Ultimate fallback: never stay silent even if animation upload fails
    return this.tg.sendMessage({
      chatId,
      text: caption,
      replyMarkup,
      messageEffectId,
    });
  }

  async editOrSendScreen(
    message: TgMessage,
    banner: BannerName,
    caption: string,
    replyMarkup: InlineKeyboardMarkup,
    messageEffectId?: string | null,
  ): Promise<TgMessage> {
    const media = await this.resolveMedia(banner);
    const hasMedia = Boolean(
      message.animation || message.photo || message.video || message.document,
    );

    if (media && hasMedia && !messageEffectId) {
      try {
        const edited = await this.tg.editMessageMedia({
          chatId: message.chat.id,
          messageId: message.message_id,
          mediaType: "animation",
          media,
          caption,
          replyMarkup,
        });
        this.rememberFromMessage(banner, edited);
        return edited;
      } catch (err) {
        const low = String(err).toLowerCase();
        if (low.includes("message is not modified")) {
          return message;
        }
        // If cached file_id failed, clear cache and retry sendScreen
        if (typeof media === "string") {
          this.memCache.delete(this.cacheKey(banner));
        }
      }
    }

    return this.sendScreen(message.chat.id, banner, caption, replyMarkup, messageEffectId);
  }

  async editOrSendPhotoPreview(
    message: TgMessage,
    photoBytes: Uint8Array,
    caption: string,
    replyMarkup: InlineKeyboardMarkup,
    filename = "preview.png",
  ): Promise<TgMessage> {
    const upload: BinaryUpload = {
      bytes: photoBytes,
      filename,
      contentType: filename.endsWith(".jpg") ? "image/jpeg" : "image/png",
    };
    const hasMedia = Boolean(
      message.animation || message.photo || message.video || message.document,
    );

    if (hasMedia) {
      try {
        return await this.tg.editMessageMedia({
          chatId: message.chat.id,
          messageId: message.message_id,
          mediaType: "photo",
          media: upload,
          caption,
          replyMarkup,
        });
      } catch (err) {
        if (String(err).toLowerCase().includes("message is not modified")) {
          return message;
        }
      }
    }

    return this.tg.sendPhoto({
      chatId: message.chat.id,
      photo: upload,
      caption,
      replyMarkup,
    });
  }
}
