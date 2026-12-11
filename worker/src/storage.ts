/** SQLite-backed Durable Object storage repository (100% available on Cloudflare Workers Free). */

import {
  normalizeSeamMode,
  type BuildJob,
  type FsmRecord,
  type PackRecord,
  type PackType,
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
    packsTotal: number;
    puzzlesTotal: number;
    emojisTotal: number;
    stickersTotal: number;
    activeJobs: number;
  } {
    const uRows = this.sql
      .exec(
        `SELECT
           COUNT(*) AS users_total,
           COALESCE(SUM(puzzles_count), 0) AS puzzles_total,
           COALESCE(SUM(emojis_count), 0) AS emojis_total,
           COALESCE(SUM(stickers_count), 0) AS stickers_total
         FROM users`,
      )
      .toArray();
    const pRows = this.sql.exec("SELECT COUNT(*) AS cnt FROM packs").toArray();
    const jRows = this.sql.exec("SELECT COUNT(*) AS cnt FROM jobs").toArray();
    const u = uRows[0] ?? {};
    return {
      usersTotal: Number(u.users_total ?? 0),
      packsTotal: Number(pRows[0]?.cnt ?? 0),
      puzzlesTotal: Number(u.puzzles_total ?? 0),
      emojisTotal: Number(u.emojis_total ?? 0),
      stickersTotal: Number(u.stickers_total ?? 0),
      activeJobs: Number(jRows[0]?.cnt ?? 0),
    };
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

  deletePackRecord(packId: number, userId: number): void {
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

  getNextJob(): BuildJob | null {
    const rows = this.sql
      .exec("SELECT job_json FROM jobs ORDER BY created_at ASC LIMIT 1")
      .toArray();
    if (rows.length === 0) return null;
    return JSON.parse(String(rows[0].job_json)) as BuildJob;
  }

  hasActiveJobForUser(userId: number): boolean {
    const rows = this.sql.exec("SELECT job_json FROM jobs").toArray();
    for (const r of rows) {
      try {
        const j = JSON.parse(String(r.job_json)) as BuildJob;
        if (j.userId === userId) return true;
      } catch {
        // ignore
      }
    }
    return false;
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
