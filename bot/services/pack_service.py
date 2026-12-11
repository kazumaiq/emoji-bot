"""Telegram Sticker & Custom Emoji Pack orchestration service.

Handles:
- Unique Bot API compliant short_name generation (`<prefix>_<hex>_by_<bot_username>`).
- Bounded concurrent tile uploads via `uploadStickerFile` with RetryAfter handling.
- Creating packs >50 tiles cleanly (first 50 via `createNewStickerSet`, 51..100 via `addStickerToSet`).
- Assembling seamless bubble-free `<tg-emoji>` mosaic HTML strings.
- Creating/appending custom emoji packs and regular 512px sticker packs.
- Renaming and deleting packs in sync with SQLite.
"""

from __future__ import annotations

import asyncio
import html
import logging
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest, TelegramRetryAfter
from aiogram.types import BufferedInputFile, InputSticker

from bot.services.image_engine import EncodedAsset, PuzzleResult
from bot.services.storage import PackRecord, Storage

logger = logging.getLogger(__name__)

ProgressCallback = Callable[[int, int], Awaitable[None]]

MAX_INITIAL_STICKERS = 50  # Telegram Bot API hard limit for createNewStickerSet
MAX_EMOJI_PACK_ITEMS = 200
MAX_STICKER_PACK_ITEMS = 120


@dataclass(frozen=True, slots=True)
class CreatedPuzzle:
    """Result of building and publishing a Telegram custom emoji puzzle pack."""

    pack: PackRecord
    mosaic_html: str
    cols: int
    rows: int


@dataclass(frozen=True, slots=True)
class AddedEmojis:
    """Result of creating or appending to a Telegram custom emoji pack."""

    pack: PackRecord
    new_emoji_ids: list[str]
    created_new: bool


@dataclass(frozen=True, slots=True)
class AddedStickers:
    """Result of creating or appending to a Telegram regular sticker pack."""

    pack: PackRecord
    new_file_ids: list[str]
    created_new: bool


def generate_pack_short_name(prefix: str, bot_username: str) -> str:
    """Generate a guaranteed-valid Telegram sticker set short_name (<= 64 chars).

    Rules: starts with a letter, contains only [a-z0-9_], ends with `_by_<bot_username>`.
    """
    clean_bot = "".join(ch for ch in bot_username.lower() if ch.isalnum() or ch == "_")
    clean_prefix = "".join(ch for ch in prefix.lower() if ch.isalnum()) or "pack"
    if not clean_prefix[0].isalpha():
        clean_prefix = "p" + clean_prefix
    suffix = f"_by_{clean_bot}"
    max_body = 64 - len(suffix)
    token = secrets.token_hex(5)  # 10 hex chars
    body = f"{clean_prefix[:max(1, max_body - len(token) - 1)]}_{token}"
    return f"{body[:max_body]}{suffix}"


def build_puzzle_html(
    emoji_ids: list[str],
    cols: int,
    rows: int,
    fallback: str = "🧩",
) -> str:
    """Assemble an emoji-only seamless mosaic string (zero spaces, newline per row).

    Because the message contains ONLY `<tg-emoji>` entities and `\\n`, Telegram renders
    it bubble-free and seamlessly stitched together.
    """
    lines: list[str] = []
    idx = 0
    for _ in range(rows):
        row_cells: list[str] = []
        for _ in range(cols):
            if idx < len(emoji_ids):
                row_cells.append(f'<tg-emoji emoji-id="{emoji_ids[idx]}">{fallback}</tg-emoji>')
                idx += 1
        if row_cells:
            lines.append("".join(row_cells))
    return "\n".join(lines)


def build_puzzle_copy_snippet(
    emoji_ids: list[str],
    cols: int,
    rows: int,
    fallback: str = "🧩",
) -> str:
    """Build an HTML-escaped code block snippet so developers/admins can paste the mosaic HTML."""
    raw = build_puzzle_html(emoji_ids, cols, rows, fallback=fallback)
    return html.escape(raw)


async def _call_with_retry(coro_factory: Callable[[], Awaitable], *, max_retries: int = 5):
    """Execute a Telegram Bot API call with automatic 429 RetryAfter backoff."""
    for attempt in range(max_retries):
        try:
            return await coro_factory()
        except TelegramRetryAfter as exc:
            wait_s = min(float(exc.retry_after) + 0.35, 30.0)
            logger.warning("Telegram flood limit hit; sleeping %.2fs (attempt %d)", wait_s, attempt + 1)
            await asyncio.sleep(wait_s)
    return await coro_factory()


class PackService:
    """High-level coordinator for Telegram Sticker Sets & Custom Emoji Packs."""

    def __init__(
        self,
        bot: Bot,
        storage: Storage,
        *,
        brand_name: str = "EmojiStudio",
        max_concurrent_uploads: int = 4,
    ) -> None:
        self.bot = bot
        self.storage = storage
        self.brand_name = brand_name
        self.max_concurrent_uploads = max_concurrent_uploads
        self._bot_username: str | None = None

    async def get_bot_username(self) -> str:
        if self._bot_username is None:
            me = await self.bot.get_me()
            if not me.username:
                raise RuntimeError("Bot must have a username to create sticker/emoji packs.")
            self._bot_username = me.username
        return self._bot_username

    async def _upload_assets(
        self,
        user_id: int,
        assets: list[EncodedAsset],
        *,
        on_progress: ProgressCallback | None = None,
    ) -> list[str]:
        """Upload static PNG/WebP sticker assets concurrently while preserving strict index order."""
        total = len(assets)
        file_ids: list[str] = [""] * total
        completed = 0
        sem = asyncio.Semaphore(self.max_concurrent_uploads)
        lock = asyncio.Lock()

        async def _upload_one(index: int, asset: EncodedAsset) -> None:
            nonlocal completed
            async with sem:
                uploaded = await _call_with_retry(
                    lambda: self.bot.upload_sticker_file(
                        user_id=user_id,
                        sticker=BufferedInputFile(asset.data, filename=asset.filename),
                        sticker_format="static",
                    )
                )
                file_ids[index] = uploaded.file_id
                async with lock:
                    completed += 1
                    done_now = completed
                if on_progress is not None:
                    await on_progress(done_now, total)

        await asyncio.gather(*(_upload_one(i, a) for i, a in enumerate(assets)))
        return file_ids

    async def create_puzzle_pack(
        self,
        *,
        user_id: int,
        puzzle: PuzzleResult,
        custom_title: str | None = None,
        fallback_emoji: str = "🧩",
        on_progress: ProgressCallback | None = None,
    ) -> CreatedPuzzle:
        """Upload all puzzle tiles, create the Telegram custom_emoji pack, and build mosaic HTML."""
        bot_username = await self.get_bot_username()
        short_name = generate_pack_short_name("pzl", bot_username)
        title = (custom_title or f"Пазл {puzzle.cols}×{puzzle.rows} by @{bot_username}")[:64]

        uploaded_ids = await self._upload_assets(user_id, puzzle.tiles, on_progress=on_progress)

        input_stickers = [
            InputSticker(sticker=fid, format="static", emoji_list=[fallback_emoji])
            for fid in uploaded_ids
        ]

        # First batch (up to 50 tiles — Bot API limit for createNewStickerSet)
        initial_batch = input_stickers[:MAX_INITIAL_STICKERS]
        await _call_with_retry(
            lambda: self.bot.create_new_sticker_set(
                user_id=user_id,
                name=short_name,
                title=title,
                stickers=initial_batch,
                sticker_type="custom_emoji",
            )
        )

        # Append tiles 51..100 cleanly via addStickerToSet
        if len(input_stickers) > MAX_INITIAL_STICKERS:
            for extra in input_stickers[MAX_INITIAL_STICKERS:]:
                await _call_with_retry(
                    lambda s=extra: self.bot.add_sticker_to_set(
                        user_id=user_id,
                        name=short_name,
                        sticker=s,
                    )
                )
                await asyncio.sleep(0.08)

        # Fetch canonical custom_emoji_ids directly from Telegram
        sticker_set = await _call_with_retry(lambda: self.bot.get_sticker_set(name=short_name))
        emoji_ids = [
            s.custom_emoji_id for s in sticker_set.stickers if s.custom_emoji_id
        ]
        if len(emoji_ids) != puzzle.total_tiles:
            logger.warning(
                "Expected %d custom_emoji_ids for %s, got %d",
                puzzle.total_tiles,
                short_name,
                len(emoji_ids),
            )

        pack = await self.storage.create_pack_record(
            user_id=user_id,
            pack_type="puzzle",
            short_name=short_name,
            title=title,
            items_count=len(emoji_ids),
            grid_cols=puzzle.cols,
            grid_rows=puzzle.rows,
            emoji_ids=emoji_ids,
        )
        await self.storage.increment_stats(user_id, puzzles=1, emojis=len(emoji_ids))

        mosaic_html = build_puzzle_html(emoji_ids, puzzle.cols, puzzle.rows, fallback=fallback_emoji)
        return CreatedPuzzle(pack=pack, mosaic_html=mosaic_html, cols=puzzle.cols, rows=puzzle.rows)

    async def publish_custom_emojis(
        self,
        *,
        user_id: int,
        assets: list[EncodedAsset],
        emojis_per_item: list[str] | None = None,
        target_pack: PackRecord | None = None,
        title: str | None = None,
        needs_repainting: bool = False,
        on_progress: ProgressCallback | None = None,
    ) -> AddedEmojis:
        """Create a new Custom Emoji Pack or append new 100x100 emojis to an existing one."""
        bot_username = await self.get_bot_username()
        uploaded_ids = await self._upload_assets(user_id, assets, on_progress=on_progress)

        fallback_list = emojis_per_item or ["✨"] * len(uploaded_ids)
        input_stickers = [
            InputSticker(
                sticker=fid,
                format="static",
                emoji_list=[fallback_list[i] if i < len(fallback_list) else "✨"],
            )
            for i, fid in enumerate(uploaded_ids)
        ]

        created_new = target_pack is None
        if target_pack is None:
            short_name = generate_pack_short_name("emj", bot_username)
            pack_title = (title or f"Эмодзи by @{bot_username}")[:64]
            await _call_with_retry(
                lambda: self.bot.create_new_sticker_set(
                    user_id=user_id,
                    name=short_name,
                    title=pack_title,
                    stickers=input_stickers[:MAX_INITIAL_STICKERS],
                    sticker_type="custom_emoji",
                    needs_repainting=needs_repainting,
                )
            )
            for extra in input_stickers[MAX_INITIAL_STICKERS:]:
                await _call_with_retry(
                    lambda s=extra: self.bot.add_sticker_to_set(
                        user_id=user_id,
                        name=short_name,
                        sticker=s,
                    )
                )
                await asyncio.sleep(0.08)

            sticker_set = await _call_with_retry(lambda: self.bot.get_sticker_set(name=short_name))
            all_ids = [s.custom_emoji_id for s in sticker_set.stickers if s.custom_emoji_id]
            new_ids = all_ids[-len(assets):]
            pack = await self.storage.create_pack_record(
                user_id=user_id,
                pack_type="emoji",
                short_name=short_name,
                title=pack_title,
                items_count=len(all_ids),
                emoji_ids=all_ids,
                needs_repainting=needs_repainting,
            )
        else:
            short_name = target_pack.short_name
            for item in input_stickers:
                await _call_with_retry(
                    lambda s=item: self.bot.add_sticker_to_set(
                        user_id=user_id,
                        name=short_name,
                        sticker=s,
                    )
                )
                await asyncio.sleep(0.08)

            sticker_set = await _call_with_retry(lambda: self.bot.get_sticker_set(name=short_name))
            all_ids = [s.custom_emoji_id for s in sticker_set.stickers if s.custom_emoji_id]
            new_ids = all_ids[-len(assets):]
            await self.storage.update_pack_items(target_pack.id, items_count=len(all_ids), emoji_ids=all_ids)
            pack = await self.storage.get_pack(target_pack.id, user_id=user_id)
            assert pack is not None

        await self.storage.increment_stats(user_id, emojis=len(assets))
        return AddedEmojis(pack=pack, new_emoji_ids=new_ids, created_new=created_new)

    async def publish_stickers(
        self,
        *,
        user_id: int,
        assets: list[EncodedAsset],
        emojis_per_item: list[str] | None = None,
        target_pack: PackRecord | None = None,
        title: str | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> AddedStickers:
        """Create a new regular 512px Sticker Pack or append stickers to an existing one."""
        bot_username = await self.get_bot_username()
        uploaded_ids = await self._upload_assets(user_id, assets, on_progress=on_progress)

        fallback_list = emojis_per_item or ["🎨"] * len(uploaded_ids)
        input_stickers = [
            InputSticker(
                sticker=fid,
                format="static",
                emoji_list=[fallback_list[i] if i < len(fallback_list) else "🎨"],
            )
            for i, fid in enumerate(uploaded_ids)
        ]

        created_new = target_pack is None
        if target_pack is None:
            short_name = generate_pack_short_name("stk", bot_username)
            pack_title = (title or f"Стикеры by @{bot_username}")[:64]
            await _call_with_retry(
                lambda: self.bot.create_new_sticker_set(
                    user_id=user_id,
                    name=short_name,
                    title=pack_title,
                    stickers=input_stickers[:MAX_INITIAL_STICKERS],
                    sticker_type="regular",
                )
            )
            for extra in input_stickers[MAX_INITIAL_STICKERS:]:
                await _call_with_retry(
                    lambda s=extra: self.bot.add_sticker_to_set(
                        user_id=user_id,
                        name=short_name,
                        sticker=s,
                    )
                )
                await asyncio.sleep(0.08)

            sticker_set = await _call_with_retry(lambda: self.bot.get_sticker_set(name=short_name))
            all_file_ids = [s.file_id for s in sticker_set.stickers]
            new_fids = all_file_ids[-len(assets):]
            pack = await self.storage.create_pack_record(
                user_id=user_id,
                pack_type="sticker",
                short_name=short_name,
                title=pack_title,
                items_count=len(all_file_ids),
            )
        else:
            short_name = target_pack.short_name
            for item in input_stickers:
                await _call_with_retry(
                    lambda s=item: self.bot.add_sticker_to_set(
                        user_id=user_id,
                        name=short_name,
                        sticker=s,
                    )
                )
                await asyncio.sleep(0.08)

            sticker_set = await _call_with_retry(lambda: self.bot.get_sticker_set(name=short_name))
            all_file_ids = [s.file_id for s in sticker_set.stickers]
            new_fids = all_file_ids[-len(assets):]
            await self.storage.update_pack_items(target_pack.id, items_count=len(all_file_ids))
            pack = await self.storage.get_pack(target_pack.id, user_id=user_id)
            assert pack is not None

        await self.storage.increment_stats(user_id, stickers=len(assets))
        return AddedStickers(pack=pack, new_file_ids=new_fids, created_new=created_new)

    async def rename_pack(self, pack_id: int, user_id: int, new_title: str) -> PackRecord | None:
        pack = await self.storage.get_pack(pack_id, user_id=user_id)
        if pack is None:
            return None
        clean_title = new_title.strip()[:64]
        await _call_with_retry(
            lambda: self.bot.set_sticker_set_title(name=pack.short_name, title=clean_title)
        )
        await self.storage.update_pack_title(pack_id, user_id, clean_title)
        return await self.storage.get_pack(pack_id, user_id=user_id)

    async def delete_pack(self, pack_id: int, user_id: int) -> bool:
        pack = await self.storage.get_pack(pack_id, user_id=user_id)
        if pack is None:
            return False
        try:
            await _call_with_retry(lambda: self.bot.delete_sticker_set(name=pack.short_name))
        except TelegramBadRequest as exc:
            # If user already deleted the pack in @Stickers, still clean local record
            logger.info("Sticker set %s deletion returned %s (cleaning DB)", pack.short_name, exc)
        await self.storage.delete_pack_record(pack_id, user_id)
        return True
