"""Telegram Premium Custom Emoji Pack Studio handlers (100x100 px)."""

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
from bot.services.image_engine import FitMode, make_custom_emoji
from bot.services.pack_service import MAX_EMOJI_PACK_ITEMS, PackService
from bot.services.storage import Storage
from bot.states import EmojiPackStates
from bot.ui.effects import get_effect_id
from bot.ui.emojis import E
from bot.ui.keyboards import (
    back_to_menu_kb,
    emoji_done_kb,
    emoji_studio_kb,
    pack_chooser_kb,
)
from bot.ui.media_nav import BannerNav
from bot.ui.texts import emoji_done_caption, emoji_studio_caption

logger = logging.getLogger(__name__)
router = Router(name="emoji_pack")


async def start_emoji_session(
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
    """Enter Premium Emoji Pack collection session (new or existing pack)."""
    user = await storage.get_user(user_id)
    clear_queue(settings.cache_dir, "emj", user_id)
    queued = 0
    if initial_raw is not None:
        queued = append_to_queue(settings.cache_dir, "emj", user_id, initial_raw)

    target_title: str | None = None
    if target_pack_id is not None:
        pack = await storage.get_pack(target_pack_id, user_id=user_id)
        if pack is not None:
            target_title = pack.title
        else:
            target_pack_id = None

    fit_mode: FitMode = user.default_emoji_fit
    sharpen = user.sharpen_enabled
    needs_repainting = False
    fallback_emoji = "✨"

    caption = emoji_studio_caption(
        target_title=target_title,
        queued_count=queued,
        fit_mode=fit_mode,
        needs_repainting=needs_repainting,
        sharpen=sharpen,
        fallback_emoji=fallback_emoji,
        custom_title=None,
        is_existing_pack=(target_pack_id is not None),
    )
    kb = emoji_studio_kb(
        queued_count=queued,
        fit_mode=fit_mode,
        needs_repainting=needs_repainting,
        sharpen=sharpen,
        is_existing_pack=(target_pack_id is not None),
    )

    if edit_existing:
        panel = await banner_nav.edit_or_send_screen(message, "emoji", caption, kb)
    else:
        assert message.bot is not None
        panel = await banner_nav.send_screen(message.bot, message.chat.id, "emoji", caption, kb)

    await state.set_state(EmojiPackStates.collecting)
    await state.update_data(
        target_pack_id=target_pack_id,
        target_title=target_title,
        fit_mode=fit_mode,
        needs_repainting=needs_repainting,
        sharpen=sharpen,
        fallback_emoji=fallback_emoji,
        custom_title=None,
        panel_message_id=panel.message_id,
    )


async def _refresh_emoji_panel(
    *,
    message: Message,
    user_id: int,
    state: FSMContext,
    settings: Settings,
    panel_chat_id: int | None = None,
    panel_message_id: int | None = None,
) -> None:
    data = await state.get_data()
    queued = count_queue(settings.cache_dir, "emj", user_id)
    target_pack_id = data.get("target_pack_id")
    caption = emoji_studio_caption(
        target_title=data.get("target_title"),
        queued_count=queued,
        fit_mode=data.get("fit_mode", "fit"),
        needs_repainting=bool(data.get("needs_repainting", False)),
        sharpen=bool(data.get("sharpen", True)),
        fallback_emoji=str(data.get("fallback_emoji", "✨")),
        custom_title=data.get("custom_title"),
        is_existing_pack=(target_pack_id is not None),
    )
    kb = emoji_studio_kb(
        queued_count=queued,
        fit_mode=data.get("fit_mode", "fit"),
        needs_repainting=bool(data.get("needs_repainting", False)),
        sharpen=bool(data.get("sharpen", True)),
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


@router.message(Command("emoji"))
async def cmd_emoji(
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
    existing = await storage.list_packs(uid, pack_type="emoji", limit=8)
    if existing:
        await state.set_state(EmojiPackStates.choosing_pack)
        await banner_nav.send_screen(
            message.bot,
            message.chat.id,
            "emoji",
            (
                f"{E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи</b>\n\n"
                f"<blockquote>{E.FOLDER.html()} Создай новый эмодзи-пак или выбери существующий, чтобы добавить новые иконки:</blockquote>"
            ),
            pack_chooser_kb("emoji", existing),
        )
    else:
        await start_emoji_session(
            message=message,
            user_id=uid,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            edit_existing=False,
        )


@router.callback_query(F.data == "mode:emoji")
async def cb_mode_emoji(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    uid = callback.from_user.id
    await state.clear()
    existing = await storage.list_packs(uid, pack_type="emoji", limit=8)
    if isinstance(callback.message, Message):
        if existing:
            await state.set_state(EmojiPackStates.choosing_pack)
            await banner_nav.edit_or_send_screen(
                callback.message,
                "emoji",
                (
                    f"{E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи</b>\n\n"
                    f"<blockquote>{E.FOLDER.html()} Создай новый эмодзи-пак или выбери существующий для пополнения:</blockquote>"
                ),
                pack_chooser_kb("emoji", existing),
            )
        else:
            await start_emoji_session(
                message=callback.message,
                user_id=uid,
                state=state,
                storage=storage,
                settings=settings,
                banner_nav=banner_nav,
                edit_existing=True,
            )
    await callback.answer()


@router.callback_query(F.data == "emj:new")
async def cb_emoji_new(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    if isinstance(callback.message, Message):
        await start_emoji_session(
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


@router.callback_query(F.data.startswith("emj:use:"))
async def cb_emoji_use(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    if isinstance(callback.message, Message):
        await start_emoji_session(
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


@router.message(EmojiPackStates.collecting, F.photo | F.document | F.sticker)
async def on_emoji_image(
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
        queued = append_to_queue(settings.cache_dir, "emj", uid, raw)
        data = await state.get_data()
        panel_mid = data.get("panel_message_id")
        if panel_mid:
            await _refresh_emoji_panel(
                message=message,
                user_id=uid,
                state=state,
                settings=settings,
                panel_chat_id=message.chat.id,
                panel_message_id=panel_mid,
            )
        else:
            caption = emoji_studio_caption(
                target_title=data.get("target_title"),
                queued_count=queued,
                fit_mode=data.get("fit_mode", "fit"),
                needs_repainting=bool(data.get("needs_repainting", False)),
                sharpen=bool(data.get("sharpen", True)),
                fallback_emoji=str(data.get("fallback_emoji", "✨")),
                custom_title=data.get("custom_title"),
                is_existing_pack=(data.get("target_pack_id") is not None),
            )
            kb = emoji_studio_kb(
                queued_count=queued,
                fit_mode=data.get("fit_mode", "fit"),
                needs_repainting=bool(data.get("needs_repainting", False)),
                sharpen=bool(data.get("sharpen", True)),
                is_existing_pack=(data.get("target_pack_id") is not None),
            )
            assert message.bot is not None
            panel = await banner_nav.send_screen(message.bot, message.chat.id, "emoji", caption, kb)
            await state.update_data(panel_message_id=panel.message_id)


@router.callback_query(F.data.startswith("emj:toggle:"))
async def cb_emoji_toggle(
    callback: CallbackQuery,
    state: FSMContext,
    settings: Settings,
) -> None:
    assert callback.data is not None
    field = callback.data.split(":")[2]
    data = await state.get_data()
    toast = "Обновлено"
    if field == "fit":
        val: FitMode = "cover" if data.get("fit_mode", "fit") == "fit" else "fit"
        await state.update_data(fit_mode=val)
        toast = "Вписать с пропорциями" if val == "fit" else "Заполнить квадрат (Crop)"
    elif field == "sharpen":
        val_b = not bool(data.get("sharpen", True))
        await state.update_data(sharpen=val_b)
        toast = "Чёткость HD включена" if val_b else "Чёткость HD выключена"
    elif field == "repaint":
        val_r = not bool(data.get("needs_repainting", False))
        await state.update_data(needs_repainting=val_r)
        toast = "Адаптивный цвет включён" if val_r else "Оригинальные цвета"

    if isinstance(callback.message, Message):
        await _refresh_emoji_panel(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            panel_chat_id=callback.message.chat.id,
            panel_message_id=callback.message.message_id,
        )
    await callback.answer(toast)


@router.callback_query(F.data == "emj:title")
async def cb_emoji_title(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(EmojiPackStates.waiting_title)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.PENCIL.html()} Введи название нового эмодзи-пака (до 64 символов):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(EmojiPackStates.waiting_title, F.text)
async def on_emoji_title(message: Message, state: FSMContext, settings: Settings) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    title = message.text.strip()[:64]
    data = await state.get_data()
    if data.get("prompt_message_id"):
        try:
            await message.bot.delete_message(message.chat.id, data["prompt_message_id"])
        except Exception:
            pass
    await safe_delete(message)
    await state.set_state(EmojiPackStates.collecting)
    await state.update_data(custom_title=title, prompt_message_id=None)
    await _refresh_emoji_panel(
        message=message,
        user_id=message.from_user.id,
        state=state,
        settings=settings,
    )


@router.callback_query(F.data == "emj:tag")
async def cb_emoji_tag(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(EmojiPackStates.waiting_fallback_emoji)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.EDIT_EMOJI.html()} Отправь один обычный эмодзи-тег (например, ✨, 🔥 или 💎):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(EmojiPackStates.waiting_fallback_emoji, F.text)
async def on_emoji_tag(message: Message, state: FSMContext, settings: Settings) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    tag = extract_emoji_tag(message.text, default="✨")
    data = await state.get_data()
    if data.get("prompt_message_id"):
        try:
            await message.bot.delete_message(message.chat.id, data["prompt_message_id"])
        except Exception:
            pass
    await safe_delete(message)
    await state.set_state(EmojiPackStates.collecting)
    await state.update_data(fallback_emoji=tag, prompt_message_id=None)
    await _refresh_emoji_panel(
        message=message,
        user_id=message.from_user.id,
        state=state,
        settings=settings,
    )


@router.callback_query(F.data == "emj:clear")
async def cb_emoji_clear(callback: CallbackQuery, state: FSMContext, settings: Settings) -> None:
    clear_queue(settings.cache_dir, "emj", callback.from_user.id)
    if isinstance(callback.message, Message):
        await _refresh_emoji_panel(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            panel_chat_id=callback.message.chat.id,
            panel_message_id=callback.message.message_id,
        )
    await callback.answer("Очередь очищена")


@router.callback_query(F.data == "emj:publish")
async def cb_emoji_publish(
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
    raw_items = read_queue(settings.cache_dir, "emj", uid)
    if not raw_items:
        await callback.answer("Сначала отправь хотя бы одну картинку!", show_alert=True)
        return

    data = await state.get_data()
    target_pack_id = data.get("target_pack_id")
    target_pack = await storage.get_pack(target_pack_id, user_id=uid) if target_pack_id else None
    if target_pack and target_pack.items_count + len(raw_items) > MAX_EMOJI_PACK_ITEMS:
        left = max(0, MAX_EMOJI_PACK_ITEMS - target_pack.items_count)
        await callback.answer(
            f"В паке осталось места на {left} эмодзи (максимум 200).",
            show_alert=True,
        )
        return

    fit_mode: FitMode = data.get("fit_mode", "fit")
    sharpen = bool(data.get("sharpen", True))
    needs_repainting = bool(data.get("needs_repainting", False))
    fallback_emoji = str(data.get("fallback_emoji", "✨"))
    custom_title = data.get("custom_title")

    await callback.answer("Создаю премиум-эмодзи...")
    user = await storage.get_user(uid)
    progress = LiveProgress(callback.message.bot, callback.message.chat.id, animated=user.animations_enabled)
    await progress.start(f"Подготавливаю {len(raw_items)} эмодзи (100×100 px)…")

    try:
        assets = await asyncio.to_thread(
            lambda: [
                make_custom_emoji(
                    raw,
                    fit_mode=fit_mode,
                    sharpen=sharpen,
                    stem=f"emoji_{i:03d}",
                )
                for i, raw in enumerate(raw_items, start=1)
            ]
        )

        async def _on_prog(done: int, total: int) -> None:
            await progress.update("Загружаю эмодзи", current=done, total=total, force=(done == total))

        await progress.update("Загружаю эмодзи", current=0, total=len(assets), force=True)
        result = await pack_service.publish_custom_emojis(
            user_id=uid,
            assets=assets,
            emojis_per_item=[fallback_emoji] * len(assets),
            target_pack=target_pack,
            title=custom_title,
            needs_repainting=needs_repainting,
            on_progress=_on_prog,
        )
    except Exception as exc:
        logger.exception("Failed publishing custom emojis for user %s", uid)
        await progress.fail(f"Не удалось опубликовать эмодзи: <code>{html.escape(str(exc))}</code>")
        return

    clear_queue(settings.cache_dir, "emj", uid)
    await state.clear()
    await progress.finish_and_delete()

    effect_id = get_effect_id(user.effect_key)
    text = emoji_done_caption(result.pack, result.new_emoji_ids, fallback_emoji, result.created_new)
    try:
        kwargs: dict[str, object] = {
            "chat_id": callback.message.chat.id,
            "text": text,
            "parse_mode": ParseMode.HTML,
            "reply_markup": emoji_done_kb(result.pack),
        }
        if effect_id:
            kwargs["message_effect_id"] = effect_id
        await callback.message.bot.send_message(**kwargs)  # type: ignore[arg-type]
    except Exception:
        await callback.message.bot.send_message(
            chat_id=callback.message.chat.id,
            text=text,
            parse_mode=ParseMode.HTML,
            reply_markup=emoji_done_kb(result.pack),
        )
