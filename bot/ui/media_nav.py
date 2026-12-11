"""Single-window animated banner navigation helper with persistent file_id caching."""

from __future__ import annotations

import logging
from pathlib import Path

from aiogram import Bot
from aiogram.enums import ParseMode
from aiogram.exceptions import TelegramBadRequest
from aiogram.types import (
    BufferedInputFile,
    FSInputFile,
    InlineKeyboardMarkup,
    InputMediaAnimation,
    InputMediaPhoto,
    Message,
)

from bot.services.storage import Storage
from bot.ui.banners import BannerName, ensure_banner

logger = logging.getLogger(__name__)


class BannerNav:
    """Manages sending and in-place editing of animated studio banner cards."""

    def __init__(self, banners_dir: Path, brand_name: str, storage: Storage) -> None:
        self.banners_dir = banners_dir
        self.brand_name = brand_name
        self.storage = storage
        self._mem_cache: dict[str, str] = {}

    def _cache_key(self, name: BannerName) -> str:
        safe = "".join(ch for ch in self.brand_name.lower() if ch.isalnum()) or "studio"
        return f"{name}_{safe}"

    async def _resolve_media(self, name: BannerName) -> str | FSInputFile:
        key = self._cache_key(name)
        if key in self._mem_cache:
            return self._mem_cache[key]
        cached = await self.storage.get_banner_file_id(key)
        if cached:
            self._mem_cache[key] = cached
            return cached
        path = ensure_banner(name, self.banners_dir, self.brand_name)
        return FSInputFile(path)

    async def _remember_from_message(self, name: BannerName, msg: Message) -> None:
        file_id = None
        if msg.animation is not None:
            file_id = msg.animation.file_id
        elif msg.document is not None:
            file_id = msg.document.file_id
        if file_id:
            key = self._cache_key(name)
            self._mem_cache[key] = file_id
            await self.storage.set_banner_file_id(key, file_id)

    async def send_screen(
        self,
        bot: Bot,
        chat_id: int,
        banner: BannerName,
        caption: str,
        reply_markup: InlineKeyboardMarkup,
        *,
        message_effect_id: str | None = None,
    ) -> Message:
        """Send a fresh animated banner screen (e.g. on /start with optional fire/sparkle effect)."""
        media = await self._resolve_media(banner)
        kwargs: dict[str, object] = {
            "chat_id": chat_id,
            "animation": media,
            "caption": caption,
            "parse_mode": ParseMode.HTML,
            "reply_markup": reply_markup,
        }
        if message_effect_id:
            kwargs["message_effect_id"] = message_effect_id

        try:
            sent = await bot.send_animation(**kwargs)  # type: ignore[arg-type]
        except TelegramBadRequest as exc:
            # Retry without message_effect_id or cached file_id if Telegram rejects either
            logger.debug("send_animation retry without cache/effect: %s", exc)
            path = ensure_banner(banner, self.banners_dir, self.brand_name)
            sent = await bot.send_animation(
                chat_id=chat_id,
                animation=FSInputFile(path),
                caption=caption,
                parse_mode=ParseMode.HTML,
                reply_markup=reply_markup,
            )

        await self._remember_from_message(banner, sent)
        return sent

    async def edit_or_send_screen(
        self,
        message: Message,
        banner: BannerName,
        caption: str,
        reply_markup: InlineKeyboardMarkup,
        *,
        message_effect_id: str | None = None,
    ) -> Message:
        """Smoothly update an existing studio message in place (SPA feel like IMG_2900)."""
        assert message.bot is not None
        media = await self._resolve_media(banner)
        has_media = bool(message.animation or message.photo or message.video or message.document)
        if has_media and not message_effect_id:
            try:
                edited = await message.edit_media(
                    media=InputMediaAnimation(
                        media=media,
                        caption=caption,
                        parse_mode=ParseMode.HTML,
                    ),
                    reply_markup=reply_markup,
                )
                if isinstance(edited, Message):
                    await self._remember_from_message(banner, edited)
                    return edited
                return message
            except TelegramBadRequest as exc:
                low = str(exc).lower()
                if "message is not modified" in low:
                    return message
                logger.debug("edit_media fallback to send_screen: %s", exc)

        # Fallback: send fresh animated screen cleanly
        return await self.send_screen(
            message.bot,
            message.chat.id,
            banner,
            caption,
            reply_markup,
            message_effect_id=message_effect_id,
        )

    async def edit_or_send_photo_preview(
        self,
        message: Message,
        photo_bytes: bytes,
        caption: str,
        reply_markup: InlineKeyboardMarkup,
        *,
        filename: str = "preview.jpg",
    ) -> Message:
        """Display or update an interactive photo preview card (e.g., live puzzle grid lines)."""
        assert message.bot is not None
        photo_file = BufferedInputFile(photo_bytes, filename=filename)
        has_media = bool(message.animation or message.photo or message.video or message.document)
        if has_media:
            try:
                edited = await message.edit_media(
                    media=InputMediaPhoto(
                        media=photo_file,
                        caption=caption,
                        parse_mode=ParseMode.HTML,
                    ),
                    reply_markup=reply_markup,
                )
                if isinstance(edited, Message):
                    return edited
                return message
            except TelegramBadRequest as exc:
                if "message is not modified" in str(exc).lower():
                    return message
                logger.debug("edit_media photo fallback: %s", exc)

        return await message.bot.send_photo(
            chat_id=message.chat.id,
            photo=photo_file,
            caption=caption,
            parse_mode=ParseMode.HTML,
            reply_markup=reply_markup,
        )
