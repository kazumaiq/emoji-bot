"""Shared media download, temp cache, lock management, and validation helpers for handlers."""

from __future__ import annotations

import asyncio
import io
import shutil
from collections import defaultdict
from pathlib import Path

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest
from aiogram.types import Message

from bot.services.image_engine import ImageInfo, load_image

MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024  # Telegram Bot API file download cap (20 MB)
ALLOWED_EXTENSIONS = {".png", ".webp", ".jpg", ".jpeg", ".bmp", ".tiff", ".tif", ".gif"}

# Per-user async locks so simultaneous album photos update queue cleanly without races
_USER_LOCKS: dict[int, asyncio.Lock] = defaultdict(asyncio.Lock)


def user_lock(user_id: int) -> asyncio.Lock:
    return _USER_LOCKS[user_id]


async def extract_image_from_message(message: Message) -> tuple[bytes | None, ImageInfo | None, str | None]:
    """Extract and validate raw image bytes from Photo, Document, or Static Sticker.

    Returns `(raw_bytes, image_info, error_html)`.
    """
    assert message.bot is not None
    bot: Bot = message.bot
    file_id: str | None = None
    file_size: int | None = None

    if message.document is not None:
        doc = message.document
        mime = (doc.mime_type or "").lower()
        ext = Path(doc.file_name or "").suffix.lower()
        if not (mime.startswith("image/") or ext in ALLOWED_EXTENSIONS):
            return (
                None,
                None,
                "Этот файл не похож на изображение. Отправь <b>PNG</b>, <b>WebP</b> или <b>JPG</b>.",
            )
        file_id = doc.file_id
        file_size = doc.file_size
    elif message.photo:
        largest = message.photo[-1]
        file_id = largest.file_id
        file_size = largest.file_size
    elif message.sticker is not None:
        st = message.sticker
        if st.is_animated or st.is_video:
            return (
                None,
                None,
                "Анимированные и видео-стикеры не поддерживаются — отправь <b>обычный статичный стикер</b>, <b>PNG</b> или <b>фото</b>.",
            )
        file_id = st.file_id
        file_size = st.file_size
    else:
        return None, None, "Отправь картинку: <b>PNG файлом</b>, <b>фото</b> или <b>обычный стикер</b>."

    if file_size and file_size > MAX_DOWNLOAD_BYTES:
        return (
            None,
            None,
            "Файл больше 20 МБ — Telegram Bot API не позволяет скачать его. Уменьши размер файла и отправь снова.",
        )

    buf = io.BytesIO()
    try:
        await bot.download(file_id, destination=buf)
    except Exception as exc:
        return None, None, f"Не удалось скачать файл из Telegram: <code>{exc}</code>"

    raw = buf.getvalue()
    if not raw:
        return None, None, "Получен пустой файл. Попробуй отправить изображение ещё раз."

    try:
        _, info = await asyncio.to_thread(load_image, raw)
    except Exception:
        return (
            None,
            None,
            "Не удалось прочитать изображение. Попробуй сохранить его как <b>PNG</b> или <b>JPG</b> и отправить снова.",
        )

    return raw, info, None


def save_cached_bytes(cache_dir: Path, name: str, data: bytes) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    path = cache_dir / name
    path.write_bytes(data)
    return path


def load_cached_bytes(cache_dir: Path, name: str) -> bytes | None:
    path = cache_dir / name
    if not path.exists():
        return None
    return path.read_bytes()


def queue_dir(cache_dir: Path, prefix: str, user_id: int) -> Path:
    d = cache_dir / f"{prefix}_queue_{user_id}"
    d.mkdir(parents=True, exist_ok=True)
    return d


def append_to_queue(cache_dir: Path, prefix: str, user_id: int, raw: bytes) -> int:
    """Persist an uploaded image to the user's disk queue and return new queue size."""
    d = queue_dir(cache_dir, prefix, user_id)
    existing = sorted(d.glob("item_*.bin"))
    next_idx = len(existing) + 1
    while (d / f"item_{next_idx:04d}.bin").exists():
        next_idx += 1
    (d / f"item_{next_idx:04d}.bin").write_bytes(raw)
    return len(list(d.glob("item_*.bin")))


def read_queue(cache_dir: Path, prefix: str, user_id: int) -> list[bytes]:
    d = cache_dir / f"{prefix}_queue_{user_id}"
    if not d.exists():
        return []
    return [p.read_bytes() for p in sorted(d.glob("item_*.bin"))]


def count_queue(cache_dir: Path, prefix: str, user_id: int) -> int:
    d = cache_dir / f"{prefix}_queue_{user_id}"
    if not d.exists():
        return 0
    return len(list(d.glob("item_*.bin")))


def clear_queue(cache_dir: Path, prefix: str, user_id: int) -> None:
    d = cache_dir / f"{prefix}_queue_{user_id}"
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)


def extract_emoji_tag(text: str, default: str = "✨") -> str:
    """Validate a single emoji string entered by user for sticker/emoji pack association."""
    cleaned = text.strip()
    if not cleaned:
        return default
    # Reject plain ASCII letters/digits
    if cleaned.isascii():
        return default
    # Keep first emoji cluster (up to 8 code points for ZWJ / variation selectors)
    token = cleaned.split()[0]
    return token[:8] if token else default


async def safe_delete(message: Message | None) -> None:
    if message is None:
        return
    try:
        await message.delete()
    except TelegramBadRequest:
        pass
