"""Async SQLite persistence for users, preferences, statistics, packs, and banner file_ids."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import aiosqlite

PackType = Literal["puzzle", "emoji", "sticker"]


@dataclass(slots=True)
class UserProfile:
    """User record with preferences and lifetime statistics."""

    user_id: int
    username: str | None
    first_name: str
    joined_at: str
    effect_key: str
    animations_enabled: bool
    sharpen_enabled: bool
    default_puzzle_fit: Literal["fit", "cover"]
    default_puzzle_seam: Literal["seamless", "text_safe"]
    default_emoji_fit: Literal["fit", "cover"]
    sticker_outline: int
    sticker_rounded: bool
    sticker_shadow: bool
    sticker_square: bool
    puzzles_count: int
    emojis_count: int
    stickers_count: int

    @property
    def joined_pretty(self) -> str:
        """Format join date cleanly (e.g. '10.12.2к26' style)."""
        try:
            dt = datetime.fromisoformat(self.joined_at)
        except ValueError:
            return self.joined_at[:10]
        year_str = str(dt.year)
        if len(year_str) == 4 and year_str.startswith("20"):
            year_pretty = f"2к{year_str[2:]}"
        else:
            year_pretty = year_str
        return f"{dt.day:02d}.{dt.month:02d}.{year_pretty}"


@dataclass(slots=True)
class PackRecord:
    """Stored Telegram pack created by a user."""

    id: int
    user_id: int
    pack_type: PackType
    short_name: str
    title: str
    items_count: int
    grid_cols: int
    grid_rows: int
    emoji_ids: list[str]
    needs_repainting: bool
    created_at: str

    @property
    def url(self) -> str:
        if self.pack_type == "sticker":
            return f"https://t.me/addstickers/{self.short_name}"
        return f"https://t.me/addemoji/{self.short_name}"

    @property
    def grid_label(self) -> str:
        if self.grid_cols > 0 and self.grid_rows > 0:
            return f"{self.grid_cols}×{self.grid_rows}"
        return ""


SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT NOT NULL DEFAULT '',
    joined_at TEXT NOT NULL,
    effect_key TEXT NOT NULL DEFAULT 'fire',
    animations_enabled INTEGER NOT NULL DEFAULT 1,
    sharpen_enabled INTEGER NOT NULL DEFAULT 1,
    default_puzzle_fit TEXT NOT NULL DEFAULT 'fit',
    default_puzzle_seam TEXT NOT NULL DEFAULT 'seamless',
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
    pack_type TEXT NOT NULL CHECK(pack_type IN ('puzzle', 'emoji', 'sticker')),
    short_name TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    items_count INTEGER NOT NULL DEFAULT 0,
    grid_cols INTEGER NOT NULL DEFAULT 0,
    grid_rows INTEGER NOT NULL DEFAULT 0,
    emoji_ids_json TEXT NOT NULL DEFAULT '[]',
    needs_repainting INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_packs_user_type ON packs(user_id, pack_type, id DESC);

CREATE TABLE IF NOT EXISTS banner_cache (
    banner_key TEXT PRIMARY KEY,
    file_id TEXT NOT NULL
);
"""


class Storage:
    """Async SQLite repository for the Studio bot."""

    def __init__(self, db_path: Path, *, default_effects: bool = True, default_animations: bool = True) -> None:
        self.db_path = db_path
        self._default_effect_key = "fire" if default_effects else "off"
        self._default_animations = 1 if default_animations else 0
        self._conn: aiosqlite.Connection | None = None

    async def init(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(self.db_path)
        self._conn.row_factory = aiosqlite.Row
        await self._conn.executescript(SCHEMA_SQL)
        await self._conn.commit()

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None

    @property
    def conn(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("Storage is not initialized. Call `await storage.init()` first.")
        return self._conn

    @staticmethod
    def _row_to_user(row: aiosqlite.Row) -> UserProfile:
        return UserProfile(
            user_id=row["user_id"],
            username=row["username"],
            first_name=row["first_name"],
            joined_at=row["joined_at"],
            effect_key=row["effect_key"],
            animations_enabled=bool(row["animations_enabled"]),
            sharpen_enabled=bool(row["sharpen_enabled"]),
            default_puzzle_fit=row["default_puzzle_fit"],
            default_puzzle_seam=row["default_puzzle_seam"],
            default_emoji_fit=row["default_emoji_fit"],
            sticker_outline=row["sticker_outline"],
            sticker_rounded=bool(row["sticker_rounded"]),
            sticker_shadow=bool(row["sticker_shadow"]),
            sticker_square=bool(row["sticker_square"]),
            puzzles_count=row["puzzles_count"],
            emojis_count=row["emojis_count"],
            stickers_count=row["stickers_count"],
        )

    @staticmethod
    def _row_to_pack(row: aiosqlite.Row) -> PackRecord:
        try:
            emoji_ids = json.loads(row["emoji_ids_json"] or "[]")
        except json.JSONDecodeError:
            emoji_ids = []
        return PackRecord(
            id=row["id"],
            user_id=row["user_id"],
            pack_type=row["pack_type"],
            short_name=row["short_name"],
            title=row["title"],
            items_count=row["items_count"],
            grid_cols=row["grid_cols"],
            grid_rows=row["grid_rows"],
            emoji_ids=emoji_ids,
            needs_repainting=bool(row["needs_repainting"]),
            created_at=row["created_at"],
        )

    async def ensure_user(self, user_id: int, username: str | None = None, first_name: str = "") -> UserProfile:
        """Create user record if missing, or refresh display name / username."""
        now = datetime.now(timezone.utc).isoformat()
        await self.conn.execute(
            """
            INSERT INTO users (user_id, username, first_name, joined_at, effect_key, animations_enabled)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                username = excluded.username,
                first_name = excluded.first_name
            """,
            (user_id, username, first_name, now, self._default_effect_key, self._default_animations),
        )
        await self.conn.commit()
        return await self.get_user(user_id)

    async def get_user(self, user_id: int) -> UserProfile:
        cur = await self.conn.execute("SELECT * FROM users WHERE user_id = ?", (user_id,))
        row = await cur.fetchone()
        if row is None:
            return await self.ensure_user(user_id)
        return self._row_to_user(row)

    async def update_user_setting(self, user_id: int, field: str, value: object) -> UserProfile:
        """Safely update an allowlisted user preference column."""
        allowed = {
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
        }
        if field not in allowed:
            raise ValueError(f"Unsupported user setting field: {field}")
        db_val = int(value) if isinstance(value, bool) else value
        await self.conn.execute(f"UPDATE users SET {field} = ? WHERE user_id = ?", (db_val, user_id))
        await self.conn.commit()
        return await self.get_user(user_id)

    async def increment_stats(
        self,
        user_id: int,
        *,
        puzzles: int = 0,
        emojis: int = 0,
        stickers: int = 0,
    ) -> None:
        await self.conn.execute(
            """
            UPDATE users
            SET puzzles_count = puzzles_count + ?,
                emojis_count = emojis_count + ?,
                stickers_count = stickers_count + ?
            WHERE user_id = ?
            """,
            (puzzles, emojis, stickers, user_id),
        )
        await self.conn.commit()

    async def create_pack_record(
        self,
        *,
        user_id: int,
        pack_type: PackType,
        short_name: str,
        title: str,
        items_count: int,
        grid_cols: int = 0,
        grid_rows: int = 0,
        emoji_ids: list[str] | None = None,
        needs_repainting: bool = False,
    ) -> PackRecord:
        now = datetime.now(timezone.utc).isoformat()
        cur = await self.conn.execute(
            """
            INSERT INTO packs (
                user_id, pack_type, short_name, title, items_count,
                grid_cols, grid_rows, emoji_ids_json, needs_repainting, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                pack_type,
                short_name,
                title,
                items_count,
                grid_cols,
                grid_rows,
                json.dumps(emoji_ids or []),
                int(needs_repainting),
                now,
            ),
        )
        await self.conn.commit()
        pack_id = cur.lastrowid
        assert pack_id is not None
        record = await self.get_pack(pack_id, user_id=user_id)
        assert record is not None
        return record

    async def get_pack(self, pack_id: int, *, user_id: int | None = None) -> PackRecord | None:
        if user_id is not None:
            cur = await self.conn.execute(
                "SELECT * FROM packs WHERE id = ? AND user_id = ?",
                (pack_id, user_id),
            )
        else:
            cur = await self.conn.execute("SELECT * FROM packs WHERE id = ?", (pack_id,))
        row = await cur.fetchone()
        return self._row_to_pack(row) if row else None

    async def list_packs(
        self,
        user_id: int,
        *,
        pack_type: PackType | None = None,
        limit: int = 10,
        offset: int = 0,
    ) -> list[PackRecord]:
        if pack_type is not None:
            cur = await self.conn.execute(
                "SELECT * FROM packs WHERE user_id = ? AND pack_type = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (user_id, pack_type, limit, offset),
            )
        else:
            cur = await self.conn.execute(
                "SELECT * FROM packs WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (user_id, limit, offset),
            )
        rows = await cur.fetchall()
        return [self._row_to_pack(r) for r in rows]

    async def count_packs(self, user_id: int, *, pack_type: PackType | None = None) -> int:
        if pack_type is not None:
            cur = await self.conn.execute(
                "SELECT COUNT(*) FROM packs WHERE user_id = ? AND pack_type = ?",
                (user_id, pack_type),
            )
        else:
            cur = await self.conn.execute("SELECT COUNT(*) FROM packs WHERE user_id = ?", (user_id,))
        row = await cur.fetchone()
        return int(row[0]) if row else 0

    async def update_pack_items(
        self,
        pack_id: int,
        *,
        items_count: int,
        emoji_ids: list[str] | None = None,
    ) -> None:
        if emoji_ids is not None:
            await self.conn.execute(
                "UPDATE packs SET items_count = ?, emoji_ids_json = ? WHERE id = ?",
                (items_count, json.dumps(emoji_ids), pack_id),
            )
        else:
            await self.conn.execute(
                "UPDATE packs SET items_count = ? WHERE id = ?",
                (items_count, pack_id),
            )
        await self.conn.commit()

    async def update_pack_title(self, pack_id: int, user_id: int, title: str) -> None:
        await self.conn.execute(
            "UPDATE packs SET title = ? WHERE id = ? AND user_id = ?",
            (title, pack_id, user_id),
        )
        await self.conn.commit()

    async def delete_pack_record(self, pack_id: int, user_id: int) -> None:
        await self.conn.execute("DELETE FROM packs WHERE id = ? AND user_id = ?", (pack_id, user_id))
        await self.conn.commit()

    async def get_banner_file_id(self, banner_key: str) -> str | None:
        cur = await self.conn.execute("SELECT file_id FROM banner_cache WHERE banner_key = ?", (banner_key,))
        row = await cur.fetchone()
        return str(row["file_id"]) if row else None

    async def set_banner_file_id(self, banner_key: str, file_id: str) -> None:
        await self.conn.execute(
            """
            INSERT INTO banner_cache (banner_key, file_id) VALUES (?, ?)
            ON CONFLICT(banner_key) DO UPDATE SET file_id = excluded.file_id
            """,
            (banner_key, file_id),
        )
        await self.conn.commit()

    async def get_global_stats(self) -> dict[str, int]:
        cur = await self.conn.execute(
            """
            SELECT
                COUNT(*) AS users_total,
                COALESCE(SUM(puzzles_count), 0) AS puzzles_total,
                COALESCE(SUM(emojis_count), 0) AS emojis_total,
                COALESCE(SUM(stickers_count), 0) AS stickers_total
            FROM users
            """
        )
        row = await cur.fetchone()
        return {
            "users_total": int(row["users_total"]),
            "puzzles_total": int(row["puzzles_total"]),
            "emojis_total": int(row["emojis_total"]),
            "stickers_total": int(row["stickers_total"]),
        }
