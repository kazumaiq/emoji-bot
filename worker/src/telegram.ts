/** Lightweight Telegram Bot API 9.4/9.5 client with 429 retry and graceful non-Premium fallbacks. */

import { stripKeyboardExtras } from "./keyboards.ts";
import type {
  InlineKeyboardMarkup,
  InlineQueryResult,
  InlineQueryResultsButton,
  InputSticker,
  TgChatMember,
  TgMessage,
  TgSticker,
  TgUser,
} from "./types.ts";

export class TelegramApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly statusCode: number,
    public readonly description: string,
    public readonly retryAfter?: number,
  ) {
    super(`Telegram ${method} failed (${statusCode}): ${description}`);
    this.name = "TelegramApiError";
  }
}

export interface BinaryUpload {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

export class TelegramClient {
  private readonly apiBase: string;
  private readonly fileBase: string;
  private cachedMe: TgUser | null = null;

  constructor(private readonly token: string) {
    this.apiBase = `https://api.telegram.org/bot${token}`;
    this.fileBase = `https://api.telegram.org/file/bot${token}`;
  }

  async call<T>(
    method: string,
    payload: Record<string, unknown> = {},
    retries = 4,
  ): Promise<T> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const resp = await fetch(`${this.apiBase}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await resp.json()) as {
        ok: boolean;
        result?: T;
        error_code?: number;
        description?: string;
        parameters?: { retry_after?: number };
      };
      if (json.ok) {
        return json.result as T;
      }
      const retryAfter = json.parameters?.retry_after;
      if (resp.status === 429 && retryAfter && retryAfter <= 2 && attempt < retries) {
        const waitMs = (retryAfter + 0.35) * 1000;
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw new TelegramApiError(
        method,
        json.error_code ?? resp.status,
        json.description ?? resp.statusText,
        retryAfter,
      );
    }
    throw new TelegramApiError(method, 429, "Too many retries");
  }

  async callMultipart<T>(
    method: string,
    fields: Record<string, string | BinaryUpload>,
    retries = 4,
  ): Promise<T> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const form = new FormData();
      for (const [key, val] of Object.entries(fields)) {
        if (typeof val === "string") {
          form.append(key, val);
        } else {
          const blob = new Blob([val.bytes as BlobPart], { type: val.contentType });
          form.append(key, blob, val.filename);
        }
      }
      const resp = await fetch(`${this.apiBase}/${method}`, {
        method: "POST",
        body: form,
      });
      const json = (await resp.json()) as {
        ok: boolean;
        result?: T;
        error_code?: number;
        description?: string;
        parameters?: { retry_after?: number };
      };
      if (json.ok) {
        return json.result as T;
      }
      const retryAfter = json.parameters?.retry_after;
      if (resp.status === 429 && retryAfter && retryAfter <= 2 && attempt < retries) {
        const waitMs = (retryAfter + 0.35) * 1000;
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw new TelegramApiError(
        method,
        json.error_code ?? resp.status,
        json.description ?? resp.statusText,
        retryAfter,
      );
    }
    throw new TelegramApiError(method, 429, "Too many retries");
  }

  async getMe(): Promise<TgUser> {
    if (!this.cachedMe) {
      this.cachedMe = await this.call<TgUser>("getMe");
    }
    return this.cachedMe;
  }

  async setMyCommands(
    commands: Array<{ command: string; description: string }>,
    scope?: { type: "default" | "all_private_chats" | "all_group_chats" | "all_chat_administrators" },
  ): Promise<boolean> {
    const payload: Record<string, unknown> = { commands };
    if (scope) payload.scope = scope;
    return this.call<boolean>("setMyCommands", payload);
  }

  async deleteMyCommands(
    scope?: { type: "default" | "all_private_chats" | "all_group_chats" | "all_chat_administrators" },
  ): Promise<boolean> {
    const payload: Record<string, unknown> = {};
    if (scope) payload.scope = scope;
    return this.call<boolean>("deleteMyCommands", payload, 1);
  }

  async setWebhook(
    url: string,
    secretToken?: string,
    allowedUpdates: string[] = ["message", "callback_query", "inline_query"],
  ): Promise<boolean> {
    const payload: Record<string, unknown> = {
      url,
      allowed_updates: allowedUpdates,
    };
    if (secretToken) payload.secret_token = secretToken;
    return this.call<boolean>("setWebhook", payload);
  }

  async getWebhookInfo(): Promise<{
    url: string;
    has_custom_certificate: boolean;
    pending_update_count: number;
    last_error_date?: number;
    last_error_message?: string;
  }> {
    return this.call("getWebhookInfo");
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    const info = await this.call<{ file_path?: string; file_size?: number }>("getFile", {
      file_id: fileId,
    });
    if (!info.file_path) {
      throw new Error("Telegram getFile returned no file_path");
    }
    const resp = await fetch(`${this.fileBase}/${info.file_path}`);
    if (!resp.ok) {
      throw new Error(`Failed downloading file from Telegram (${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  /** Send HTML message with automatic fallback stripping effect/premium button icons if rejected. */
  async sendMessage(params: {
    chatId: number;
    text: string;
    replyMarkup?: InlineKeyboardMarkup;
    messageEffectId?: string | null;
  }): Promise<TgMessage> {
    const base: Record<string, unknown> = {
      chat_id: params.chatId,
      text: params.text,
      parse_mode: "HTML",
    };
    if (params.replyMarkup) base.reply_markup = params.replyMarkup;
    if (params.messageEffectId) base.message_effect_id = params.messageEffectId;

    try {
      return await this.call<TgMessage>("sendMessage", base);
    } catch (err) {
      if (!(err instanceof TelegramApiError) || err.statusCode !== 400) throw err;
      // Retry without effect_id first
      if (base.message_effect_id) {
        delete base.message_effect_id;
        try {
          return await this.call<TgMessage>("sendMessage", base);
        } catch (err2) {
          if (!(err2 instanceof TelegramApiError) || err2.statusCode !== 400) throw err2;
        }
      }
      // Retry with stripped button icons/styles
      if (params.replyMarkup) {
        base.reply_markup = stripKeyboardExtras(params.replyMarkup);
        return await this.call<TgMessage>("sendMessage", base);
      }
      throw err;
    }
  }

  async sendAnimation(params: {
    chatId: number;
    animation: string | BinaryUpload;
    caption: string;
    replyMarkup?: InlineKeyboardMarkup;
    messageEffectId?: string | null;
  }): Promise<TgMessage> {
    const attemptSend = async (
      anim: string | BinaryUpload,
      markup: InlineKeyboardMarkup | undefined,
      effectId: string | null | undefined,
    ): Promise<TgMessage> => {
      if (typeof anim === "string") {
        const body: Record<string, unknown> = {
          chat_id: params.chatId,
          animation: anim,
          caption: params.caption,
          parse_mode: "HTML",
        };
        if (markup) body.reply_markup = markup;
        if (effectId) body.message_effect_id = effectId;
        return this.call<TgMessage>("sendAnimation", body);
      }
      const fields: Record<string, string | BinaryUpload> = {
        chat_id: String(params.chatId),
        animation: anim,
        caption: params.caption,
        parse_mode: "HTML",
      };
      if (markup) fields.reply_markup = JSON.stringify(markup);
      if (effectId) fields.message_effect_id = effectId;
      return this.callMultipart<TgMessage>("sendAnimation", fields);
    };

    try {
      return await attemptSend(params.animation, params.replyMarkup, params.messageEffectId);
    } catch (err) {
      if (!(err instanceof TelegramApiError) || err.statusCode !== 400) throw err;
      if (params.messageEffectId) {
        try {
          return await attemptSend(params.animation, params.replyMarkup, null);
        } catch (err2) {
          if (!(err2 instanceof TelegramApiError) || err2.statusCode !== 400) throw err2;
        }
      }
      if (params.replyMarkup) {
        return await attemptSend(params.animation, stripKeyboardExtras(params.replyMarkup), null);
      }
      throw err;
    }
  }

  async sendPhoto(params: {
    chatId: number;
    photo: string | BinaryUpload;
    caption: string;
    replyMarkup?: InlineKeyboardMarkup;
  }): Promise<TgMessage> {
    const attemptSend = async (markup?: InlineKeyboardMarkup): Promise<TgMessage> => {
      if (typeof params.photo === "string") {
        const body: Record<string, unknown> = {
          chat_id: params.chatId,
          photo: params.photo,
          caption: params.caption,
          parse_mode: "HTML",
        };
        if (markup) body.reply_markup = markup;
        return this.call<TgMessage>("sendPhoto", body);
      }
      const fields: Record<string, string | BinaryUpload> = {
        chat_id: String(params.chatId),
        photo: params.photo,
        caption: params.caption,
        parse_mode: "HTML",
      };
      if (markup) fields.reply_markup = JSON.stringify(markup);
      return this.callMultipart<TgMessage>("sendPhoto", fields);
    };

    try {
      return await attemptSend(params.replyMarkup);
    } catch (err) {
      if (err instanceof TelegramApiError && err.statusCode === 400 && params.replyMarkup) {
        return await attemptSend(stripKeyboardExtras(params.replyMarkup));
      }
      throw err;
    }
  }

  async editMessageMedia(params: {
    chatId: number;
    messageId: number;
    mediaType: "animation" | "photo";
    media: string | BinaryUpload;
    caption: string;
    replyMarkup?: InlineKeyboardMarkup;
  }): Promise<TgMessage> {
    const attemptEdit = async (markup?: InlineKeyboardMarkup): Promise<TgMessage> => {
      if (typeof params.media === "string") {
        const body: Record<string, unknown> = {
          chat_id: params.chatId,
          message_id: params.messageId,
          media: {
            type: params.mediaType,
            media: params.media,
            caption: params.caption,
            parse_mode: "HTML",
          },
        };
        if (markup) body.reply_markup = markup;
        return this.call<TgMessage>("editMessageMedia", body);
      }
      const fields: Record<string, string | BinaryUpload> = {
        chat_id: String(params.chatId),
        message_id: String(params.messageId),
        media: JSON.stringify({
          type: params.mediaType,
          media: "attach://media_file",
          caption: params.caption,
          parse_mode: "HTML",
        }),
        media_file: params.media,
      };
      if (markup) fields.reply_markup = JSON.stringify(markup);
      return this.callMultipart<TgMessage>("editMessageMedia", fields);
    };

    try {
      return await attemptEdit(params.replyMarkup);
    } catch (err) {
      if (
        err instanceof TelegramApiError &&
        err.statusCode === 400 &&
        !err.description.toLowerCase().includes("message is not modified") &&
        params.replyMarkup
      ) {
        return await attemptEdit(stripKeyboardExtras(params.replyMarkup));
      }
      throw err;
    }
  }

  async editMessageCaption(params: {
    chatId: number;
    messageId: number;
    caption: string;
    replyMarkup?: InlineKeyboardMarkup;
  }): Promise<TgMessage | boolean> {
    const base: Record<string, unknown> = {
      chat_id: params.chatId,
      message_id: params.messageId,
      caption: params.caption,
      parse_mode: "HTML",
    };
    if (params.replyMarkup) base.reply_markup = params.replyMarkup;

    try {
      return await this.call<TgMessage | boolean>("editMessageCaption", base);
    } catch (err) {
      if (
        err instanceof TelegramApiError &&
        err.statusCode === 400 &&
        !err.description.toLowerCase().includes("message is not modified") &&
        params.replyMarkup
      ) {
        base.reply_markup = stripKeyboardExtras(params.replyMarkup);
        return await this.call<TgMessage | boolean>("editMessageCaption", base);
      }
      throw err;
    }
  }

  async editMessageText(params: {
    chatId: number;
    messageId: number;
    text: string;
    replyMarkup?: InlineKeyboardMarkup;
  }): Promise<TgMessage | boolean> {
    const base: Record<string, unknown> = {
      chat_id: params.chatId,
      message_id: params.messageId,
      text: params.text,
      parse_mode: "HTML",
    };
    if (params.replyMarkup) base.reply_markup = params.replyMarkup;

    try {
      return await this.call<TgMessage | boolean>("editMessageText", base);
    } catch (err) {
      if (
        err instanceof TelegramApiError &&
        err.statusCode === 400 &&
        !err.description.toLowerCase().includes("message is not modified") &&
        params.replyMarkup
      ) {
        base.reply_markup = stripKeyboardExtras(params.replyMarkup);
        return await this.call<TgMessage | boolean>("editMessageText", base);
      }
      throw err;
    }
  }

  async sendSticker(params: {
    chatId: number;
    sticker: string;
    messageEffectId?: string | null;
  }): Promise<TgMessage> {
    const body: Record<string, unknown> = {
      chat_id: params.chatId,
      sticker: params.sticker,
    };
    if (params.messageEffectId) body.message_effect_id = params.messageEffectId;
    try {
      return await this.call<TgMessage>("sendSticker", body);
    } catch (err) {
      if (err instanceof TelegramApiError && err.statusCode === 400 && body.message_effect_id) {
        delete body.message_effect_id;
        return await this.call<TgMessage>("sendSticker", body);
      }
      throw err;
    }
  }

  async answerCallbackQuery(
    callbackQueryId: string,
    text?: string,
    showAlert = false,
  ): Promise<boolean> {
    const payload: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) payload.text = text;
    if (showAlert) payload.show_alert = true;
    try {
      return await this.call<boolean>("answerCallbackQuery", payload, 1);
    } catch {
      return false;
    }
  }

  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    try {
      await this.call<boolean>("deleteMessage", { chat_id: chatId, message_id: messageId }, 0);
    } catch {
      // Ignore already-deleted or un-deletable messages
    }
  }

  async sendMessageDraft(chatId: number, draftId: number, text: string): Promise<boolean> {
    try {
      await this.call<boolean>(
        "sendMessageDraft",
        {
          chat_id: chatId,
          draft_id: draftId,
          text,
          parse_mode: "HTML",
        },
        0,
      );
      return true;
    } catch {
      return false;
    }
  }

  async uploadStickerFile(
    userId: number,
    asset: BinaryUpload,
    stickerFormat: "static" | "animated" | "video" = "static",
  ): Promise<{ file_id: string }> {
    return this.callMultipart<{ file_id: string }>("uploadStickerFile", {
      user_id: String(userId),
      sticker: asset,
      sticker_format: stickerFormat,
    });
  }

  async createNewStickerSet(params: {
    userId: number;
    name: string;
    title: string;
    stickers: InputSticker[];
    attachments?: Record<string, BinaryUpload>;
    stickerType: "regular" | "custom_emoji";
    needsRepainting?: boolean;
  }): Promise<boolean> {
    if (params.attachments) {
      return this.callMultipart<boolean>("createNewStickerSet", {
        ...params.attachments,
        user_id: String(params.userId),
        name: params.name,
        title: params.title,
        stickers: JSON.stringify(params.stickers),
        sticker_type: params.stickerType,
        ...(params.needsRepainting ? { needs_repainting: "true" } : {}),
      }, 0);
    }
    const payload: Record<string, unknown> = {
      user_id: params.userId,
      name: params.name,
      title: params.title,
      stickers: params.stickers,
      sticker_type: params.stickerType,
    };
    if (params.needsRepainting) payload.needs_repainting = true;
    return this.call<boolean>("createNewStickerSet", payload);
  }

  async replaceStickerInSet(userId: number, name: string, oldSticker: string, sticker: InputSticker) {
    return this.call<boolean>("replaceStickerInSet", {
      user_id: userId, name, old_sticker: oldSticker, sticker,
    });
  }

  async addStickerToSet(params: {
    userId: number;
    name: string;
    sticker: InputSticker;
    attachments?: Record<string, BinaryUpload>;
  }): Promise<boolean> {
    if (params.attachments) {
      return this.callMultipart<boolean>("addStickerToSet", {
        ...params.attachments,
        user_id: String(params.userId),
        name: params.name,
        sticker: JSON.stringify(params.sticker),
      }, 0);
    }
    return this.call<boolean>("addStickerToSet", {
      user_id: params.userId,
      name: params.name,
      sticker: params.sticker,
    });
  }

  async getStickerSet(name: string): Promise<{ name: string; title: string; stickers: TgSticker[] }> {
    return this.call("getStickerSet", { name });
  }

  async setStickerSetTitle(name: string, title: string): Promise<boolean> {
    return this.call<boolean>("setStickerSetTitle", { name, title });
  }

  async deleteStickerSet(name: string): Promise<boolean> {
    return this.call<boolean>("deleteStickerSet", { name });
  }

  async deleteStickerFromSet(sticker: string): Promise<boolean> {
    return this.call<boolean>("deleteStickerFromSet", { sticker });
  }

  async setStickerPositionInSet(sticker: string, position: number): Promise<boolean> {
    return this.call<boolean>("setStickerPositionInSet", { sticker, position });
  }

  async setStickerEmojiList(sticker: string, emojiList: string[]): Promise<boolean> {
    return this.call<boolean>("setStickerEmojiList", {
      sticker,
      emoji_list: emojiList,
    });
  }

  async setStickerSetThumbnail(params: {
    name: string;
    userId: number;
    thumbnail?: BinaryUpload;
    format?: "static";
  }): Promise<boolean> {
    if (!params.thumbnail) {
      return this.call<boolean>("setStickerSetThumbnail", {
        name: params.name,
        user_id: params.userId,
        format: params.format ?? "static",
      });
    }
    return this.callMultipart<boolean>("setStickerSetThumbnail", {
      name: params.name,
      user_id: String(params.userId),
      thumbnail: params.thumbnail,
      format: params.format ?? "static",
    });
  }

  async setCustomEmojiStickerSetThumbnail(
    name: string,
    customEmojiId = "",
  ): Promise<boolean> {
    const payload: Record<string, unknown> = { name };
    if (customEmojiId) payload.custom_emoji_id = customEmojiId;
    return this.call<boolean>("setCustomEmojiStickerSetThumbnail", payload);
  }

  async answerInlineQuery(params: {
    inlineQueryId: string;
    results: InlineQueryResult[];
    cacheTime?: number;
    isPersonal?: boolean;
    button?: InlineQueryResultsButton;
  }): Promise<boolean> {
    const payload: Record<string, unknown> = {
      inline_query_id: params.inlineQueryId,
      results: params.results,
      cache_time: params.cacheTime ?? 10,
      is_personal: params.isPersonal ?? true,
    };
    if (params.button) payload.button = params.button;
    return this.call<boolean>("answerInlineQuery", payload, 1);
  }

  async copyMessage(params: {
    chatId: number;
    fromChatId: number;
    messageId: number;
    replyMarkup?: InlineKeyboardMarkup;
  }): Promise<{ message_id: number }> {
    const body: Record<string, unknown> = {
      chat_id: params.chatId,
      from_chat_id: params.fromChatId,
      message_id: params.messageId,
    };
    if (params.replyMarkup) body.reply_markup = params.replyMarkup;
    try {
      return await this.call<{ message_id: number }>("copyMessage", body, 2);
    } catch (err) {
      if (err instanceof TelegramApiError && err.statusCode === 400 && params.replyMarkup) {
        body.reply_markup = stripKeyboardExtras(params.replyMarkup);
        return await this.call<{ message_id: number }>("copyMessage", body, 1);
      }
      throw err;
    }
  }

  async getChat(
    chatId: string | number,
  ): Promise<{ id: number; title?: string; username?: string; type: string }> {
    return this.call("getChat", { chat_id: chatId }, 1);
  }

  async getChatMember(chatId: string | number, userId: number): Promise<TgChatMember> {
    return this.call<TgChatMember>(
      "getChatMember",
      {
        chat_id: chatId,
        user_id: userId,
      },
      1,
    );
  }
}
