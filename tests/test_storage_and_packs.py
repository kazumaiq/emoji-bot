"""Async tests for SQLite Storage, PackService (>50-tile batching), LiveProgress, and draft streaming."""

from __future__ import annotations

import io
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from PIL import Image

from bot.services.animator import LiveProgress, render_progress_bar, stream_draft_preview
from bot.services.image_engine import make_custom_emoji, make_sticker, slice_puzzle
from bot.services.pack_service import (
    PackService,
    build_puzzle_html,
    generate_pack_short_name,
)
from bot.services.storage import Storage


def _png_bytes(w: int = 400, h: int = 400) -> bytes:
    img = Image.new("RGBA", (w, h), (90, 170, 250, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_mock_bot() -> SimpleNamespace:
    bot = SimpleNamespace()
    bot.get_me = AsyncMock(return_value=SimpleNamespace(username="EmojiStudioTestBot"))

    upload_counter = {"n": 0}

    async def _upload_sticker_file(**kwargs):
        upload_counter["n"] += 1
        return SimpleNamespace(file_id=f"uploaded_fid_{upload_counter['n']}")

    sets: dict[str, list[SimpleNamespace]] = {}

    async def _create_new_sticker_set(*, user_id, name, title, stickers, sticker_type=None, needs_repainting=None):
        sets[name] = [
            SimpleNamespace(
                file_id=f"st_fid_{i}",
                custom_emoji_id=f"590000000000000{i:04d}" if sticker_type == "custom_emoji" else None,
            )
            for i in range(1, len(stickers) + 1)
        ]
        return True

    async def _add_sticker_to_set(*, user_id, name, sticker):
        idx = len(sets[name]) + 1
        is_emoji = sets[name][0].custom_emoji_id is not None if sets[name] else True
        sets[name].append(
            SimpleNamespace(
                file_id=f"st_fid_{idx}",
                custom_emoji_id=f"590000000000000{idx:04d}" if is_emoji else None,
            )
        )
        return True

    async def _get_sticker_set(*, name):
        return SimpleNamespace(name=name, stickers=sets[name])

    bot.upload_sticker_file = AsyncMock(side_effect=_upload_sticker_file)
    bot.create_new_sticker_set = AsyncMock(side_effect=_create_new_sticker_set)
    bot.add_sticker_to_set = AsyncMock(side_effect=_add_sticker_to_set)
    bot.get_sticker_set = AsyncMock(side_effect=_get_sticker_set)
    bot.set_sticker_set_title = AsyncMock(return_value=True)
    bot.delete_sticker_set = AsyncMock(return_value=True)
    bot.send_message_draft = AsyncMock(return_value=True)
    return bot


@pytest.mark.asyncio
async def test_storage_lifecycle_and_banner_cache(tmp_path: Path) -> None:
    storage = Storage(tmp_path / "test.db")
    await storage.init()
    try:
        user = await storage.ensure_user(101, "art_user", "Art")
        assert user.user_id == 101
        assert user.effect_key == "fire"
        assert user.puzzles_count == 0

        user = await storage.update_user_setting(101, "effect_key", "sparkles")
        assert user.effect_key == "sparkles"

        with pytest.raises(ValueError):
            await storage.update_user_setting(101, "puzzles_count", 999)

        await storage.increment_stats(101, puzzles=2, emojis=32, stickers=5)
        user = await storage.get_user(101)
        assert (user.puzzles_count, user.emojis_count, user.stickers_count) == (2, 32, 5)

        await storage.set_banner_file_id("home_studio", "AgACAgIAAxkB_test")
        assert await storage.get_banner_file_id("home_studio") == "AgACAgIAAxkB_test"
    finally:
        await storage.close()


@pytest.mark.asyncio
async def test_pack_service_large_64_tile_puzzle_batching(tmp_path: Path) -> None:
    storage = Storage(tmp_path / "packs.db")
    await storage.init()
    try:
        await storage.ensure_user(777, "creator", "Creator")
        bot = _make_mock_bot()
        svc = PackService(bot, storage, brand_name="EmojiStudio", max_concurrent_uploads=4)  # type: ignore[arg-type]

        puzzle = slice_puzzle(_png_bytes(800, 800), 8, 8, fit_mode="cover", seam_mode="seamless")
        progress_steps: list[tuple[int, int]] = []

        async def _cb(done: int, total: int) -> None:
            progress_steps.append((done, total))

        created = await svc.create_puzzle_pack(user_id=777, puzzle=puzzle, on_progress=_cb)

        assert created.cols == 8 and created.rows == 8
        assert created.pack.items_count == 64
        assert len(created.pack.emoji_ids) == 64
        assert len(progress_steps) == 64
        assert bot.upload_sticker_file.await_count == 64
        # First 50 tiles in create_new_sticker_set, remaining 14 via add_sticker_to_set!
        assert bot.create_new_sticker_set.await_count == 1
        assert len(bot.create_new_sticker_set.await_args.kwargs["stickers"]) == 50
        assert bot.create_new_sticker_set.await_args.kwargs["sticker_type"] == "custom_emoji"
        assert bot.add_sticker_to_set.await_count == 14

        lines = created.mosaic_html.splitlines()
        assert len(lines) == 8
        for line in lines:
            assert line.count("<tg-emoji ") == 8
            assert " " not in line.replace("<tg-emoji ", "")
    finally:
        await storage.close()


@pytest.mark.asyncio
async def test_pack_service_emoji_and_sticker_create_append_rename_delete(tmp_path: Path) -> None:
    storage = Storage(tmp_path / "packs2.db")
    await storage.init()
    try:
        await storage.ensure_user(555, "maker", "Maker")
        bot = _make_mock_bot()
        svc = PackService(bot, storage)  # type: ignore[arg-type]

        raw = _png_bytes(600, 600)
        e1 = make_custom_emoji(raw)
        e2 = make_custom_emoji(raw)

        res1 = await svc.publish_custom_emojis(
            user_id=555,
            assets=[e1],
            title="Neon Icons",
            needs_repainting=True,
        )
        assert res1.created_new is True
        assert res1.pack.items_count == 1
        assert res1.pack.url.startswith("https://t.me/addemoji/")

        res2 = await svc.publish_custom_emojis(
            user_id=555,
            assets=[e2],
            target_pack=res1.pack,
        )
        assert res2.created_new is False
        assert res2.pack.items_count == 2

        # Regular sticker pack
        s1 = make_sticker(raw, outline_px=10)
        s_res = await svc.publish_stickers(user_id=555, assets=[s1], title="My Stickers")
        assert s_res.created_new is True
        assert s_res.pack.url.startswith("https://t.me/addstickers/")

        # Rename & delete
        renamed = await svc.rename_pack(s_res.pack.id, 555, "Renamed Stickers")
        assert renamed is not None and renamed.title == "Renamed Stickers"
        assert await svc.delete_pack(s_res.pack.id, 555) is True
        assert await storage.get_pack(s_res.pack.id, user_id=555) is None
    finally:
        await storage.close()


def test_short_name_and_puzzle_html_helpers() -> None:
    name = generate_pack_short_name("pzl", "MyCoolBot")
    assert name.endswith("_by_mycoolbot")
    assert len(name) <= 64
    assert name[0].isalpha()

    html_grid = build_puzzle_html(["111", "222", "333", "444"], 2, 2, fallback="🧩")
    assert html_grid == (
        '<tg-emoji emoji-id="111">🧩</tg-emoji><tg-emoji emoji-id="222">🧩</tg-emoji>\n'
        '<tg-emoji emoji-id="333">🧩</tg-emoji><tg-emoji emoji-id="444">🧩</tg-emoji>'
    )


@pytest.mark.asyncio
async def test_animator_progress_bar_and_draft_streaming() -> None:
    assert render_progress_bar(5, 10, width=10) == "▰▰▰▰▰▱▱▱▱▱"
    assert render_progress_bar(0, 10, width=4) == "▱▱▱▱"
    assert render_progress_bar(10, 10, width=4) == "▰▰▰▰"

    bot = _make_mock_bot()
    ok = await stream_draft_preview(bot, 123, ["Step 1", "Step 2"], delay=0.0, enabled=True)  # type: ignore[arg-type]
    assert ok is True
    assert bot.send_message_draft.await_count == 2
    # Both calls must reuse the exact same non-zero draft_id for smooth Telegram animation
    id1 = bot.send_message_draft.await_args_list[0].kwargs["draft_id"]
    id2 = bot.send_message_draft.await_args_list[1].kwargs["draft_id"]
    assert id1 == id2 and id1 > 0

    # LiveProgress start -> update -> finish_and_delete
    fake_msg = SimpleNamespace(edit_text=AsyncMock(), delete=AsyncMock())
    bot.send_message = AsyncMock(return_value=fake_msg)
    prog = LiveProgress(bot, 123, animated=True, min_interval=0.0)  # type: ignore[arg-type]
    await prog.start("Старт")
    await prog.update("Собираю пак", current=6, total=18, force=True)
    await prog.finish_and_delete()
    assert fake_msg.edit_text.await_count == 1
    assert fake_msg.delete.await_count == 1


@pytest.mark.asyncio
async def test_create_webhook_app_health_and_route(tmp_path: Path) -> None:
    from aiogram import Bot, Dispatcher
    from aiohttp.test_utils import TestClient, TestServer

    from bot.config import Settings
    from bot.main import create_webhook_app

    settings = Settings(
        BOT_TOKEN="123456:ABCDEF_fake_token_for_unit_test",
        WEBHOOK_URL="https://emoji-bot.example.workers.dev",
        WEBHOOK_PATH="/webhook",
        WEBHOOK_SECRET="topsecret",
        DATA_DIR=tmp_path,
        DATABASE_PATH=tmp_path / "wh.db",
    )
    bot = Bot(token=settings.bot_token)
    dp = Dispatcher()
    app = create_webhook_app(bot, dp, settings)

    try:
        async with TestClient(TestServer(app)) as client:
            resp = await client.get("/health")
            assert resp.status == 200
            payload = await resp.json()
            assert payload["status"] == "ok"

            # Webhook without secret header must be rejected with 401
            bad_wh = await client.post("/webhook", json={"update_id": 1})
            assert bad_wh.status == 401
    finally:
        await bot.session.close()

