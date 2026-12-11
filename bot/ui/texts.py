"""Beautiful HTML message templates decorated with verified emoji.wivvi.net premium icons.

Every custom emoji tag is generated via `E.<NAME>.html()` and every user-supplied string
is strictly escaped via `html.escape(...)` to keep Telegram HTML parsing 100% safe.
"""

from __future__ import annotations

import html

from bot.services.image_engine import FitMode, ImageInfo, SeamMode
from bot.services.storage import PackRecord, UserProfile
from bot.ui.effects import EFFECTS
from bot.ui.emojis import E


def main_menu_caption(user: UserProfile, brand_name: str) -> str:
    """Hero home screen caption inspired by sleek dark-glass Telegram studio UX."""
    safe_brand = html.escape(brand_name)
    return (
        f"{E.DIAMOND_SPARKLE.html()} <b>{safe_brand}</b> — студия премиум-эмодзи, стикеров и пазлов\n\n"
        f"{E.PUZZLE.html()} Режу картинки на <b>бесшовные пазлы</b>, создаю "
        f"<b>премиум-эмодзи</b> и <b>стикерпаки</b> в исходном качестве.\n\n"
        f"<blockquote>"
        f"{E.ANVIL.html()} Пазлов собрано: <b>{user.puzzles_count}</b>\n"
        f"{E.CARDS_STACK.html()} Эмодзи создано: <b>{user.emojis_count}</b>\n"
        f"{E.STICKER.html()} Стикеров сделано: <b>{user.stickers_count}</b>\n"
        f"{E.CALENDAR.html()} В боте с: <b>{html.escape(user.joined_pretty)}</b>"
        f"</blockquote>\n"
        f"<i>{E.IDEA.html()} Совет: можешь просто кинуть PNG или фото прямо сюда — я сам предложу режим.</i>"
    )


def upload_prompt_caption(mode: str, *, pack_title: str | None = None, queued: int = 0) -> str:
    """Clean upload prompt inspired by IMG_2900 with format guidelines."""
    if mode == "puzzle":
        header = f"{E.PUZZLE.html()} <b>Скидывай картинку для бесшовного пазла:</b>"
        extra = (
            f"\n{E.GRID.html()} После загрузки выберешь шаблон "
            f"(<code>2×2</code>, <code>3×3</code>, <code>4×4</code>, <code>3×6</code>…) "
            f"или задашь свой размер, например <code>5x3</code>."
        )
    elif mode == "emoji":
        title_line = f" в пак «<b>{html.escape(pack_title)}</b>»" if pack_title else " для нового эмодзи-пака"
        header = f"{E.SMILE_SPARKLE.html()} <b>Кидай картинки{title_line}:</b>"
        extra = (
            f"\n{E.SPARKLES.html()} Можно кидать <b>по одной</b> или <b>целым альбомом</b> — "
            f"все сохраню в <code>100×100 px</code> с прозрачностью."
        )
        if queued > 0:
            extra += f"\n\n{E.CHECK.html()} В очереди уже: <b>{queued}</b> шт."
    else:
        title_line = f" в стикерпак «<b>{html.escape(pack_title)}</b>»" if pack_title else " для нового стикерпака"
        header = f"{E.STICKER.html()} <b>Кидай картинки{title_line}:</b>"
        extra = (
            f"\n{E.QUALITY_FHD.html()} Максимальное исходное качество <code>512 px</code> без сжатия, "
            f"плюс опциональные обводка, скругление и тень."
        )
        if queued > 0:
            extra += f"\n\n{E.CHECK.html()} В очереди уже: <b>{queued}</b> шт."

    return (
        f"{header}\n\n"
        f"<blockquote>"
        f"{E.DOC_LINES.html()} <b>PNG / WebP файлом</b> — без сжатия, лучше всего\n"
        f"{E.PHOTO.html()} <b>Фото</b> — тоже отлично подойдёт\n"
        f"{E.FACE_FRAME.html()} <b>Прозрачный фон</b> — полностью сохранится\n"
        f"{E.STICKER.html()} <b>Стикер</b> — обычный статичный, не анимашка"
        f"</blockquote>"
        f"{extra}"
    )


def quick_image_caption(info: ImageInfo) -> str:
    """Caption shown when user drops an image directly without choosing a mode first."""
    alpha_txt = "Да (сохранится)" if info.has_alpha else "Нет"
    return (
        f"{E.FLASH.html()} <b>Картинка получена!</b> Что делаем?\n\n"
        f"<blockquote>"
        f"{E.PHOTO.html()} Размер: <b>{info.width}×{info.height} px</b> ({html.escape(info.source_format)})\n"
        f"{E.FACE_FRAME.html()} Прозрачный фон: <b>{alpha_txt}</b>"
        f"</blockquote>\n"
        f"{E.MAGIC_WAND.html()} Выбери нужную студию ниже:"
    )


def puzzle_config_caption(
    info: ImageInfo,
    *,
    cols: int,
    rows: int,
    recommended: tuple[int, int],
    fit_mode: FitMode,
    seam_mode: SeamMode,
    sharpen: bool,
    custom_title: str | None = None,
) -> str:
    """Interactive Puzzle Configurator card caption."""
    total = cols * rows
    fit_label = "Сохранить пропорции (без обрезки)" if fit_mode == "fit" else "Заполнить сетку (Crop)"
    seam_label = "Бесшовный (0px)" if seam_mode == "seamless" else "Для текста (анти-шов 3px)"
    sharp_label = "Вкл (HD-чёткость)" if sharpen else "Выкл (как есть)"
    rec_txt = f"{recommended[0]}×{recommended[1]}"
    title_row = (
        f"\n{E.PENCIL.html()} Название: <b>{html.escape(custom_title)}</b>"
        if custom_title
        else ""
    )
    warn = ""
    if cols > 8:
        warn = (
            f"\n\n{E.WARNING.html()} <i>При ширине {cols} на узких экранах смартфонов "
            f"строка может переноситься. Оптимально до 6–8 в ширину.</i>"
        )

    return (
        f"{E.PUZZLE.html()} <b>Настройка бесшовного пазла</b>\n\n"
        f"<blockquote>"
        f"{E.GRID.html()} Сетка: <b>{cols}×{rows}</b> (<b>{total}</b> премиум-эмодзи)\n"
        f"{E.QUALITY_AUTO.html()} Авто-рекомендация: <code>{rec_txt}</code> "
        f"(исходник {info.width}×{info.height})\n"
        f"{E.CROP.html()} Кадрирование: <b>{fit_label}</b>\n"
        f"{E.SHAPES.html()} Режим швов: <b>{seam_label}</b>\n"
        f"{E.BRIGHTNESS.html()} Чёткость 100×100: <b>{sharp_label}</b>"
        f"{title_row}"
        f"</blockquote>"
        f"{warn}\n"
        f"{E.TOGGLES.html()} Выбери шаблон, введи свой размер (<code>3x3</code>, <code>4x4</code>…) "
        f"или жми <b>Собрать пазл</b>."
    )


def puzzle_custom_grid_prompt() -> str:
    return (
        f"{E.KEYBOARD.html()} <b>Введи свой размер сетки</b>\n\n"
        f"<blockquote>"
        f"{E.GRID.html()} Формат: <code>ШxВ</code> (ширина × высота)\n"
        f"{E.SPARKLES.html()} Примеры: <code>3x3</code>, <code>4x4</code>, <code>6x3</code>, <code>5x4</code>, <code>8x5</code>\n"
        f"{E.INFO.html()} Лимит Telegram: от <b>2</b> до <b>100</b> эмодзи (до 12 по стороне)"
        f"</blockquote>"
    )


def puzzle_done_caption(pack: PackRecord, cols: int, rows: int) -> str:
    return (
        f"{E.CONFETTI.html()} <b>Бесшовный пазл готов!</b>\n\n"
        f"<blockquote>"
        f"{E.PUZZLE.html()} Сетка: <b>{cols}×{rows}</b> ({pack.items_count} эмодзи)\n"
        f"{E.LINK_SPARKLE.html()} Пак: <b>{html.escape(pack.title)}</b>\n"
        f"{E.IDEA.html()} Нажми прямо на картинку выше, чтобы сразу добавить эмодзи-пак, "
        f"или скопируй сообщение и вставь в любой чат/канал!"
        f"</blockquote>"
    )


def emoji_studio_caption(
    *,
    target_title: str | None,
    queued_count: int,
    fit_mode: FitMode,
    needs_repainting: bool,
    sharpen: bool,
    fallback_emoji: str,
    custom_title: str | None,
    is_existing_pack: bool,
) -> str:
    pack_label = html.escape(target_title or custom_title or "Новый эмодзи-пак (автоназвание)")
    fit_label = "Вписать (сохранить пропорции)" if fit_mode == "fit" else "Заполнить квадрат (Crop)"
    adapt_label = "Вкл (адаптивный цвет)" if needs_repainting else "Выкл (оригинальные цвета)"
    sharp_label = "Вкл (HD)" if sharpen else "Выкл"
    repaint_row = (
        ""
        if is_existing_pack
        else f"\n{E.PIPETTE.html()} Адаптивный цвет: <b>{adapt_label}</b>"
    )
    return (
        f"{E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи (100×100 px)</b>\n\n"
        f"<blockquote>"
        f"{E.FOLDER.html()} Пак: <b>{pack_label}</b>\n"
        f"{E.CARDS_STACK.html()} Загружено в очередь: <b>{queued_count}</b> шт.\n"
        f"{E.CROP.html()} Кадрирование: <b>{fit_label}</b>\n"
        f"{E.BRIGHTNESS.html()} Чёткость 100×100: <b>{sharp_label}</b>"
        f"{repaint_row}\n"
        f"{E.TAG.html()} Символ-тег: <b>{html.escape(fallback_emoji)}</b>"
        f"</blockquote>\n"
        f"{E.UPLOAD.html()} Отправляй PNG-файлы, фото или стикеры (можно пачкой), "
        f"а затем нажми <b>Опубликовать</b>."
    )


def emoji_done_caption(pack: PackRecord, new_emoji_ids: list[str], fallback_emoji: str, created_new: bool) -> str:
    action = "Эмодзи-пак создан!" if created_new else "Эмодзи добавлены в пак!"
    preview_icons = "".join(
        f'<tg-emoji emoji-id="{eid}">{html.escape(fallback_emoji)}</tg-emoji>'
        for eid in new_emoji_ids[:24]
    )
    return (
        f"{E.CONFETTI.html()} <b>{action}</b>\n\n"
        f"<blockquote>"
        f"{E.SMILE_SPARKLE.html()} Пак: <b>{html.escape(pack.title)}</b>\n"
        f"{E.CARDS_STACK.html()} Всего в паке: <b>{pack.items_count}</b> / 200\n"
        f"{E.SPARKLES.html()} Новые: {preview_icons}"
        f"</blockquote>"
    )


def sticker_studio_caption(
    *,
    target_title: str | None,
    queued_count: int,
    outline_px: int,
    rounded: bool,
    shadow: bool,
    square_fit: bool,
    fallback_emoji: str,
    custom_title: str | None,
) -> str:
    pack_label = html.escape(target_title or custom_title or "Новый стикерпак (автоназвание)")
    outline_label = "Выкл (оригинал)" if outline_px == 0 else f"Белая {outline_px}px"
    return (
        f"{E.STICKER.html()} <b>Студия Стикерпаков (512 px · Lossless)</b>\n\n"
        f"<blockquote>"
        f"{E.FOLDER.html()} Пак: <b>{pack_label}</b>\n"
        f"{E.CARDS_STACK.html()} Загружено в очередь: <b>{queued_count}</b> шт.\n"
        f"{E.PEN.html()} Белая обводка: <b>{outline_label}</b>\n"
        f"{E.SQUARE.html()} Скругление углов: <b>{'Вкл' if rounded else 'Выкл'}</b>\n"
        f"{E.DROP.html()} Мягкая тень: <b>{'Вкл' if shadow else 'Выкл'}</b>\n"
        f"{E.FULLSCREEN.html()} Квадрат 512×512: <b>{'Вкл' if square_fit else 'По пропорциям'}</b>\n"
        f"{E.TAG.html()} Эмодзи-тег: <b>{html.escape(fallback_emoji)}</b>"
        f"</blockquote>\n"
        f"{E.UPLOAD.html()} Отправляй PNG-файлы, фото или стикеры (можно пачкой), "
        f"а затем нажми <b>Опубликовать</b>."
    )


def sticker_done_caption(pack: PackRecord, added_count: int, created_new: bool) -> str:
    action = "Стикерпак создан!" if created_new else "Стикеры добавлены в пак!"
    return (
        f"{E.CONFETTI.html()} <b>{action}</b>\n\n"
        f"<blockquote>"
        f"{E.STICKER.html()} Пак: <b>{html.escape(pack.title)}</b>\n"
        f"{E.QUALITY_FHD.html()} Добавлено: <b>+{added_count}</b> (всего <b>{pack.items_count}</b> / 120)\n"
        f"{E.SHIELD_CHECK.html()} Исходное качество и прозрачность сохранены."
        f"</blockquote>"
    )


def packs_list_caption(filter_type: str, total: int, page: int, total_pages: int) -> str:
    titles = {
        "all": f"{E.CARDS_STACK.html()} <b>Мои паки и пазлы</b>",
        "puzzle": f"{E.PUZZLE.html()} <b>Мои бесшовные пазлы</b>",
        "emoji": f"{E.SMILE_SPARKLE.html()} <b>Мои эмодзи-паки</b>",
        "sticker": f"{E.STICKER.html()} <b>Мои стикерпаки</b>",
    }
    header = titles.get(filter_type, titles["all"])
    if total == 0:
        return (
            f"{header}\n\n"
            f"<blockquote>"
            f"{E.FOLDER.html()} Здесь пока пусто.\n"
            f"{E.SPARKLES.html()} Создай свой первый пазл, эмодзи-пак или стикерпак из главного меню!"
            f"</blockquote>"
        )
    return (
        f"{header}\n\n"
        f"<blockquote>"
        f"{E.LIST.html()} Найдено: <b>{total}</b> · Страница <b>{page + 1}/{total_pages}</b>\n"
        f"{E.EYE.html()} Нажми на любой пак, чтобы открыть, переотправить пазл, пополнить или удалить."
        f"</blockquote>"
    )


def pack_detail_caption(pack: PackRecord) -> str:
    if pack.pack_type == "puzzle":
        badge = f"{E.PUZZLE.html()} <b>Бесшовный пазл {pack.grid_label}</b>"
        unit = "тайлов-эмодзи"
    elif pack.pack_type == "emoji":
        badge = f"{E.SMILE_SPARKLE.html()} <b>Премиум эмодзи-пак</b>"
        unit = "эмодзи"
    else:
        badge = f"{E.STICKER.html()} <b>Стикерпак 512 px</b>"
        unit = "стикеров"

    date_short = pack.created_at[:10]
    return (
        f"{badge}\n\n"
        f"<blockquote>"
        f"{E.PENCIL.html()} Название: <b>{html.escape(pack.title)}</b>\n"
        f"{E.CARDS_STACK.html()} Элементов: <b>{pack.items_count}</b> {unit}\n"
        f"{E.LINK.html()} Короткое имя: <code>{html.escape(pack.short_name)}</code>\n"
        f"{E.CALENDAR.html()} Создан: <b>{html.escape(date_short)}</b>"
        f"</blockquote>"
    )


def settings_caption(user: UserProfile) -> str:
    effect = EFFECTS.get(user.effect_key) or EFFECTS["fire"]
    fit_lbl = "Пропорции (Fit)" if user.default_puzzle_fit == "fit" else "Заполнить (Cover)"
    seam_lbl = "Бесшовный (0px)" if user.default_puzzle_seam == "seamless" else "Для текста (3px)"
    return (
        f"{E.SETTINGS_IOS.html()} <b>Настройки студии</b>\n\n"
        f"<blockquote>"
        f"{E.BOLT.html()} Эффект сообщений: <b>{html.escape(effect.title)}</b>\n"
        f"{E.SPARKLES.html()} Анимации прогресса: <b>{'Вкл' if user.animations_enabled else 'Выкл'}</b>\n"
        f"{E.QUALITY_HD.html()} Усиление чёткости 100×100: <b>{'Вкл' if user.sharpen_enabled else 'Выкл'}</b>\n"
        f"{E.CROP.html()} Пазл по умолчанию: <b>{fit_lbl}</b>\n"
        f"{E.SHAPES.html()} Швы по умолчанию: <b>{seam_lbl}</b>"
        f"</blockquote>\n"
        f"{E.SLIDERS.html()} Нажимай на кнопки ниже, чтобы моментально менять параметры:"
    )


def info_caption(brand_name: str) -> str:
    safe_brand = html.escape(brand_name)
    return (
        f"{E.INFO.html()} <b>О студии {safe_brand}</b>\n\n"
        f"<blockquote>"
        f"{E.PUZZLE.html()} <b>Бесшовные пазлы</b> — нарезаем любую картинку на сетку "
        f"от <code>2×2</code> до <code>10×10</code> (или твой формат <code>ШxВ</code>) "
        f"с алгоритмом анти-швов <i>edge-smearing</i>.\n"
        f"{E.SMILE_SPARKLE.html()} <b>Премиум эмодзи</b> — точный формат <code>100×100 px</code>, "
        f"сохранение прозрачности и поддержка адаптивного цвета.\n"
        f"{E.STICKER.html()} <b>Стикерпаки</b> — lossless <code>512 px</code> без потери качества, "
        f"белая контурная обводка, скругление и мягкая тень."
        f"</blockquote>\n\n"
        f"<blockquote expandable>"
        f"{E.IDEA.html()} <b>Советы для максимального качества:</b>\n"
        f"• Отправляй исходники <b>файлом (PNG / WebP)</b>, чтобы Telegram не сжимал картинку в JPEG.\n"
        f"• Для отправки кастомных эмодзи и пазлов в чаты/каналы нужен <b>Telegram Premium</b>, "
        f"но видеть их будут абсолютно все пользователи!\n"
        f"• Чтобы пазл идеально помещался на любом экране смартфона, рекомендуем ширину до <b>6–8</b> эмодзи.\n"
        f"• Прозрачный фон сохраняется во всех трёх режимах автоматически."
        f"</blockquote>"
    )
