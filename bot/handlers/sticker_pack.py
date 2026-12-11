"""Max-quality 512px Telegram Sticker Pack Studio handlers."""

from __future__ import annotations

import asyncio
import html
import logging

from aiogram import F, Router
from aiogram.enums import ParseMode
from aiogram.filters import Command
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, Message

from bot.config import Settings
from bot.handlers.common import (
    append_to_queue,
    clear_queue,
    count_queue,
    extract_emoji_tag,
    extract_image_from_message,
    read_queue,
    safe_delete,
    user_lock,
)
from bot.services.animator import LiveProgress
from bot.services.image_engine import make_sticker
from bot.services.pack_service import MAX_STICKER_PACK_ITEMS, PackService
from bot.services.storage import Storage
from bot.states import StickerPackStates
from bot.ui.effects import get_effect_id
from bot.ui.emojis import E
from bot.ui.keyboards import pack_chooser_kb, sticker_done_kb, sticker_studio_kb
from bot.ui.media_nav import BannerNav
from bot.ui.texts import sticker_done_caption, sticker_studio_caption

logger = logging.getLogger(__name__)
router = Router(name="sticker_pack")

_OUTLINE_CYCLE = (0, 10, 16)


async def start_sticker_session(
    *,
    message: Message,
    user_id: int,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
    target_pack_id: int | None = None,
    initial_raw: bytes | None = None,
    edit_existing: bool = True,
) -> None:
    """Enter Sticker Pack collection session (new or existing pack)."""
    user = await storage.get_user(user_id)
    clear_queue(settings.cache_dir, "stk", user_id)
    queued = 0
    if initial_raw is not None:
        queued = append_to_queue(settings.cache_dir, "stk", user_id, initial_raw)

    target_title: str | None = None
    if target_pack_id is not None:
        pack = await storage.get_pack(target_pack_id, user_id=user_id)
        if pack is not None:
            target_title = pack.title
        else:
            target_pack_id = None

    outline_px = user.sticker_outline
    rounded = user.sticker_rounded
    shadow = user.sticker_shadow
    square_fit = user.sticker_square
    fallback_emoji = "🎨"

    caption = sticker_studio_caption(
        target_title=target_title,
        queued_count=queued,
        outline_px=outline_px,
        rounded=rounded,
        shadow=shadow,
        square_fit=square_fit,
        fallback_emoji=fallback_emoji,
        custom_title=None,
    )
    kb = sticker_studio_kb(
        queued_count=queued,
        outline_px=outline_px,
        rounded=rounded,
        shadow=shadow,
        square_fit=square_fit,
        is_existing_pack=(target_pack_id is not None),
    )

    if edit_existing:
        panel = await banner_nav.edit_or_send_screen(message, "sticker", caption, kb)
    else:
        assert message.bot is not None
        panel = await banner_nav.send_screen(message.bot, message.chat.id, "sticker", caption, kb)

    await state.set_state(StickerPackStates.collecting)
    await state.update_data(
        target_pack_id=target_pack_id,
        target_title=target_title,
        outline_px=outline_px,
        rounded=rounded,
        shadow=shadow,
        square_fit=square_fit,
        fallback_emoji=fallback_emoji,
        custom_title=None,
        panel_message_id=panel.message_id,
    )


async def _refresh_sticker_panel(
    *,
    message: Message,
    user_id: int,
    state: FSMContext,
    settings: Settings,
    panel_chat_id: int | None = None,
    panel_message_id: int | None = None,
) -> None:
    data = await state.get_data()
    queued = count_queue(settings.cache_dir, "stk", user_id)
    target_pack_id = data.get("target_pack_id")
    caption = sticker_studio_caption(
        target_title=data.get("target_title"),
        queued_count=queued,
        outline_px=int(data.get("outline_px", 0)),
        rounded=bool(data.get("rounded", False)),
        shadow=bool(data.get("shadow", False)),
        square_fit=bool(data.get("square_fit", False)),
        fallback_emoji=str(data.get("fallback_emoji", "🎨")),
        custom_title=data.get("custom_title"),
    )
    kb = sticker_studio_kb(
        queued_count=queued,
        outline_px=int(data.get("outline_px", 0)),
        rounded=bool(data.get("rounded", False)),
        shadow=bool(data.get("shadow", False)),
        square_fit=bool(data.get("square_fit", False)),
        is_existing_pack=(target_pack_id is not None),
    )
    assert message.bot is not None
    cid = panel_chat_id or message.chat.id
    mid = panel_message_id or data.get("panel_message_id") or message.message_id
    try:
        await message.bot.edit_message_caption(
            chat_id=cid,
            message_id=mid,
            caption=caption,
            parse_mode=ParseMode.HTML,
            reply_markup=kb,
        )
    except Exception:
        pass


@router.message(Command("sticker"))
async def cmd_sticker(
    message: Message,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None and message.bot is not None
    uid = message.from_user.id
    await storage.ensure_user(uid, message.from_user.username, message.from_user.first_name)
    await state.clear()
    existing = await storage.list_packs(uid, pack_type="sticker", limit=8)
    if existing:
        await state.set_state(StickerPackStates.choosing_pack)
        await banner_nav.send_screen(
            message.bot,
            message.chat.id,
            "sticker",
            (
                f"{E.STICKER.html()} <b>Студия Стикерпаков (512 px)</b>\n\n"
                f"<blockquote>{E.FOLDER.html()} Создай новый стикерпак или выбери существующий для пополнения:</blockquote>"
            ),
            pack_chooser_kb("sticker", existing),
        )
    else:
        await start_sticker_session(
            message=message,
            user_id=uid,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            edit_existing=False,
        )


@router.callback_query(F.data == "mode:sticker")
async def cb_mode_sticker(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    uid = callback.from_user.id
    await state.clear()
    existing = await storage.list_packs(uid, pack_type="sticker", limit=8)
    if isinstance(callback.message, Message):
        if existing:
            await state.set_state(StickerPackStates.choosing_pack)
            await banner_nav.edit_or_send_screen(
                callback.message,
                "sticker",
                (
                    f"{E.STICKER.html()} <b>Студия Стикерпаков (512 px)</b>\n\n"
                    f"<blockquote>{E.FOLDER.html()} Создай новый стикерпак или выбери существующий:</blockquote>"
                ),
                pack_chooser_kb("sticker", existing),
            )
        else:
            await start_sticker_session(
                message=callback.message,
                user_id=uid,
                state=state,
                storage=storage,
                settings=settings,
                banner_nav=banner_nav,
                edit_existing=True,
            )
    await callback.answer()


@router.callback_query(F.data == "stk:new")
async def cb_sticker_new(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    if isinstance(callback.message, Message):
        await start_sticker_session(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            target_pack_id=None,
            edit_existing=True,
        )
    await callback.answer()


@router.callback_query(F.data.startswith("stk:use:"))
async def cb_sticker_use(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    if isinstance(callback.message, Message):
        await start_sticker_session(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            target_pack_id=pack_id,
            edit_existing=True,
        )
    await callback.answer()


@router.message(StickerPackStates.collecting, F.photo | F.document | F.sticker)
async def on_sticker_image(
    message: Message,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None
    uid = message.from_user.id
    raw, _, err = await extract_image_from_message(message)
    if err or raw is None:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} {err}</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    async with user_lock(uid):
        queued = append_to_queue(settings.cache_dir, "stk", uid, raw)
        data = await state.get_data()
        panel_mid = data.get("panel_message_id")
        if panel_mid:
            await _refresh_sticker_panel(
                message=message,
                user_id=uid,
                state=state,
                settings=settings,
                panel_chat_id=message.chat.id,
                panel_message_id=panel_mid,
            )
        else:
            caption = sticker_studio_caption(
                target_title=data.get("target_title"),
                queued_count=queued,
                outline_px=int(data.get("outline_px", 0)),
                rounded=bool(data.get("rounded", False)),
                shadow=bool(data.get("shadow", False)),
                square_fit=bool(data.get("square_fit", False)),
                fallback_emoji=str(data.get("fallback_emoji", "🎨")),
                custom_title=data.get("custom_title"),
            )
            kb = sticker_studio_kb(
                queued_count=queued,
                outline_px=int(data.get("outline_px", 0)),
                rounded=bool(data.get("rounded", False)),
                shadow=bool(data.get("shadow", False)),
                square_fit=bool(data.get("square_fit", False)),
                is_existing_pack=(data.get("target_pack_id") is not None),
            )
            assert message.bot is not None
            panel = await banner_nav.send_screen(message.bot, message.chat.id, "sticker", caption, kb)
            await state.update_data(panel_message_id=panel.message_id)


@router.callback_query(F.data.startswith("stk:toggle:"))
async def cb_sticker_toggle(
    callback: CallbackQuery,
    state: FSMContext,
    settings: Settings,
) -> None:
    assert callback.data is not None
    field = callback.data.split(":")[2]
    data = await state.get_data()
    toast = "Обновлено"

    if field == "outline":
        cur = int(data.get("outline_px", 0))
        try:
            nxt = _OUTLINE_CYCLE[(_OUTLINE_CYCLE.index(cur) + 1) % len(_OUTLINE_CYCLE)]
        except ValueError:
            nxt = 0
        await state.update_data(outline_px=nxt)
        toast = "Обводка выключена" if nxt == 0 else f"Белая обводка {nxt}px"
    elif field == "rounded":
        val = not bool(data.get("rounded", False))
        await state.update_data(rounded=val)
        toast = "Скругление включено" if val else "Скругление выключено"
    elif field == "shadow":
        val = not bool(data.get("shadow", False))
        await state.update_data(shadow=val)
        toast = "Мягкая тень включена" if val else "Тень выключена"
    elif field == "square":
        val = not bool(data.get("square_fit", False))
        await state.update_data(square_fit=val)
        toast = "Квадрат 512×512" if val else "По исходным пропорциям"

    if isinstance(callback.message, Message):
        await _refresh_sticker_panel(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            panel_chat_id=callback.message.chat.id,
            panel_message_id=callback.message.message_id,
        )
    await callback.answer(toast)


@router.callback_query(F.data == "stk:title")
async def cb_sticker_title(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(StickerPackStates.waiting_title)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.PENCIL.html()} Введи название нового стикерпака (до 64 символов):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(StickerPackStates.waiting_title, F.text)
async def on_sticker_title(message: Message, state: FSMContext, settings: Settings) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    title = message.text.strip()[:64]
    data = await state.get_data()
    if data.get("prompt_message_id"):
        try:
            await message.bot.delete_message(message.chat.id, data["prompt_message_id"])
        except Exception:
            pass
    await safe_delete(message)
    await state.set_state(StickerPackStates.collecting)
    await state.update_data(custom_title=title, prompt_message_id=None)
    await _refresh_sticker_panel(
        message=message,
        user_id=message.from_user.id,
        state=state,
        settings=settings,
    )


@router.callback_query(F.data == "stk:tag")
async def cb_sticker_tag(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(StickerPackStates.waiting_fallback_emoji)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.EDIT_EMOJI.html()} Отправь один обычный эмодзи-тег для стикеров (например, 🎨, 🔥 или 😎):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(StickerPackStates.waiting_fallback_emoji, F.text)
async def on_sticker_tag(message: Message, state: FSMContext, settings: Settings) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    tag = extract_emoji_tag(message.text, default="🎨")
    data = await state.get_data()
    if data.get("prompt_message_id"):
        try:
            await message.bot.delete_message(message.chat.id, data["prompt_message_id"])
        except Exception:
            pass
    await safe_delete(message)
    await state.set_state(StickerPackStates.collecting)
    await state.update_data(fallback_emoji=tag, prompt_message_id=None)
    await _refresh_sticker_panel(
        message=message,
        user_id=message.from_user.id,
        state=state,
        settings=settings,
    )


@router.callback_query(F.data == "stk:clear")
async def cb_sticker_clear(callback: CallbackQuery, state: FSMContext, settings: Settings) -> None:
    clear_queue(settings.cache_dir, "stk", callback.from_user.id)
    if isinstance(callback.message, Message):
        await _refresh_sticker_panel(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            panel_chat_id=callback.message.chat.id,
            panel_message_id=callback.message.message_id,
        )
    await callback.answer("Очередь очищена")


@router.callback_query(F.data == "stk:publish")
async def cb_sticker_publish(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    pack_service: PackService,
    settings: Settings,
) -> None:
    if not isinstance(callback.message, Message) or callback.message.bot is None:
        await callback.answer()
        return

    uid = callback.from_user.id
    raw_items = read_queue(settings.cache_dir, "stk", uid)
    if not raw_items:
        await callback.answer("Сначала отправь хотя бы одну картинку!", show_alert=True)
        return

    data = await state.get_data()
    target_pack_id = data.get("target_pack_id")
    target_pack = await storage.get_pack(target_pack_id, user_id=uid) if target_pack_id else None
    if target_pack and target_pack.items_count + len(raw_items) > MAX_STICKER_PACK_ITEMS:
        left = max(0, MAX_STICKER_PACK_ITEMS - target_pack.items_count)
        await callback.answer(
            f"В стикерпаке осталось места на {left} стикеров (максимум 120).",
            show_alert=True,
        )
        return

    outline_px = int(data.get("outline_px", 0))
    rounded = bool(data.get("rounded", False))
    shadow = bool(data.get("shadow", False))
    square_fit = bool(data.get("square_fit", False))
    fallback_emoji = str(data.get("fallback_emoji", "🎨"))
    custom_title = data.get("custom_title")

    await callback.answer("Собираю стикерпак...")
    user = await storage.get_user(uid)
    progress = LiveProgress(callback.message.bot, callback.message.chat.id, animated=user.animations_enabled)
    await progress.start(f"Обрабатываю {len(raw_items)} стикеров в исходном качестве…")

    try:
        assets = await asyncio.to_thread(
            lambda: [
                make_sticker(
                    raw,
                    outline_px=outline_px,
                    rounded_corners=rounded,
                    shadow=shadow,
                    square_fit=square_fit,
                    stem=f"sticker_{i:03d}",
                )
                for i, raw in enumerate(raw_items, start=1)
            ]
        )

        async def _on_prog(done: int, total: int) -> None:
            await progress.update("Загружаю стикеры", current=done, total=total, force=(done == total))

        await progress.update("Загружаю стикеры", current=0, total=len(assets), force=True)
        result = await pack_service.publish_stickers(
            user_id=uid,
            assets=assets,
            emojis_per_item=[fallback_emoji] * len(assets),
            target_pack=target_pack,
            title=custom_title,
            on_progress=_on_prog,
        )
    except Exception as exc:
        logger.exception("Failed publishing stickers for user %s", uid)
        await progress.fail(f"Не удалось создать стикерпак: <code>{html.escape(str(exc))}</code>")
        return

    clear_queue(settings.cache_dir, "stk", uid)
    await state.clear()
    await progress.finish_and_delete()

    # Live preview: send the first newly created sticker right into chat!
    effect_id = get_effect_id(user.effect_key)
    if result.new_file_ids:
        try:
            st_kwargs: dict[str, object] = {
                "chat_id": callback.message.chat.id,
                "sticker": result.new_file_ids[0],
            }
            if effect_id:
                st_kwargs["message_effect_id"] = effect_id
            await callback.message.bot.send_sticker(**st_kwargs)  # type: ignore[arg-type]
        except Exception:
            try:
                await callback.message.bot.send_sticker(
                    chat_id=callback.message.chat.id,
                    sticker=result.new_file_ids[0],
                )
            except Exception:
                pass

    await callback.message.bot.send_message(
        chat_id=callback.message.chat.id,
        text=sticker_done_caption(result.pack, len(assets), result.created_new),
        parse_mode=ParseMode.HTML,
        reply_markup=sticker_done_kb(result.pack),
    )
