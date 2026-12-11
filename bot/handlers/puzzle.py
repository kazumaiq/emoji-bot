"""Seamless Custom Emoji Puzzle Studio handlers."""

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
    extract_image_from_message,
    load_cached_bytes,
    safe_delete,
    save_cached_bytes,
)
from bot.services.animator import LiveProgress
from bot.services.image_engine import (
    FitMode,
    ImageInfo,
    SeamMode,
    load_image,
    parse_grid_text,
    recommend_grid,
    render_puzzle_preview,
    slice_puzzle,
)
from bot.services.pack_service import PackService
from bot.services.storage import Storage
from bot.states import PuzzleStates
from bot.ui.effects import get_effect_id
from bot.ui.emojis import E
from bot.ui.keyboards import back_to_menu_kb, puzzle_config_kb, puzzle_done_kb
from bot.ui.media_nav import BannerNav
from bot.ui.texts import (
    puzzle_config_caption,
    puzzle_custom_grid_prompt,
    puzzle_done_caption,
    upload_prompt_caption,
)

logger = logging.getLogger(__name__)
router = Router(name="puzzle")


def _puzzle_cache_name(user_id: int) -> str:
    return f"pzl_{user_id}.bin"


async def open_puzzle_configurator(
    *,
    message: Message,
    user_id: int,
    raw_bytes: bytes,
    info: ImageInfo,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
    edit_existing: bool = False,
) -> None:
    """Store image in cache, compute recommended grid, render live grid preview, and show configurator."""
    user = await storage.get_user(user_id)
    rec_cols, rec_rows = recommend_grid(info.width, info.height)
    save_cached_bytes(settings.cache_dir, _puzzle_cache_name(user_id), raw_bytes)

    fit_mode: FitMode = user.default_puzzle_fit
    seam_mode: SeamMode = user.default_puzzle_seam
    sharpen: bool = user.sharpen_enabled

    preview_bytes = await asyncio.to_thread(
        render_puzzle_preview,
        raw_bytes,
        rec_cols,
        rec_rows,
        fit_mode=fit_mode,
    )

    caption = puzzle_config_caption(
        info,
        cols=rec_cols,
        rows=rec_rows,
        recommended=(rec_cols, rec_rows),
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
    )
    kb = puzzle_config_kb(
        cols=rec_cols,
        rows=rec_rows,
        rec_cols=rec_cols,
        rec_rows=rec_rows,
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
    )

    if edit_existing:
        sent = await banner_nav.edit_or_send_photo_preview(message, preview_bytes, caption, kb)
    else:
        from aiogram.types import BufferedInputFile

        assert message.bot is not None
        sent = await message.bot.send_photo(
            chat_id=message.chat.id,
            photo=BufferedInputFile(preview_bytes, filename="puzzle_preview.jpg"),
            caption=caption,
            parse_mode=ParseMode.HTML,
            reply_markup=kb,
        )

    await state.set_state(PuzzleStates.configuring)
    await state.update_data(
        cols=rec_cols,
        rows=rec_rows,
        rec_cols=rec_cols,
        rec_rows=rec_rows,
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
        custom_title=None,
        img_w=info.width,
        img_h=info.height,
        img_alpha=info.has_alpha,
        img_fmt=info.source_format,
        panel_message_id=sent.message_id,
    )


async def _refresh_configurator(
    *,
    message: Message,
    user_id: int,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
    rerender_preview: bool = True,
) -> bool:
    """Update the interactive puzzle preview card in-place after any grid/mode change."""
    data = await state.get_data()
    raw = load_cached_bytes(settings.cache_dir, _puzzle_cache_name(user_id))
    if raw is None:
        return False

    cols = int(data.get("cols", 4))
    rows = int(data.get("rows", 4))
    rec_cols = int(data.get("rec_cols", cols))
    rec_rows = int(data.get("rec_rows", rows))
    fit_mode: FitMode = data.get("fit_mode", "fit")
    seam_mode: SeamMode = data.get("seam_mode", "seamless")
    sharpen = bool(data.get("sharpen", True))
    custom_title = data.get("custom_title")
    info = ImageInfo(
        width=int(data.get("img_w", 1000)),
        height=int(data.get("img_h", 1000)),
        has_alpha=bool(data.get("img_alpha", False)),
        source_format=str(data.get("img_fmt", "PNG")),
    )

    caption = puzzle_config_caption(
        info,
        cols=cols,
        rows=rows,
        recommended=(rec_cols, rec_rows),
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
        custom_title=custom_title,
    )
    kb = puzzle_config_kb(
        cols=cols,
        rows=rows,
        rec_cols=rec_cols,
        rec_rows=rec_rows,
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
    )

    if rerender_preview:
        preview_bytes = await asyncio.to_thread(
            render_puzzle_preview,
            raw,
            cols,
            rows,
            fit_mode=fit_mode,
        )
        await banner_nav.edit_or_send_photo_preview(message, preview_bytes, caption, kb)
    else:
        try:
            await message.edit_caption(caption=caption, parse_mode=ParseMode.HTML, reply_markup=kb)
        except Exception:
            preview_bytes = await asyncio.to_thread(
                render_puzzle_preview, raw, cols, rows, fit_mode=fit_mode
            )
            await banner_nav.edit_or_send_photo_preview(message, preview_bytes, caption, kb)
    return True


@router.message(Command("puzzle"))
async def cmd_puzzle(message: Message, state: FSMContext, storage: Storage, banner_nav: BannerNav) -> None:
    assert message.from_user is not None and message.bot is not None
    await storage.ensure_user(message.from_user.id, message.from_user.username, message.from_user.first_name)
    await state.clear()
    await state.set_state(PuzzleStates.waiting_image)
    await banner_nav.send_screen(
        message.bot,
        message.chat.id,
        "upload",
        upload_prompt_caption("puzzle"),
        back_to_menu_kb(),
    )


@router.callback_query(F.data == "mode:puzzle")
async def cb_mode_puzzle(callback: CallbackQuery, state: FSMContext, banner_nav: BannerNav) -> None:
    await state.clear()
    await state.set_state(PuzzleStates.waiting_image)
    if isinstance(callback.message, Message):
        await banner_nav.edit_or_send_screen(
            callback.message,
            "upload",
            upload_prompt_caption("puzzle"),
            back_to_menu_kb(),
        )
    await callback.answer()


@router.message(PuzzleStates.waiting_image, F.photo | F.document | F.sticker)
@router.message(PuzzleStates.configuring, F.photo | F.document | F.sticker)
async def on_puzzle_image(
    message: Message,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None
    raw, info, err = await extract_image_from_message(message)
    if err or raw is None or info is None:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} {err}</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    await open_puzzle_configurator(
        message=message,
        user_id=message.from_user.id,
        raw_bytes=raw,
        info=info,
        state=state,
        storage=storage,
        settings=settings,
        banner_nav=banner_nav,
        edit_existing=False,
    )


@router.message(PuzzleStates.waiting_image, ~F.text.startswith("/"))
async def on_puzzle_wrong_input(message: Message) -> None:
    await message.answer(
        f"<blockquote>{E.INFO.html()} Жду картинку: отправь <b>PNG файлом</b>, <b>фото</b> или <b>обычный стикер</b>.</blockquote>",
        parse_mode=ParseMode.HTML,
        reply_markup=back_to_menu_kb(),
    )


@router.callback_query(F.data.startswith("pzl:grid:"))
async def cb_puzzle_grid(
    callback: CallbackQuery,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    parts = callback.data.split(":")
    cols, rows = int(parts[2]), int(parts[3])
    await state.set_state(PuzzleStates.configuring)
    await state.update_data(cols=cols, rows=rows)

    if isinstance(callback.message, Message):
        ok = await _refresh_configurator(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            banner_nav=banner_nav,
            rerender_preview=True,
        )
        if not ok:
            await callback.answer("Картинка устарела — отправь её снова", show_alert=True)
            return
    await callback.answer(f"Сетка {cols}×{rows} ({cols * rows} эмодзи)")


@router.callback_query(F.data.startswith("pzl:toggle:"))
async def cb_puzzle_toggle(
    callback: CallbackQuery,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert callback.data is not None
    field = callback.data.split(":")[2]
    data = await state.get_data()

    rerender = False
    toast = "Обновлено"
    if field == "fit":
        new_fit: FitMode = "cover" if data.get("fit_mode", "fit") == "fit" else "fit"
        await state.update_data(fit_mode=new_fit)
        rerender = True
        toast = "Пропорции сохранены (Fit)" if new_fit == "fit" else "Заполнение сетки (Crop)"
    elif field == "seam":
        new_seam: SeamMode = "text_safe" if data.get("seam_mode", "seamless") == "seamless" else "seamless"
        await state.update_data(seam_mode=new_seam)
        toast = "Бесшовный режим 0px" if new_seam == "seamless" else "Режим для текста (анти-шов 3px)"
    elif field == "sharpen":
        new_sharp = not bool(data.get("sharpen", True))
        await state.update_data(sharpen=new_sharp)
        toast = "Чёткость HD включена" if new_sharp else "Чёткость HD выключена"

    if isinstance(callback.message, Message):
        ok = await _refresh_configurator(
            message=callback.message,
            user_id=callback.from_user.id,
            state=state,
            settings=settings,
            banner_nav=banner_nav,
            rerender_preview=rerender,
        )
        if not ok:
            await callback.answer("Картинка устарела — отправь её снова", show_alert=True)
            return
    await callback.answer(toast)


@router.callback_query(F.data == "pzl:custom")
async def cb_puzzle_custom(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(PuzzleStates.waiting_custom_grid)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            puzzle_custom_grid_prompt(),
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(PuzzleStates.waiting_custom_grid, F.text)
async def on_puzzle_custom_grid(
    message: Message,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    grid, err = parse_grid_text(message.text)
    if err or grid is None:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} {err}</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        return

    cols, rows = grid
    data = await state.get_data()
    prompt_mid = data.get("prompt_message_id")
    if prompt_mid:
        try:
            await message.bot.delete_message(message.chat.id, prompt_mid)
        except Exception:
            pass
    await safe_delete(message)

    await state.set_state(PuzzleStates.configuring)
    await state.update_data(cols=cols, rows=rows, prompt_message_id=None)

    raw = load_cached_bytes(settings.cache_dir, _puzzle_cache_name(message.from_user.id))
    if raw is None:
        await message.answer(
            f"<blockquote>{E.WARNING.html()} Исходник не найден. Отправь картинку ещё раз.</blockquote>",
            parse_mode=ParseMode.HTML,
            reply_markup=back_to_menu_kb(),
        )
        return

    # Send fresh updated configurator preview cleanly
    fit_mode: FitMode = data.get("fit_mode", "fit")
    seam_mode: SeamMode = data.get("seam_mode", "seamless")
    sharpen = bool(data.get("sharpen", True))
    rec_cols = int(data.get("rec_cols", cols))
    rec_rows = int(data.get("rec_rows", rows))
    custom_title = data.get("custom_title")
    info = ImageInfo(
        width=int(data.get("img_w", 1000)),
        height=int(data.get("img_h", 1000)),
        has_alpha=bool(data.get("img_alpha", False)),
        source_format=str(data.get("img_fmt", "PNG")),
    )
    preview_bytes = await asyncio.to_thread(
        render_puzzle_preview, raw, cols, rows, fit_mode=fit_mode
    )
    from aiogram.types import BufferedInputFile

    # Try replacing previous preview card cleanly
    panel_mid = data.get("panel_message_id")
    if panel_mid:
        try:
            await message.bot.delete_message(message.chat.id, panel_mid)
        except Exception:
            pass

    sent = await message.bot.send_photo(
        chat_id=message.chat.id,
        photo=BufferedInputFile(preview_bytes, filename="puzzle_preview.jpg"),
        caption=puzzle_config_caption(
            info,
            cols=cols,
            rows=rows,
            recommended=(rec_cols, rec_rows),
            fit_mode=fit_mode,
            seam_mode=seam_mode,
            sharpen=sharpen,
            custom_title=custom_title,
        ),
        parse_mode=ParseMode.HTML,
        reply_markup=puzzle_config_kb(
            cols=cols,
            rows=rows,
            rec_cols=rec_cols,
            rec_rows=rec_rows,
            fit_mode=fit_mode,
            seam_mode=seam_mode,
            sharpen=sharpen,
        ),
    )
    await state.update_data(panel_message_id=sent.message_id)


@router.callback_query(F.data == "pzl:title")
async def cb_puzzle_title(callback: CallbackQuery, state: FSMContext) -> None:
    await state.set_state(PuzzleStates.waiting_custom_title)
    if isinstance(callback.message, Message):
        prompt = await callback.message.answer(
            f"<blockquote>{E.PENCIL.html()} Отправь название для эмодзи-пака (до 64 символов):</blockquote>",
            parse_mode=ParseMode.HTML,
        )
        await state.update_data(prompt_message_id=prompt.message_id)
    await callback.answer()


@router.message(PuzzleStates.waiting_custom_title, F.text)
async def on_puzzle_title(
    message: Message,
    state: FSMContext,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    assert message.from_user is not None and message.text is not None and message.bot is not None
    title = message.text.strip()[:64]
    data = await state.get_data()
    prompt_mid = data.get("prompt_message_id")
    if prompt_mid:
        try:
            await message.bot.delete_message(message.chat.id, prompt_mid)
        except Exception:
            pass
    await safe_delete(message)

    await state.set_state(PuzzleStates.configuring)
    await state.update_data(custom_title=title, prompt_message_id=None)

    raw = load_cached_bytes(settings.cache_dir, _puzzle_cache_name(message.from_user.id))
    if raw is None:
        return

    panel_mid = data.get("panel_message_id")
    cols = int(data.get("cols", 4))
    rows = int(data.get("rows", 4))
    rec_cols = int(data.get("rec_cols", cols))
    rec_rows = int(data.get("rec_rows", rows))
    fit_mode: FitMode = data.get("fit_mode", "fit")
    seam_mode: SeamMode = data.get("seam_mode", "seamless")
    sharpen = bool(data.get("sharpen", True))
    info = ImageInfo(
        width=int(data.get("img_w", 1000)),
        height=int(data.get("img_h", 1000)),
        has_alpha=bool(data.get("img_alpha", False)),
        source_format=str(data.get("img_fmt", "PNG")),
    )
    caption = puzzle_config_caption(
        info,
        cols=cols,
        rows=rows,
        recommended=(rec_cols, rec_rows),
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
        custom_title=title,
    )
    kb = puzzle_config_kb(
        cols=cols,
        rows=rows,
        rec_cols=rec_cols,
        rec_rows=rec_rows,
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        sharpen=sharpen,
    )
    if panel_mid:
        try:
            await message.bot.edit_message_caption(
                chat_id=message.chat.id,
                message_id=panel_mid,
                caption=caption,
                parse_mode=ParseMode.HTML,
                reply_markup=kb,
            )
            return
        except Exception:
            pass

    await message.answer(
        f"<blockquote>{E.CHECK.html()} Название пака установлено: <b>{html.escape(title)}</b></blockquote>",
        parse_mode=ParseMode.HTML,
    )


@router.callback_query(F.data == "pzl:reslice")
async def cb_puzzle_reslice(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    settings: Settings,
    banner_nav: BannerNav,
) -> None:
    raw = load_cached_bytes(settings.cache_dir, _puzzle_cache_name(callback.from_user.id))
    if raw is None:
        await callback.answer("Исходник не найден — отправь картинку снова", show_alert=True)
        return
    _, info = await asyncio.to_thread(load_image, raw)
    if isinstance(callback.message, Message):
        await open_puzzle_configurator(
            message=callback.message,
            user_id=callback.from_user.id,
            raw_bytes=raw,
            info=info,
            state=state,
            storage=storage,
            settings=settings,
            banner_nav=banner_nav,
            edit_existing=False,
        )
    await callback.answer("Выбери новую сетку!")


@router.callback_query(F.data == "pzl:build")
async def cb_puzzle_build(
    callback: CallbackQuery,
    state: FSMContext,
    storage: Storage,
    pack_service: PackService,
    settings: Settings,
) -> None:
    if not isinstance(callback.message, Message) or callback.message.bot is None:
        await callback.answer()
        return

    user_id = callback.from_user.id
    raw = load_cached_bytes(settings.cache_dir, _puzzle_cache_name(user_id))
    if raw is None:
        await callback.answer("Картинка не найдена — отправь её заново", show_alert=True)
        return

    data = await state.get_data()
    cols = int(data.get("cols", 4))
    rows = int(data.get("rows", 4))
    fit_mode: FitMode = data.get("fit_mode", "fit")
    seam_mode: SeamMode = data.get("seam_mode", "seamless")
    sharpen = bool(data.get("sharpen", True))
    custom_title = data.get("custom_title")
    total_tiles = cols * rows

    await callback.answer(f"Собираю пазл {cols}×{rows}...")
    user = await storage.get_user(user_id)
    progress = LiveProgress(
        callback.message.bot,
        callback.message.chat.id,
        animated=user.animations_enabled,
    )
    await progress.start(f"Нарезаю картинку на {cols}×{rows} ({total_tiles} тайлов)…")

    try:
        puzzle = await asyncio.to_thread(
            slice_puzzle,
            raw,
            cols,
            rows,
            fit_mode=fit_mode,
            seam_mode=seam_mode,
            sharpen=sharpen,
        )

        async def _on_upload_progress(done: int, total: int) -> None:
            await progress.update(
                "Собираю пак",
                current=done,
                total=total,
                force=(done == total),
            )

        await progress.update("Собираю пак", current=0, total=total_tiles, force=True)
        created = await pack_service.create_puzzle_pack(
            user_id=user_id,
            puzzle=puzzle,
            custom_title=custom_title,
            on_progress=_on_upload_progress,
        )
    except Exception as exc:
        logger.exception("Failed to build puzzle pack for user %s", user_id)
        await progress.fail(
            f"Не удалось собрать пазл: <code>{html.escape(str(exc))}</code>\n"
            f"Попробуй уменьшить сетку или повторить через пару секунд."
        )
        return

    await progress.finish_and_delete()
    await state.clear()

    # 1. Send the pure bubble-free seamless puzzle mosaic (with animated message effect!)
    effect_id = get_effect_id(user.effect_key)
    try:
        kwargs: dict[str, object] = {
            "chat_id": callback.message.chat.id,
            "text": created.mosaic_html,
            "parse_mode": ParseMode.HTML,
        }
        if effect_id:
            kwargs["message_effect_id"] = effect_id
        await callback.message.bot.send_message(**kwargs)  # type: ignore[arg-type]
    except Exception:
        await callback.message.bot.send_message(
            chat_id=callback.message.chat.id,
            text=created.mosaic_html,
            parse_mode=ParseMode.HTML,
        )

    # 2. Send sleek control card right underneath
    await callback.message.bot.send_message(
        chat_id=callback.message.chat.id,
        text=puzzle_done_caption(created.pack, cols, rows),
        parse_mode=ParseMode.HTML,
        reply_markup=puzzle_done_kb(created.pack),
    )
