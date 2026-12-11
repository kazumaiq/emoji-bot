"""Start, navigation, settings, info, and smart quick-upload handlers."""

from __future__ import annotations

import asyncio

from aiogram import F, Router
from aiogram.enums import ParseMode
from aiogram.filters import Command, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, Message

from bot.config import Settings
from bot.handlers.common import (
    extract_image_from_message,
    load_cached_bytes,
    save_cached_bytes,
)
from bot.handlers.emoji_pack import start_emoji_session
from bot.handlers.puzzle import open_puzzle_configurator
from bot.handlers.sticker_pack import start_sticker_session
from bot.services.animator import stream_draft_preview
from bot.services.image_engine import load_image
from bot.services.storage import Storage
from bot.ui.effects import EFFECTS, get_effect_id, next_effect_key
from bot.ui.emojis import E
from bot.ui.keyboards import (
    back_to_menu_kb,
    main_menu_kb,
    quick_image_kb,
    settings_kb,
)
from bot.ui.media_nav import BannerNav
from bot.ui.texts import (
    info_caption,
    main_menu_caption,
    quick_image_caption,
    settings_caption,
)

router = Router(name="start")


def _quick_cache_name(user_id: int) -> str:
    return f"quick_{user_id}.bin"


@router.message(CommandStart())
@router.message(Command("menu"))
@router.message(Command("cancel"))
async def cmd_start(
    message: Message,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None and message.bot is not None
    await state.clear()
    user = await storage.ensure_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name or "",
    )

    # Silky Bot API 9.5 draft welcome animation when enabled (graceful no-op if unavailable)
    if user.animations_enabled and message.text and message.text.startswith("/start"):
        await stream_draft_preview(
            message.bot,
            message.chat.id,
            [
                f"{E.DIAMOND_SPARKLE.html()} Запускаю студию…",
                f"{E.DIAMOND_SPARKLE.html()} Запускаю студию… {E.PUZZLE.html()} {E.SMILE_SPARKLE.html()} {E.STICKER.html()}",
            ],
            delay=0.22,
            enabled=True,
        )

    effect_id = get_effect_id(user.effect_key)
    await banner_nav.send_screen(
        message.bot,
        message.chat.id,
        "home",
        main_menu_caption(user, settings.brand_name),
        main_menu_kb(),
        message_effect_id=effect_id,
    )


@router.callback_query(F.data == "nav:home")
async def cb_nav_home(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    await state.clear()
    user = await storage.ensure_user(
        callback.from_user.id,
        callback.from_user.username,
        callback.from_user.first_name or "",
    )
    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            "home",
            main_menu_caption(user, settings.brand_name),
            main_menu_kb(),
        )
    await callback.answer()


@router.message(Command("settings"))
async def cmd_settings(
    message: Message,
    state: FSMContext,
    storage: Storage,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None and message.bot is not None
    await state.clear()
    user = await storage.ensure_user(
        message.from_user.id,
        message.from_user.username,
        message.from_user.first_name or "",
    )
    await banner_nav.send_screen(
        message.bot,
        message.chat.id,
        "home",
        settings_caption(user),
        settings_kb(user),
    )


@router.callback_query(F.data == "nav:settings")
async def cb_nav_settings(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    banner_nav: BannerNav,
) -> None:
    await state.clear()
    user = await storage.get_user(callback.from_user.id)
    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            "home",
            settings_caption(user),
            settings_kb(user),
        )
    await callback.answer()


@router.callback_query(F.data.startswith("set:"))
async def cb_settings_toggle(
    callback: CallbackQuery,
    storage: Storage,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    key = callback.data.split(":")[1]
    uid = callback.from_user.id
    user = await storage.get_user(uid)
    toast = "Сохранено"

    if key == "effect":
        nxt = next_effect_key(user.effect_key)
        user = await storage.update_user_setting(uid, "effect_key", nxt)
        eff = EFFECTS[nxt]
        toast = f"Эффект: {eff.icon_emoji} {eff.title}"
    elif key == "animations":
        nxt_b = not user.animations_enabled
        user = await storage.update_user_setting(uid, "animations_enabled", nxt_b)
        toast = "Анимации включены" if nxt_b else "Анимации выключены"
    elif key == "sharpen":
        nxt_s = not user.sharpen_enabled
        user = await storage.update_user_setting(uid, "sharpen_enabled", nxt_s)
        toast = "Чёткость HD включена" if nxt_s else "Чёткость HD выключена"
    elif key == "pzl_fit":
        nxt_f = "cover" if user.default_puzzle_fit == "fit" else "fit"
        user = await storage.update_user_setting(uid, "default_puzzle_fit", nxt_f)
        toast = "Пазл по умолчанию: Fit" if nxt_f == "fit" else "Пазл по умолчанию: Crop"
    elif key == "pzl_seam":
        nxt_sm = "text_safe" if user.default_puzzle_seam == "seamless" else "seamless"
        user = await storage.update_user_setting(uid, "default_puzzle_seam", nxt_sm)
        toast = "Швы по умолчанию: Бесшовные 0px" if nxt_sm == "seamless" else "Швы по умолчанию: Для текста 3px"

    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            "home",
            settings_caption(user),
            settings_kb(user),
        )
    await callback.answer(toast)


@router.message(Command("help"))
async def cmd_help(
    message: Message,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.bot is not None
    await state.clear()
    await banner_nav.send_screen(
        message.bot,
        message.chat.id,
        "home",
        info_caption(settings.brand_name),
        back_to_menu_kb(),
    )


@router.callback_query(F.data == "nav:info")
async def cb_nav_info(
    callback: CallbackQuery,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    await state.clear()
    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            "home",
            info_caption(settings.brand_name),
            back_to_menu_kb(),
        )
    await callback.answer()


quick_router = Router(name="quick_upload")


@quick_router.message(StateFilter(None), F.photo | F.document | F.sticker)
async def on_quick_image(
    message: Message,
    storage: Storage,
    settings: Settings,
) -> None:
    """Smart shortcut: dropping any image in main chat lets you pick Puzzle / Emoji / Sticker in 1 tap."""
    assert message.from_user is not None
    uid = message.from_user.id
    await storage.ensure_user(uid, message.from_user.username, message.from_user.first_name or "")
    raw, info, err = await extract_image_from_message(message)
    if err or raw is None or info is None:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} {err}</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    save_cached_bytes(settings.cache_dir, _quick_cache_name(uid), raw)
    await message.answer(
        quick_image_caption(info),
        parse_mode=ParseMode.HTML,
        reply_markup=quick_image_kb(),
    )


@quick_router.callback_query(F.data.startswith("quick:"))
async def cb_quick_action(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    action = callback.data.split(":")[1]
    uid = callback.from_user.id
    raw = load_cached_bytes(settings.cache_dir, _quick_cache_name(uid))
    if raw is None:
        await callback.answer("Картинка устарела — отправь её ещё раз", show_alert=True)
        return

    if not isinstance(callback.message, Message):
        await callback.answer()
        return

    if action == "puzzle":
        _, info = await asyncio.to_thread(load_image, raw)
        await open_puzzle_configurator(
            message=callback.message,
            user_id=uid,
            raw_bytes=raw,
            info=info,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            edit_existing=False,
        )
    elif action == "emoji":
        await start_emoji_session(
            message=callback.message,
            user_id=uid,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            initial_raw=raw,
            edit_existing=False,
        )
    elif action == "sticker":
        await start_sticker_session(
            message=callback.message,
            user_id=uid,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            initial_raw=raw,
            edit_existing=False,
        )
    await callback.answer()
