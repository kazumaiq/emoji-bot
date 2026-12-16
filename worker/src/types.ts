/** Shared TypeScript types for Cloudflare Workers Free Emoji Studio Bot. */

export type FitMode = "fit" | "cover";
export type SeamMode = "ios_fix" | "seamless" | "text_safe";
export type PackType = "puzzle" | "emoji" | "sticker";
export type BannerName = "home" | "upload" | "puzzle" | "emoji" | "sticker";
export type ButtonStyle = "primary" | "success" | "danger" | undefined;

export function normalizeSeamMode(value: unknown): SeamMode {
  if (value === "seamless" || value === "text_safe" || value === "ios_fix") {
    return value;
  }
  return "ios_fix";
}

export function nextSeamMode(current: SeamMode): SeamMode {
  if (current === "ios_fix") return "seamless";
  if (current === "seamless") return "text_safe";
  return "ios_fix";
}

export interface Env {
  EMOJI_BOT_CONTAINER: DurableObjectNamespace;
  ASSETS?: Fetcher;
  BOT_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TOKEN?: string;
  WEBHOOK_SECRET?: string;
  WEBHOOK_PATH?: string;
  BRAND_NAME?: string;
  ADMIN_IDS?: string;
  REQUIRED_CHANNELS?: string;
  DEFAULT_EFFECTS_ENABLED?: string;
  DEFAULT_ANIMATIONS_ENABLED?: string;
}

export interface RequiredChannel {
  chatId: string;
  title: string;
  url: string;
}

export interface ChannelCheckStatus {
  channel: RequiredChannel;
  subscribed: boolean;
  error?: string;
}

export interface TgChatMember {
  status: string;
  is_member?: boolean;
}

export interface UserProfile {
  user_id: number;
  username: string | null;
  first_name: string;
  joined_at: string;
  effect_key: string;
  animations_enabled: boolean;
  sharpen_enabled: boolean;
  default_puzzle_fit: FitMode;
  default_puzzle_seam: SeamMode;
  default_emoji_fit: FitMode;
  sticker_outline: number;
  sticker_rounded: boolean;
  sticker_shadow: boolean;
  sticker_square: boolean;
  puzzles_count: number;
  emojis_count: number;
  stickers_count: number;
}

export interface PackRecord {
  id: number;
  user_id: number;
  pack_type: PackType;
  short_name: string;
  title: string;
  items_count: number;
  grid_cols: number;
  grid_rows: number;
  emoji_ids: string[];
  needs_repainting: boolean;
  created_at: string;
}

export function packUrl(pack: PackRecord): string {
  return pack.pack_type === "sticker"
    ? `https://t.me/addstickers/${pack.short_name}`
    : `https://t.me/addemoji/${pack.short_name}`;
}

export function packGridLabel(pack: PackRecord): string {
  return pack.grid_cols > 0 && pack.grid_rows > 0
    ? `${pack.grid_cols}×${pack.grid_rows}`
    : "";
}

export function formatJoinedPretty(joinedAt: string): string {
  const dt = new Date(joinedAt);
  if (Number.isNaN(dt.getTime())) {
    return joinedAt.slice(0, 10);
  }
  const day = String(dt.getUTCDate()).padStart(2, "0");
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const yearStr = String(dt.getUTCFullYear());
  const yearPretty =
    yearStr.length === 4 && yearStr.startsWith("20")
      ? `2к${yearStr.slice(2)}`
      : yearStr;
  return `${day}.${month}.${yearPretty}`;
}

export interface ImageInfo {
  width: number;
  height: number;
  hasAlpha: boolean;
  sourceFormat: string;
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface EncodedAsset {
  data: Uint8Array;
  filename: string;
  width: number;
  height: number;
  mimeExt: "png" | "webp";
}

export interface FsmRecord {
  state: string | null;
  data: Record<string, unknown>;
}

// --- Telegram Bot API 9.4/9.5 subset types ---

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TgChat {
  id: number;
  type: string;
}

export interface TgPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TgDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TgSticker {
  file_id: string;
  file_unique_id: string;
  type?: string;
  width: number;
  height: number;
  is_animated?: boolean;
  is_video?: boolean;
  emoji?: string;
  custom_emoji_id?: string;
  file_size?: number;
}

export interface TgAnimation {
  file_id: string;
  file_unique_id: string;
}

export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  date: number;
  media_group_id?: string;
  text?: string;
  caption?: string;
  photo?: TgPhotoSize[];
  document?: TgDocument;
  sticker?: TgSticker;
  animation?: TgAnimation;
  video?: { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgInlineQuery {
  id: string;
  from: TgUser;
  query: string;
  offset: string;
  chat_type?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
  inline_query?: TgInlineQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  icon_custom_emoji_id?: string;
  style?: "primary" | "success" | "danger";
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface InputTextMessageContent {
  message_text: string;
  parse_mode?: "HTML" | "MarkdownV2";
  link_preview_options?: { is_disabled?: boolean };
}

export interface InlineQueryResultArticle {
  type: "article";
  id: string;
  title: string;
  description?: string;
  input_message_content: InputTextMessageContent;
  reply_markup?: InlineKeyboardMarkup;
}

export interface InlineQueryResultCachedSticker {
  type: "sticker";
  id: string;
  sticker_file_id: string;
  reply_markup?: InlineKeyboardMarkup;
}

export type InlineQueryResult = InlineQueryResultArticle | InlineQueryResultCachedSticker;

export interface InlineQueryResultsButton {
  text: string;
  start_parameter?: string;
}

export interface InputSticker {
  sticker: string;
  format: "static" | "animated" | "video";
  emoji_list: string[];
  keywords?: string[];
}

export type PendingAlbumKind = "replace_panel" | "emoji_panel" | "sticker_panel" | "quick_album";

export interface PendingAlbum {
  userId: number;
  chatId: number;
  kind: PendingAlbumKind;
  mediaGroupId: string;
  panelMessageId: number | null;
  fileIds: string[];
  firstInfo: ImageInfo | null;
  flushAt: number;
}

// --- Background job records for Durable Object Alarms ---

export type JobKind = "puzzle" | "emoji" | "sticker" | "broadcast";
export type JobPhase = "prepare" | "upload" | "publish" | "append" | "finalize";

export interface BuildJob {
  id: string;
  userId: number;
  chatId: number;
  kind: JobKind;
  phase: JobPhase;
  progressMessageId: number | null;
  animated: boolean;
  effectKey: string;
  // Puzzle options
  cols?: number;
  rows?: number;
  fitMode?: FitMode;
  seamMode?: SeamMode;
  sharpen?: boolean;
  customTitle?: string | null;
  // Emoji / Sticker pack options
  targetPackId?: number | null;
  manualTag?: boolean;
  replaceIds?: string[];
  targetShortName?: string | null;
  targetTitle?: string | null;
  needsRepainting?: boolean;
  fallbackEmoji: string;
  outlinePx?: number;
  rounded?: boolean;
  shadow?: boolean;
  squareFit?: boolean;
  // Processing state
  sourceFileId?: string;
  queueFileIds?: string[];
  canvasWidth?: number;
  canvasHeight?: number;
  totalItems: number;
  processedCount: number;
  uploadedFileIds: string[];
  shortName?: string;
  packTitle?: string;
  appendIndex: number;
  retries: number;
  resumeAt?: number;
  pacing?: boolean;
  createdAt: number;
  // Admin broadcast state
  broadcastFromChatId?: number;
  broadcastMessageId?: number;
  broadcastButtonText?: string | null;
  broadcastButtonUrl?: string | null;
  broadcastCursorUserId?: number;
  broadcastTotal?: number;
  broadcastSent?: number;
  broadcastBlocked?: number;
  broadcastFailed?: number;
}
