"""Tests verifying emoji.wivvi.net compliance, Bot API 9.4 button serialization, and HTML safety."""

from __future__ import annotations

import re
from datetime import datetime, timezone

from aiogram import Dispatcher

from bot.handlers import register_routers
from bot.services.image_engine import ImageInfo
from bot.services.storage import PackRecord, UserProfile
from bot.ui.emojis import E, all_catalog_emojis
from bot.ui.keyboards import (
    back_to_menu_kb,
    emoji_done_kb,
    emoji_studio_kb,
    main_menu_kb,
    pack_chooser_kb,
    pack_delete_confirm_kb,
    pack_detail_kb,
    packs_list_kb,
    puzzle_config_kb,
    puzzle_done_kb,
    quick_image_kb,
    settings_kb,
    sticker_done_kb,
    sticker_studio_kb,
)
from bot.ui.texts import (
    emoji_done_caption,
    emoji_studio_caption,
    info_caption,
    main_menu_caption,
    pack_detail_caption,
    packs_list_caption,
    puzzle_config_caption,
    puzzle_done_caption,
    quick_image_caption,
    settings_caption,
    sticker_done_caption,
    sticker_studio_caption,
    upload_prompt_caption,
)

# Regex matching standard Unicode emoji ranges (none should appear in button.text!)
_PLAIN_EMOJI_RE = re.compile(
    r"[\U0001F300-\U0001FAFF\u2600-\u27BF]"
)


def _sample_user() -> UserProfile:
    return UserProfile(
        user_id=42,
        username="artist",
        first_name="Alex <script>",
        joined_at=datetime(2026, 12, 10, tzinfo=timezone.utc).isoformat(),
        effect_key="fire",
        animations_enabled=True,
        sharpen_enabled=True,
        default_puzzle_fit="fit",
        default_puzzle_seam="seamless",
        default_emoji_fit="fit",
        sticker_outline=0,
        sticker_rounded=False,
        sticker_shadow=False,
        sticker_square=False,
        puzzles_count=4,
        emojis_count=58,
        stickers_count=12,
    )


def _sample_pack(pack_type: str = "puzzle") -> PackRecord:
    return PackRecord(
        id=7,
        user_id=42,
        pack_type=pack_type,  # type: ignore[arg-type]
        short_name="pzl_abc123_by_testbot",
        title='My <Art> & "Pack"',
        items_count=16,
        grid_cols=4 if pack_type == "puzzle" else 0,
        grid_rows=4 if pack_type == "puzzle" else 0,
        emoji_ids=["5837069325034331827"] * 16,
        needs_repainting=False,
        created_at="2026-12-10T10:00:00+00:00",
    )


def test_emoji_catalog_format() -> None:
    catalog = all_catalog_emojis()
    assert len(catalog) >= 70
    for name, item in catalog.items():
        assert item.emoji_id.isdigit(), f"{name} ID must contain only digits"
        assert len(item.emoji_id) == 19, f"{name} ID has unexpected length: {item.emoji_id}"
        assert item.fallback.strip(), f"{name} fallback emoji missing"
        tag = item.html()
        assert tag == f'<tg-emoji emoji-id="{item.emoji_id}">{item.fallback}</tg-emoji>'


def test_all_keyboards_follow_wivvi_guide_and_bot_api_9_4() -> None:
    user = _sample_user()
    pack_pzl = _sample_pack("puzzle")
    pack_emj = _sample_pack("emoji")
    pack_stk = _sample_pack("sticker")

    valid_ids = {item.id for item in all_catalog_emojis().values()}
    valid_styles = {"primary", "success", "danger"}

    keyboards = [
        main_menu_kb(),
        back_to_menu_kb(),
        quick_image_kb(),
        puzzle_config_kb(cols=4, rows=4, rec_cols=3, rec_rows=4, fit_mode="fit", seam_mode="seamless", sharpen=True),
        puzzle_done_kb(pack_pzl),
        pack_chooser_kb("emoji", [pack_emj]),
        pack_chooser_kb("sticker", [pack_stk]),
        emoji_studio_kb(queued_count=3, fit_mode="fit", needs_repainting=True, sharpen=True, is_existing_pack=False),
        emoji_done_kb(pack_emj),
        sticker_studio_kb(queued_count=2, outline_px=10, rounded=True, shadow=True, square_fit=False, is_existing_pack=False),
        sticker_done_kb(pack_stk),
        packs_list_kb([pack_pzl, pack_emj, pack_stk], filter_type="all", page=0, total_pages=2),
        pack_detail_kb(pack_pzl),
        pack_detail_kb(pack_emj),
        pack_detail_kb(pack_stk),
        pack_delete_confirm_kb(7),
        settings_kb(user),
    ]

    for kb in keyboards:
        dumped = kb.model_dump(exclude_none=True)
        for row in dumped["inline_keyboard"]:
            for button in row:
                text = button["text"]
                # Strict wivvi rule: NO plain Unicode emojis inside button text!
                assert not _PLAIN_EMOJI_RE.search(text), f"Plain emoji found in button text: {text!r}"
                assert "icon_custom_emoji_id" in button, f"Button missing premium icon: {text!r}"
                assert button["icon_custom_emoji_id"] in valid_ids, f"Unverified emoji ID on {text!r}"
                if "style" in button:
                    assert button["style"] in valid_styles, f"Invalid button style: {button['style']}"


def test_html_templates_escape_user_strings_and_include_premium_emojis() -> None:
    user = _sample_user()
    pack = _sample_pack("puzzle")
    info = ImageInfo(width=1200, height=1600, has_alpha=True, source_format="PNG")

    rendered = [
        main_menu_caption(user, "Studio <Pro> & Co"),
        upload_prompt_caption("puzzle"),
        upload_prompt_caption("emoji", pack_title="A < B & C", queued=2),
        upload_prompt_caption("sticker", pack_title="A < B", queued=1),
        quick_image_caption(info),
        puzzle_config_caption(
            info,
            cols=4,
            rows=4,
            recommended=(3, 4),
            fit_mode="fit",
            seam_mode="seamless",
            sharpen=True,
            custom_title="My <Pack> & Co",
        ),
        puzzle_done_caption(pack, 4, 4),
        emoji_studio_caption(
            target_title=None,
            queued_count=2,
            fit_mode="fit",
            needs_repainting=False,
            sharpen=True,
            fallback_emoji="✨",
            custom_title="Bad <Title>",
            is_existing_pack=False,
        ),
        emoji_done_caption(pack, [E.PUZZLE.id, E.STAR.id], "✨", created_new=True),
        sticker_studio_caption(
            target_title=None,
            queued_count=1,
            outline_px=10,
            rounded=True,
            shadow=True,
            square_fit=False,
            fallback_emoji="🎨",
            custom_title="S < 1",
        ),
        sticker_done_caption(pack, 3, created_new=True),
        packs_list_caption("all", 3, 0, 1),
        pack_detail_caption(pack),
        settings_caption(user),
        info_caption("Studio <Pro>"),
    ]

    for text in rendered:
        assert "<tg-emoji emoji-id=" in text
        assert "<script>" not in text
        assert "<Pro>" not in text
        assert "<Pack>" not in text
        assert "<Title>" not in text


def test_dispatcher_registers_all_routers_cleanly() -> None:
    dp = Dispatcher()
    register_routers(dp)
    router_names = [r.name for r in dp.sub_routers]
    assert router_names == ["start", "puzzle", "emoji_pack", "sticker_pack", "packs", "quick_upload"]
