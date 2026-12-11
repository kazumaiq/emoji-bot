"""My Packs & Puzzles manager: browse, paginate, resend seamless puzzles, copy HTML, rename, delete."""

from __future__ import annotations

import html
import math

from aiogram import F, Router
from aiogram.enums import ParseMode
from aiogram.filters import Command
from aiogram.fsm.context import FSMContext
from aiogram.types import CallbackQuery, Message

from bot.handlers.common import safe_delete
from bot.services.pack_service import PackService, build_puzzle_copy_snippet, build_puzzle_html
from bot.services.storage import PackType, Storage
from bot.states import PackManageStates
from bot.ui.effects import get_effect_id
from bot.ui.emojis import E
from bot.ui.keyboards import (
    back_to_menu_kb,
    pack_delete_confirm_kb,
    pack_detail_kb,
    packs_list_kb,
)
from bot.ui.media_nav import BannerNav
from bot.ui.texts import pack_detail_caption, packs_list_caption

router = Router(name="packs")

PAGE_SIZE = 6


def _resolve_filter(raw: str) -> PackType | None:
    if raw in ("puzzle", "emoji", "sticker"):
        return raw  # type: ignore[return-value]
    return None


async def _render_packs_page(
    *,
    message: Message,
    user_id: int,
    filter_type: str,
    page: int,
    storage: Storage,
    banner_nav: BannerNav,
    edit_existing: bool = True,
) -> None:
    db_filter = _resolve_filter(filter_type)
    total = await storage.count_packs(user_id, pack_type=db_filter)
    total_pages = max(1, math.ceil(total / PAGE_SIZE))
    page = max(0, min(page, total_pages - 1))
    packs = await storage.list_packs(user_id, pack_type=db_filter, limit=PAGE_SIZE, offset=page * PAGE_SIZE)

    caption = packs_list_caption(filter_type, total, page, total_pages)
    kb = packs_list_kb(packs, filter_type=filter_type, page=page, total_pages=total_pages)

    banner = "puzzle" if filter_type == "puzzle" else ("emoji" if filter_type == "emoji" else ("sticker" if filter_type == "sticker" else "home"))
    if edit_existing:
        await banner_nav.edit_or_send_screen(message, banner, caption, kb)
    else:
        assert message.bot is not None
        await banner_nav.send_screen(message.bot, message.chat.id, banner, caption, kb)


@router.message(Command("packs"))
async def cmd_packs(message: Message, state: FSMContext, storage: Storage, banner_nav: BannerNav) -> None:
    assert message.from_user is not None
    await state.clear()
    await storage.ensure_user(message.from_user.id, message.from_user.username, message.from_user.first_name)
    await _render_packs_page(
        message=message,
        user_id=message.from_user.id,
        filter_type="all",
        page=0,
        storage=storage,
        banner_nav=banner_nav,
        edit_existing=False,
    )


@router.callback_query(F.data.startswith("packs:"))
async def cb_packs_list(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    await state.clear()
    parts = callback.data.split(":")
    filter_type = parts[1]
    page = int(parts[2])
    if isinstance(callback.message, Message):
        await _render_packs_page(
            message=callback.message,
            user_id=callback.from_user.id,
            filter_type=filter_type,
            page=page,
            storage=storage,
            banner_nav=banner_nav,
            edit_existing=True,
        )
    await callback.answer()


@router.callback_query(F.data.startswith("pack:view:"))
async def cb_pack_view(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    await state.clear()
    parts = callback.data.split(":")
    pack_id = int(parts[2])
    back_filter = parts[3] if len(parts) > 3 else "all"
    back_page = int(parts[4]) if len(parts) > 4 else 0

    pack = await storage.get_pack(pack_id, user_id=callback.from_user.id)
    if pack is None:
        await callback.answer("Пак не найден или уже удалён", show_alert=True)
        return

    banner = "puzzle" if pack.pack_type == "puzzle" else ("emoji" if pack.pack_type == "emoji" else "sticker")
    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            banner,
            pack_detail_caption(pack),
            pack_detail_kb(pack, back_filter=back_filter, back_page=back_page),
        )
    await callback.answer()


@router.callback_query(F.data.startswith("pack:sendpuzzle:"))
async def cb_pack_send_puzzle(callback: CallbackQuery, storage: Storage) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    pack = await storage.get_pack(pack_id, user_id=callback.from_user.id)
    if pack is None or pack.pack_type != "puzzle" or not pack.emoji_ids:
        await callback.answer("Не удалось восстановить этот пазл", show_alert=True)
        return

    mosaic_html = build_puzzle_html(pack.emoji_ids, pack.grid_cols, pack.grid_rows)
    user = await storage.get_user(callback.from_user.id)
    effect_id = get_effect_id(user.effect_key)

    if isinstance(callback.message, Message) and callback.message.bot is not None:
        try:
            kwargs: dict[str, object] = {
                "chat_id": callback.message.chat.id,
                "text": mosaic_html,
                "parse_mode": ParseMode.HTML,
            }
            if effect_id:
                kwargs["message_effect_id"] = effect_id
            await callback.message.bot.send_message(**kwargs)  # type: ignore[arg-type]
        except Exception:
            await callback.message.bot.send_message(
                chat_id=callback.message.chat.id,
                text=mosaic_html,
                parse_mode=ParseMode.HTML,
            )
    await callback.answer("Пазл отправлен в чат!")


@router.callback_query(F.data.startswith("pack:code:"))
async def cb_pack_code(callback: CallbackQuery, storage: Storage) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    pack = await storage.get_pack(pack_id, user_id=callback.from_user.id)
    if pack is None or not pack.emoji_ids:
        await callback.answer("Для этого пака нет кода эмодзи", show_alert=True)
        return

    cols = pack.grid_cols or min(8, len(pack.emoji_ids))
    rows = pack.grid_rows or math.ceil(len(pack.emoji_ids) / max(1, cols))
    snippet = build_puzzle_copy_snippet(pack.emoji_ids, cols, rows)
    # Respect Telegram's 4096-character limit cleanly
    if len(snippet) > 3600:
        snippet = snippet[:3600] + "\n…"

    if isinstance(callback.message, Message):
        await callback.message.answer(
            f"{E.CODE.html()} <b>HTML-код для бота / канала</b> ({html.escape(pack.title)}):\n\n"
            f"<blockquote expandable><pre>{snippet}</pre></blockquote>",
            parse_mode=ParseMode.HTML,
        )
    await callback.answer("HTML-код готов!")


@router.callback_query(F.data.startswith("pack:rename:"))
async def cb_pack_rename(callback: CallbackQuery, state: FSMContext, storage: Storage) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    pack = await storage.get_pack(pack_id, user_id=callback.from_user.id)
    if pack is None:
        await callback.answer("Пак не найден", show_alert=True)
        return

    await state.set_state(PackManageStates.waiting_new_title)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.EDIT.html()} Введи новое название для «<b>{html.escape(pack.title)}</b>» (до 64 символов):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(rename_pack_id=pack_id, prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(PackManageStates.waiting_new_title, F.text)
async def on_pack_new_title(
    message: Message,
    state: FSMContext,
    pack_service: PackService,
) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    data = await state.get_data()
    pack_id = data.get("rename_pack_id")
    if data.get("prompt_message_id"):
        try:
            await message.bot.delete_message(message.chat.id, data["prompt_message_id"])
        except Exception:
            pass
    await safe_delete(message)
    await state.clear()

    if not pack_id:
        return

    new_title = message.text.strip()[:64]
    if not new_title:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} Название не может быть пустым.</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    try:
        updated = await pack_service.rename_pack(int(pack_id), message.from_user.id, new_title)
    except Exception as exc:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} Не удалось переименовать пак: <code>{html.escape(str(exc))}</code></blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    if updated is not None:
        await message.answer(
            f"<blockquote>{E.CHECK.html()} Пак переименован в «<b>{html.escape(updated.title)}</b>»!</blockquote>",
            parse_mode=ParseMode.HTML,
            reply_markup=pack_detail_kb(updated),
        )


@router.callback_query(F.data.startswith("pack:delask:"))
async def cb_pack_delete_ask(callback: CallbackQuery, storage: Storage) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    pack = await storage.get_pack(pack_id, user_id=callback.from_user.id)
    if pack is None:
        await callback.answer("Пак уже удалён", show_alert=True)
        return

    if isinstance(callback.message, Message):
        await callback.message.answer(
            f"<blockquote>{E.WARNING.html()} Удалить пак «<b>{html.escape(pack.title)}</b>» из Telegram навсегда?</blockquote>",
            parse_mode=ParseMode.HTML,
            reply_markup=pack_delete_confirm_kb(pack_id),
        )
    await callback.answer()


@router.callback_query(F.data.startswith("pack:delok:"))
async def cb_pack_delete_confirm(
    callback: CallbackQuery,
    pack_service: PackService,
) -> None:
    assert callback.data is not None
    pack_id = int(callback.data.split(":")[2])
    ok = await pack_service.delete_pack(pack_id, callback.from_user.id)
    if not ok:
        await callback.answer("Пак уже удалён", show_alert=True)
        return

    if isinstance(callback.message, Message):
        try:
            await callback.message.edit_text(
                f"<blockquote>{E.CHECK.html()} Пак успешно удалён из Telegram и твоей коллекции.</blockquote>",
                parse_mode=ParseMode.HTML,
                reply_markup=back_to_menu_kb(),
            )
        except Exception:
            await callback.message.answer(
                f"<blockquote>{E.CHECK.html()} Пак успешно удалён.</blockquote>",
                parse_mode=ParseMode.HTML,
                reply_markup=back_to_menu_kb(),
            )
    await callback.answer("Удалено")
