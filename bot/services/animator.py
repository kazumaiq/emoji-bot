"""Smooth animated progress cards and native Bot API 9.5 draft text streaming."""

from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Sequence

from aiogram import Bot
from aiogram.enums import ParseMode
from aiogram.exceptions import TelegramBadRequest, TelegramRetryAfter
from aiogram.types import Message

from bot.ui.emojis import E

logger = logging.getLogger(__name__)


def render_progress_bar(current: int, total: int, width: int = 10) -> str:
    """Render a crisp visual progress bar like `▰▰▰▰▰▱▱▱▱▱`."""
    if total <= 0:
        return "▱" * width
    ratio = max(0.0, min(1.0, current / total))
    filled = round(ratio * width)
    return "▰" * filled + "▱" * (width - filled)


class LiveProgress:
    """Rate-limit-safe animated blockquote progress indicator.

    Mirrors the sleek `<blockquote><tg-emoji ...> Собираю пак 6/18..</blockquote>`
    UX and cleanly deletes itself once the final deliverable is ready.
    """

    def __init__(
        self,
        bot: Bot,
        chat_id: int,
        *,
        animated: bool = True,
        min_interval: float = 0.7,
    ) -> None:
        self.bot = bot
        self.chat_id = chat_id
        self.animated = animated
        self.min_interval = min_interval
        self._message: Message | None = None
        self._last_edit: float = 0.0
        self._last_text: str = ""
        self._step: int = 0

    def _spinner(self) -> str:
        # Alternate between the two animated spinner emojis from emoji.wivvi.net
        return E.LOADING.html() if (self._step % 2 == 0) else E.LOADING_ALT.html()

    async def start(self, text: str) -> None:
        """Send the initial status card."""
        html_text = f"<blockquote>{self._spinner()} {text}</blockquote>"
        self._last_text = html_text
        self._last_edit = time.monotonic()
        self._message = await self.bot.send_message(
            chat_id=self.chat_id,
            text=html_text,
            parse_mode=ParseMode.HTML,
        )

    async def update(
        self,
        text: str,
        *,
        current: int | None = None,
        total: int | None = None,
        force: bool = False,
    ) -> None:
        """Update progress status with built-in throttling and progress bar."""
        if self._message is None:
            await self.start(text)
            return

        now = time.monotonic()
        if not force and (now - self._last_edit) < self.min_interval:
            return
        if not self.animated and not force:
            return

        self._step += 1
        if current is not None and total is not None and total > 0:
            pct = int(min(100, round(current * 100 / total)))
            bar = render_progress_bar(current, total, width=10)
            body = f"{self._spinner()} <b>{text}</b> {current}/{total}\n<code>{bar}</code> {pct}%"
        else:
            body = f"{self._spinner()} <b>{text}</b>"

        html_text = f"<blockquote>{body}</blockquote>"
        if html_text == self._last_text:
            return

        try:
            await self._message.edit_text(html_text, parse_mode=ParseMode.HTML)
            self._last_text = html_text
            self._last_edit = time.monotonic()
        except TelegramRetryAfter as exc:
            await asyncio.sleep(min(exc.retry_after, 3.0))
        except TelegramBadRequest as exc:
            if "message is not modified" not in str(exc).lower():
                logger.debug("Progress edit skipped: %s", exc)

    async def finish_and_delete(self) -> None:
        """Delete the temporary progress indicator cleanly."""
        if self._message is None:
            return
        try:
            await self._message.delete()
        except TelegramBadRequest:
            pass
        self._message = None

    async def fail(self, error_html: str) -> None:
        """Transform the progress card into a clear error notice."""
        text = f"<blockquote>{E.WARNING.html()} {error_html}</blockquote>"
        if self._message is not None:
            try:
                await self._message.edit_text(text, parse_mode=ParseMode.HTML)
                return
            except TelegramBadRequest:
                pass
        await self.bot.send_message(self.chat_id, text, parse_mode=ParseMode.HTML)


async def stream_draft_preview(
    bot: Bot,
    chat_id: int,
    frames: Sequence[str],
    *,
    delay: float = 0.22,
    enabled: bool = True,
) -> bool:
    """Play a silky native Bot API 9.5 `sendMessageDraft` text reveal animation in private chats.

    Returns True if native draft streaming succeeded, or False if unavailable (graceful no-op).
    """
    if not enabled or not frames or not hasattr(bot, "send_message_draft"):
        return False

    draft_id = random.randint(1, 2_000_000_000)
    try:
        for idx, frame in enumerate(frames):
            await bot.send_message_draft(
                chat_id=chat_id,
                draft_id=draft_id,
                text=frame,
                parse_mode=ParseMode.HTML,
            )
            if idx < len(frames) - 1:
                await asyncio.sleep(delay)
        return True
    except (TelegramBadRequest, Exception) as exc:
        # Gracefully skip if bot doesn't have Forum Topic Mode / draft support enabled
        logger.debug("Draft streaming unavailable (falling back cleanly): %s", exc)
        return False
