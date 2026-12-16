/** SQLite-backed Durable Object storage repository (100% available on Cloudflare Workers Free). */

import {
  normalizeSeamMode,
  type BuildJob,
  type FsmRecord,
  type ImageInfo,
  type PackRecord,
  type PackType,
  type PendingAlbum,
  type PendingAlbumKind,
  type RequiredChannel,
  type UserProfile,
} from "./types.ts";

const ALLOWED_SETTING_FIELDS = new Set([
  "effect_key",
  "animations_enabled",
  "sharpen_enabled",
  "default_puzzle_fit",
  "default_puzzle_seam",
  "default_emoji_fit",
  "sticker_outline",
  "sticker_rounded",
  "sticker_shadow",
  "sticker_square",
]);

export class BotStorage {
  constructor(
    private readonly sql: SqlStorage,
    private readonly defaultEffectKey: string = "fire",
    private readonly defaultAnimations: boolean = true,
  ) {
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        user_id INTEGER PRIMARY KEY,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT '',
        joined_at TEXT NOT NULL,
        effect_key TEXT NOT NULL DEFAULT 'fire',
        animations_enabled INTEGER NOT NULL DEFAULT 1,
        sharpen_enabled INTEGER NOT NULL DEFAULT 1,
        default_puzzle_fit TEXT NOT NULL DEFAULT 'fit',
        default_puzzle_seam TEXT NOT NULL DEFAULT 'ios_fix',
        default_emoji_fit TEXT NOT NULL DEFAULT 'fit',
        sticker_outline INTEGER NOT NULL DEFAULT 0,
        sticker_rounded INTEGER NOT NULL DEFAULT 0,
        sticker_shadow INTEGER NOT NULL DEFAULT 0,
        sticker_square INTEGER NOT NULL DEFAULT 0,
        puzzles_count INTEGER NOT NULL DEFAULT 0,
        emojis_count INTEGER NOT NULL DEFAULT 0,
        stickers_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS packs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        pack_type TEXT NOT NULL,
        short_name TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        items_count INTEGER NOT NULL DEFAULT 0,
        grid_cols INTEGER NOT NULL DEFAULT 0,
        grid_rows INTEGER NOT NULL DEFAULT 0,
        emoji_ids_json TEXT NOT NULL DEFAULT '[]',
        needs_repainting INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_packs_user_type ON packs(user_id, pack_type, id DESC);

      CREATE TABLE IF NOT EXISTS pack_links (
        pack_id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS pack_visits (
        pack_id INTEGER NOT NULL, visitor INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (pack_id, visitor)
      );

      CREATE TABLE IF NOT EXISTS banner_cache (
        banner_key TEXT PRIMARY KEY,
        file_id TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fsm_state (
        user_id INTEGER PRIMARY KEY,
        state TEXT,
        data_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS upload_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        prefix TEXT NOT NULL,
        file_id TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_queue_user_prefix ON upload_queue(user_id, prefix, id ASC);

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        job_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS job_blobs (
        job_id TEXT PRIMARY KEY,
        data BLOB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS seen_updates (
        update_id INTEGER PRIMARY KEY,
        seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_albums (
        user_id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        media_group_id TEXT NOT NULL,
        panel_message_id INTEGER,
        file_ids_json TEXT NOT NULL DEFAULT '[]',
        first_info_json TEXT,
        flush_at INTEGER NOT NULL
      );
    `);

    // One-time migration: switch legacy default 'seamless' users to 'ios_fix' so Telegram iOS
    // row-overlap compensation works immediately out of the box without resetting future user choices.
    if (!this.getMeta("migrated_ios_seam_v1")) {
      this.sql.exec(
        "UPDATE users SET default_puzzle_seam = 'ios_fix' WHERE default_puzzle_seam = 'seamless'",
      );
      this.setMeta("migrated_ios_seam_v1", "1");
    }
  }

  // --- Update deduplication ---

  markUpdateSeen(updateId: number): boolean {
    const existing = this.sql
      .exec("SELECT update_id FROM seen_updates WHERE update_id = ?", updateId)
      .toArray();
    if (existing.length > 0) return false;
    const now = Date.now();
    this.sql.exec(
      "INSERT OR IGNORE INTO seen_updates (update_id, seen_at) VALUES (?, ?)",
      updateId,
      now,
    );
    // Periodically prune old update IDs (keep last 24h)
    if (updateId % 25 === 0) {
      this.sql.exec("DELETE FROM seen_updates WHERE seen_at < ?", now - 24 * 60 * 60 * 1000);
    }
    return true;
  }

  // --- Meta KV ---

  getMeta(key: string): string | null {
    const rows = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray();
    return rows.length > 0 ? String(rows[0].value) : null;
  }

  setMeta(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  deleteMeta(key: string): void {
    this.sql.exec("DELETE FROM meta WHERE key = ?", key);
  }

  // --- Users ---

  private rowToUser(row: Record<string, SqlStorageValue>): UserProfile {
    return {
      user_id: Number(row.user_id),
      username: row.username != null ? String(row.username) : null,
      first_name: String(row.first_name ?? ""),
      joined_at: String(row.joined_at),
      effect_key: String(row.effect_key ?? "fire"),
      animations_enabled: Boolean(row.animations_enabled),
      sharpen_enabled: Boolean(row.sharpen_enabled),
      default_puzzle_fit: (String(row.default_puzzle_fit) === "cover" ? "cover" : "fit"),
      default_puzzle_seam: normalizeSeamMode(row.default_puzzle_seam),
      default_emoji_fit: (String(row.default_emoji_fit) === "cover" ? "cover" : "fit"),
      sticker_outline: Number(row.sticker_outline ?? 0),
      sticker_rounded: Boolean(row.sticker_rounded),
      sticker_shadow: Boolean(row.sticker_shadow),
      sticker_square: Boolean(row.sticker_square),
      puzzles_count: Number(row.puzzles_count ?? 0),
      emojis_count: Number(row.emojis_count ?? 0),
      stickers_count: Number(row.stickers_count ?? 0),
    };
  }

  ensureUser(userId: number, username: string | null = null, firstName = ""): UserProfile {
    const now = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO users (user_id, username, first_name, joined_at, effect_key, animations_enabled)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         username = excluded.username,
         first_name = excluded.first_name`,
      userId,
      username,
      firstName,
      now,
      this.defaultEffectKey,
      this.defaultAnimations ? 1 : 0,
    );
    return this.getUser(userId);
  }

  getUser(userId: number): UserProfile {
    const rows = this.sql.exec("SELECT * FROM users WHERE user_id = ?", userId).toArray();
    if (rows.length === 0) {
      return this.ensureUser(userId);
    }
    return this.rowToUser(rows[0]);
  }

  updateUserSetting(userId: number, field: string, value: string | number | boolean): UserProfile {
    if (!ALLOWED_SETTING_FIELDS.has(field)) {
      throw new Error(`Unsupported setting field: ${field}`);
    }
    this.ensureUser(userId);
    const dbVal = typeof value === "boolean" ? (value ? 1 : 0) : value;
    this.sql.exec(`UPDATE users SET ${field} = ? WHERE user_id = ?`, dbVal, userId);
    return this.getUser(userId);
  }

  incrementStats(
    userId: number,
    delta: { puzzles?: number; emojis?: number; stickers?: number },
  ): void {
    this.sql.exec(
      `UPDATE users
       SET puzzles_count = puzzles_count + ?,
           emojis_count = emojis_count + ?,
           stickers_count = stickers_count + ?
       WHERE user_id = ?`,
      delta.puzzles ?? 0,
      delta.emojis ?? 0,
      delta.stickers ?? 0,
      userId,
    );
  }

  getGlobalStats(): {
    usersTotal: number;
    usersLast24h: number;
    usersLast7d: number;
    packsTotal: number;
    puzzlesTotal: number;
    emojisTotal: number;
    stickersTotal: number;
    activeJobs: number;
    hasActiveBroadcast: boolean;
  } {
    const now = Date.now();
    const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const since7d = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
    const uRows = this.sql
      .exec(
        `SELECT
           COUNT(*) AS users_total,
           COALESCE(SUM(CASE WHEN joined_at >= ? THEN 1 ELSE 0 END), 0) AS users_24h,
           COALESCE(SUM(CASE WHEN joined_at >= ? THEN 1 ELSE 0 END), 0) AS users_7d,
           COALESCE(SUM(puzzles_count), 0) AS puzzles_total,
           COALESCE(SUM(emojis_count), 0) AS emojis_total,
           COALESCE(SUM(stickers_count), 0) AS stickers_total
         FROM users`,
        since24h,
        since7d,
      )
      .toArray();
    const pRows = this.sql.exec("SELECT COUNT(*) AS cnt FROM packs").toArray();
    const jRows = this.sql.exec("SELECT job_json FROM jobs").toArray();
    let hasActiveBroadcast = false;
    for (const r of jRows) {
      try {
        const j = JSON.parse(String(r.job_json)) as BuildJob;
        if (j.kind === "broadcast") hasActiveBroadcast = true;
      } catch {
        // ignore
      }
    }
    const u = uRows[0] ?? {};
    return {
      usersTotal: Number(u.users_total ?? 0),
      usersLast24h: Number(u.users_24h ?? 0),
      usersLast7d: Number(u.users_7d ?? 0),
      packsTotal: Number(pRows[0]?.cnt ?? 0),
      puzzlesTotal: Number(u.puzzles_total ?? 0),
      emojisTotal: Number(u.emojis_total ?? 0),
      stickersTotal: Number(u.stickers_total ?? 0),
      activeJobs: jRows.length,
      hasActiveBroadcast,
    };
  }

  listUserIdsAfter(lastUserId: number, limit: number): number[] {
    const rows = this.sql
      .exec(
        "SELECT user_id FROM users WHERE user_id > ? ORDER BY user_id ASC LIMIT ?",
        lastUserId,
        limit,
      )
      .toArray();
    return rows.map((r) => Number(r.user_id));
  }

  // --- Dynamic mandatory subscription channels (sponsors / ОП) ---

  getDynamicRequiredChannels(fallback: readonly RequiredChannel[]): {
    enabled: boolean;
    channels: RequiredChannel[];
    isCustom: boolean;
  } {
    const enabled = this.getMeta("req_channels_enabled") !== "0";
    const raw = this.getMeta("req_channels_json");
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid: RequiredChannel[] = [];
          for (const item of parsed) {
            if (
              item &&
              typeof item === "object" &&
              typeof (item as RequiredChannel).chatId === "string" &&
              typeof (item as RequiredChannel).url === "string"
            ) {
              valid.push({
                chatId: (item as RequiredChannel).chatId,
                title: String((item as RequiredChannel).title || (item as RequiredChannel).chatId),
                url: (item as RequiredChannel).url,
              });
            }
          }
          return { enabled, channels: valid, isCustom: true };
        }
      } catch {
        // Fall through to default env channels if JSON was corrupted
      }
    }
    return { enabled, channels: [...fallback], isCustom: false };
  }

  setDynamicRequiredChannels(channels: RequiredChannel[]): void {
    this.setMeta("req_channels_json", JSON.stringify(channels));
  }

  setRequiredChannelsEnabled(enabled: boolean): void {
    this.setMeta("req_channels_enabled", enabled ? "1" : "0");
  }

  resetDynamicRequiredChannels(): void {
    this.deleteMeta("req_channels_json");
    this.setMeta("req_channels_enabled", "1");
  }

  // --- Packs ---

  private rowToPack(row: Record<string, SqlStorageValue>): PackRecord {
    let emojiIds: string[] = [];
    try {
      const parsed = JSON.parse(String(row.emoji_ids_json ?? "[]"));
      if (Array.isArray(parsed)) emojiIds = parsed.map(String);
    } catch {
      emojiIds = [];
    }
    return {
      id: Number(row.id),
      user_id: Number(row.user_id),
      pack_type: String(row.pack_type) as PackType,
      short_name: String(row.short_name),
      title: String(row.title),
      items_count: Number(row.items_count ?? 0),
      grid_cols: Number(row.grid_cols ?? 0),
      grid_rows: Number(row.grid_rows ?? 0),
      emoji_ids: emojiIds,
      needs_repainting: Boolean(row.needs_repainting),
      created_at: String(row.created_at),
    };
  }

  createPackRecord(params: {
    userId: number;
    packType: PackType;
    shortName: string;
    title: string;
    itemsCount: number;
    gridCols?: number;
    gridRows?: number;
    emojiIds?: string[];
    needsRepainting?: boolean;
  }): PackRecord {
    const now = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO packs (
         user_id, pack_type, short_name, title, items_count,
         grid_cols, grid_rows, emoji_ids_json, needs_repainting, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params.userId,
      params.packType,
      params.shortName,
      params.title,
      params.itemsCount,
      params.gridCols ?? 0,
      params.gridRows ?? 0,
      JSON.stringify(params.emojiIds ?? []),
      params.needsRepainting ? 1 : 0,
      now,
    );
    const rows = this.sql
      .exec("SELECT * FROM packs WHERE short_name = ? LIMIT 1", params.shortName)
      .toArray();
    if (rows.length === 0) throw new Error("Failed reading created pack record");
    return this.rowToPack(rows[0]);
  }

  getPack(packId: number, userId?: number): PackRecord | null {
    const rows =
      userId !== undefined
        ? this.sql
            .exec("SELECT * FROM packs WHERE id = ? AND user_id = ?", packId, userId)
            .toArray()
        : this.sql.exec("SELECT * FROM packs WHERE id = ?", packId).toArray();
    return rows.length > 0 ? this.rowToPack(rows[0]) : null;
  }

  listPacks(
    userId: number,
    opts: { packType?: PackType | null; limit?: number; offset?: number } = {},
  ): PackRecord[] {
    const limit = opts.limit ?? 10;
    const offset = opts.offset ?? 0;
    const rows = opts.packType
      ? this.sql
          .exec(
            "SELECT * FROM packs WHERE user_id = ? AND pack_type = ? ORDER BY id DESC LIMIT ? OFFSET ?",
            userId,
            opts.packType,
            limit,
            offset,
          )
          .toArray()
      : this.sql
          .exec(
            "SELECT * FROM packs WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
            userId,
            limit,
            offset,
          )
          .toArray();
    return rows.map((r) => this.rowToPack(r));
  }

  countPacks(userId: number, packType?: PackType | null): number {
    const rows = packType
      ? this.sql
          .exec(
            "SELECT COUNT(*) AS cnt FROM packs WHERE user_id = ? AND pack_type = ?",
            userId,
            packType,
          )
          .toArray()
      : this.sql.exec("SELECT COUNT(*) AS cnt FROM packs WHERE user_id = ?", userId).toArray();
    return rows.length > 0 ? Number(rows[0].cnt ?? 0) : 0;
  }

  updatePackItems(packId: number, itemsCount: number, emojiIds?: string[]): void {
    if (emojiIds !== undefined) {
      this.sql.exec(
        "UPDATE packs SET items_count = ?, emoji_ids_json = ? WHERE id = ?",
        itemsCount,
        JSON.stringify(emojiIds),
        packId,
      );
    } else {
      this.sql.exec("UPDATE packs SET items_count = ? WHERE id = ?", itemsCount, packId);
    }
  }

  updatePackTitle(packId: number, userId: number, title: string): void {
    this.sql.exec(
      "UPDATE packs SET title = ? WHERE id = ? AND user_id = ?",
      title,
      packId,
      userId,
    );
  }

  packLink(packId: number): string {
    this.sql.exec("INSERT OR IGNORE INTO pack_links VALUES (?, ?)", packId,
      crypto.randomUUID().replaceAll("-", ""));
    return String(this.sql.exec("SELECT token FROM pack_links WHERE pack_id = ?", packId).toArray()[0].token);
  }

  visitPack(token: string, visitor: number, confirm = false): PackRecord | null {
    const row = this.sql.exec("SELECT pack_id FROM pack_links WHERE token = ?", token).toArray()[0];
    const pack = row ? this.getPack(Number(row.pack_id)) : null;
    if (!pack || pack.user_id === visitor) return pack;
    this.sql.exec(
      `INSERT INTO pack_visits VALUES (?, ?, ?) ON CONFLICT(pack_id, visitor)
       DO UPDATE SET confirmed = MAX(confirmed, excluded.confirmed)`, pack.id, visitor, Number(confirm));
    return pack;
  }

  packReach(packId: number) {
    const row = this.sql.exec(
      "SELECT COUNT(*) AS visitors, SUM(confirmed) AS confirmed FROM pack_visits WHERE pack_id = ?", packId,
    ).toArray()[0];
    return { visitors: Number(row.visitors), confirmed: Number(row.confirmed ?? 0) };
  }

  deletePackRecord(packId: number, userId: number): void {
    if (!this.getPack(packId, userId)) return;
    this.sql.exec("DELETE FROM pack_links WHERE pack_id = ?", packId);
    this.sql.exec("DELETE FROM pack_visits WHERE pack_id = ?", packId);
    this.sql.exec("DELETE FROM packs WHERE id = ? AND user_id = ?", packId, userId);
  }

  // --- Banner cache ---

  getBannerFileId(bannerKey: string): string | null {
    const rows = this.sql
      .exec("SELECT file_id FROM banner_cache WHERE banner_key = ?", bannerKey)
      .toArray();
    return rows.length > 0 ? String(rows[0].file_id) : null;
  }

  setBannerFileId(bannerKey: string, fileId: string): void {
    this.sql.exec(
      `INSERT INTO banner_cache (banner_key, file_id) VALUES (?, ?)
       ON CONFLICT(banner_key) DO UPDATE SET file_id = excluded.file_id`,
      bannerKey,
      fileId,
    );
  }

  // --- FSM state ---

  getFsm(userId: number): FsmRecord {
    const rows = this.sql
      .exec("SELECT state, data_json FROM fsm_state WHERE user_id = ?", userId)
      .toArray();
    if (rows.length === 0) return { state: null, data: {} };
    let data: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(rows[0].data_json ?? "{}"));
      if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
    } catch {
      data = {};
    }
    return {
      state: rows[0].state != null ? String(rows[0].state) : null,
      data,
    };
  }

  setFsmState(userId: number, state: string | null, data?: Record<string, unknown>): void {
    const current = data !== undefined ? data : this.getFsm(userId).data;
    this.sql.exec(
      `INSERT INTO fsm_state (user_id, state, data_json) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, data_json = excluded.data_json`,
      userId,
      state,
      JSON.stringify(current),
    );
  }

  updateFsmData(userId: number, patch: Record<string, unknown>): Record<string, unknown> {
    const cur = this.getFsm(userId);
    const merged = { ...cur.data, ...patch };
    this.sql.exec(
      `INSERT INTO fsm_state (user_id, state, data_json) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET data_json = excluded.data_json`,
      userId,
      cur.state,
      JSON.stringify(merged),
    );
    return merged;
  }

  clearFsm(userId: number): void {
    this.sql.exec("DELETE FROM fsm_state WHERE user_id = ?", userId);
  }

  // --- Upload queues (stored as Telegram file_ids) ---

  appendQueue(prefix: string, userId: number, fileId: string): number {
    this.sql.exec(
      "INSERT INTO upload_queue (user_id, prefix, file_id) VALUES (?, ?, ?)",
      userId,
      prefix,
      fileId,
    );
    return this.countQueue(prefix, userId);
  }

  readQueue(prefix: string, userId: number): string[] {
    const rows = this.sql
      .exec(
        "SELECT file_id FROM upload_queue WHERE user_id = ? AND prefix = ? ORDER BY id ASC",
        userId,
        prefix,
      )
      .toArray();
    return rows.map((r) => String(r.file_id));
  }

  countQueue(prefix: string, userId: number): number {
    const rows = this.sql
      .exec(
        "SELECT COUNT(*) AS cnt FROM upload_queue WHERE user_id = ? AND prefix = ?",
        userId,
        prefix,
      )
      .toArray();
    return rows.length > 0 ? Number(rows[0].cnt ?? 0) : 0;
  }

  clearQueue(prefix: string, userId: number): void {
    this.sql.exec("DELETE FROM upload_queue WHERE user_id = ? AND prefix = ?", userId, prefix);
  }

  // --- Pending media_group album debounce ---

  private rowToPendingAlbum(row: Record<string, SqlStorageValue>): PendingAlbum {
    let fileIds: string[] = [];
    try {
      const parsed = JSON.parse(String(row.file_ids_json ?? "[]"));
      if (Array.isArray(parsed)) fileIds = parsed.map(String);
    } catch {
      fileIds = [];
    }
    let firstInfo: ImageInfo | null = null;
    if (row.first_info_json != null) {
      try {
        const parsed = JSON.parse(String(row.first_info_json));
        if (parsed && typeof parsed === "object") firstInfo = parsed as ImageInfo;
      } catch {
        firstInfo = null;
      }
    }
    return {
      userId: Number(row.user_id),
      chatId: Number(row.chat_id),
      kind: String(row.kind) as PendingAlbumKind,
      mediaGroupId: String(row.media_group_id),
      panelMessageId: row.panel_message_id != null ? Number(row.panel_message_id) : null,
      fileIds,
      firstInfo,
      flushAt: Number(row.flush_at),
    };
  }

  upsertPendingAlbum(params: {
    userId: number;
    chatId: number;
    kind: PendingAlbumKind;
    mediaGroupId: string;
    panelMessageId?: number | null;
    fileId: string;
    firstInfo?: ImageInfo | null;
    flushAt: number;
    maxItems?: number;
    archiveFiles?: string[];
  }): PendingAlbum {
    const existingRows = this.sql
      .exec("SELECT * FROM pending_albums WHERE user_id = ?", params.userId)
      .toArray();
    const incoming = params.archiveFiles ?? [params.fileId];
    let fileIds = [...incoming];
    let firstInfo: ImageInfo | null = params.firstInfo ?? null;
    let panelMessageId: number | null = params.panelMessageId ?? null;

    if (existingRows.length > 0) {
      const prev = this.rowToPendingAlbum(existingRows[0]);
      if (prev.kind === params.kind && (prev.mediaGroupId === params.mediaGroupId || params.kind === "quick_album")) {
        fileIds = [...prev.fileIds];
        const fresh = incoming.filter(id => !fileIds.includes(id));
        if (!params.maxItems || fileIds.length + fresh.length <= params.maxItems) fileIds.push(...fresh);
        if (prev.firstInfo) firstInfo = prev.firstInfo;
        if (panelMessageId === null && prev.panelMessageId !== null) {
          panelMessageId = prev.panelMessageId;
        }
      }
    }

    this.sql.exec(
      `INSERT INTO pending_albums (
         user_id, chat_id, kind, media_group_id, panel_message_id, file_ids_json, first_info_json, flush_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         chat_id = excluded.chat_id,
         kind = excluded.kind,
         media_group_id = excluded.media_group_id,
         panel_message_id = excluded.panel_message_id,
         file_ids_json = excluded.file_ids_json,
         first_info_json = excluded.first_info_json,
         flush_at = excluded.flush_at`,
      params.userId,
      params.chatId,
      params.kind,
      params.mediaGroupId,
      panelMessageId,
      JSON.stringify(fileIds),
      firstInfo ? JSON.stringify(firstInfo) : null,
      params.flushAt,
    );

    return {
      userId: params.userId,
      chatId: params.chatId,
      kind: params.kind,
      mediaGroupId: params.mediaGroupId,
      panelMessageId,
      fileIds,
      firstInfo,
      flushAt: params.flushAt,
    };
  }

  popDuePendingAlbums(nowMs: number): PendingAlbum[] {
    const rows = this.sql
      .exec("SELECT * FROM pending_albums WHERE flush_at <= ? ORDER BY flush_at ASC", nowMs)
      .toArray();
    if (rows.length === 0) return [];
    const albums = rows.map((r) => this.rowToPendingAlbum(r));
    for (const album of albums) {
      this.sql.exec("DELETE FROM pending_albums WHERE user_id = ?", album.userId);
    }
    return albums;
  }

  getNextPendingAlbumFlushAt(): number | null {
    const rows = this.sql
      .exec("SELECT MIN(flush_at) AS next_at FROM pending_albums")
      .toArray();
    if (rows.length === 0 || rows[0].next_at == null) return null;
    return Number(rows[0].next_at);
  }

  clearPendingAlbum(userId: number): void {
    this.sql.exec("DELETE FROM pending_albums WHERE user_id = ?", userId);
  }

  // --- Background Alarm Jobs ---

  saveJob(job: BuildJob): void {
    this.sql.exec(
      `INSERT INTO jobs (id, job_json, created_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET job_json = excluded.job_json`,
      job.id,
      JSON.stringify(job),
      job.createdAt,
    );
  }

  /** Prefer interactive user build jobs before background broadcasts so users never wait. */
  getNextJob(): BuildJob | null {
    const rows = this.sql
      .exec("SELECT job_json FROM jobs ORDER BY created_at ASC")
      .toArray();
    if (rows.length === 0) return null;
    const now = Date.now();
    let sleeping: BuildJob | null = null;
    let fallbackBroadcast: BuildJob | null = null;
    for (const row of rows) {
      try {
        const job = JSON.parse(String(row.job_json)) as BuildJob;
        if (job.resumeAt && job.resumeAt > now) {
          if (!sleeping || job.resumeAt < sleeping.resumeAt!) sleeping = job;
          continue;
        }
        if (job.kind !== "broadcast") return job;
        if (!fallbackBroadcast) fallbackBroadcast = job;
      } catch {
        // ignore corrupted row
      }
    }
    return fallbackBroadcast ?? sleeping;
  }

  hasJob(id: string): boolean {
    return this.sql.exec("SELECT 1 FROM jobs WHERE id = ?", id).toArray().length > 0;
  }

  hasActiveJobForUser(userId: number): boolean {
    return this.activeJobForUser(userId) !== null;
  }

  activeJobForUser(userId: number): BuildJob | null {
    const rows = this.sql.exec("SELECT job_json FROM jobs").toArray();
    for (const r of rows) {
      try {
        const j = JSON.parse(String(r.job_json)) as BuildJob;
        if (j.userId === userId && j.kind !== "broadcast") return j;
      } catch {
        // ignore
      }
    }
    return null;
  }

  getActiveBroadcastJob(): BuildJob | null {
    const rows = this.sql.exec("SELECT job_json FROM jobs ORDER BY created_at ASC").toArray();
    for (const r of rows) {
      try {
        const j = JSON.parse(String(r.job_json)) as BuildJob;
        if (j.kind === "broadcast") return j;
      } catch {
        // ignore
      }
    }
    return null;
  }

  cancelBroadcastJobs(): number {
    const rows = this.sql.exec("SELECT id, job_json FROM jobs").toArray();
    let count = 0;
    for (const r of rows) {
      try {
        const j = JSON.parse(String(r.job_json)) as BuildJob;
        if (j.kind === "broadcast") {
          this.deleteJob(String(r.id));
          count++;
        }
      } catch {
        // ignore
      }
    }
    return count;
  }

  deleteJob(jobId: string): void {
    this.sql.exec("DELETE FROM jobs WHERE id = ?", jobId);
    this.sql.exec("DELETE FROM job_blobs WHERE job_id = ?", jobId);
  }

  saveJobBlob(jobId: string, bytes: Uint8Array): void {
    this.sql.exec(
      `INSERT INTO job_blobs (job_id, data) VALUES (?, ?)
       ON CONFLICT(job_id) DO UPDATE SET data = excluded.data`,
      jobId,
      bytes,
    );
  }

  getJobBlob(jobId: string): Uint8Array | null {
    const rows = this.sql.exec("SELECT data FROM job_blobs WHERE job_id = ?", jobId).toArray();
    if (rows.length === 0) return null;
    const raw: unknown = rows[0].data;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (ArrayBuffer.isView(raw)) {
      return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    }
    return null;
  }
}
