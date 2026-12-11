"""Telegram Bot API 9.4+ Inline Keyboards with custom emoji icons & button colors.

Strict compliance with https://emoji.wivvi.net/llms.txt:
- Every button sets `icon_custom_emoji_id` from verified `E.*` catalog.
- ZERO plain Unicode emojis in `button.text` (avoids double icons).
- Uses Bot API 9.4 `style`: `"primary"` (blue), `"success"` (green), `"danger"` (red), or None.
"""

from __future__ import annotations

from typing import Literal

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup

from bot.services.image_engine import FitMode, SeamMode
from bot.services.storage import PackRecord, UserProfile
from bot.ui.effects import EFFECTS
from bot.ui.emojis import E, PremiumEmoji

ButtonStyle = Literal["primary", "success", "danger"] | None


def btn(
    text: str,
    *,
    callback_data: str | None = None,
    url: str | None = None,
    icon: PremiumEmoji | None = None,
    style: ButtonStyle = None,
) -> InlineKeyboardButton:
    """Create a Bot API 9.4 styled InlineKeyboardButton with optional custom emoji icon."""
    kwargs: dict[str, object] = {"text": text}
    if callback_data is not None:
        kwargs["callback_data"] = callback_data
    if url is not None:
        kwargs["url"] = url
    if icon is not None:
        kwargs["icon_custom_emoji_id"] = icon.id
    if style is not None:
        kwargs["style"] = style
    return InlineKeyboardButton(**kwargs)  # type: ignore[arg-type]


def main_menu_kb() -> InlineKeyboardMarkup:
    """Home screen keyboard matching the clean studio aesthetic."""
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn("Сделать пазл", callback_data="mode:puzzle", icon=E.PUZZLE, style="primary")],
            [
                btn("Премиум эмодзи", callback_data="mode:emoji", icon=E.SMILE_SPARKLE),
                btn("Стикерпак", callback_data="mode:sticker", icon=E.STICKER),
            ],
            [btn("Мои паки и пазлы", callback_data="packs:all:0", icon=E.CARDS_STACK)],
            [
                btn("Настройки", callback_data="nav:settings", icon=E.SETTINGS),
                btn("Информация", callback_data="nav:info", icon=E.INFO),
            ],
        ]
    )


def back_to_menu_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn("В меню", callback_data="nav:home", icon=E.BACK)],
        ]
    )


def quick_image_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn("Бесшовный пазл", callback_data="quick:puzzle", icon=E.PUZZLE, style="primary")],
            [
                btn("Премиум эмодзи", callback_data="quick:emoji", icon=E.SMILE_SPARKLE),
                btn("В стикерпак", callback_data="quick:sticker", icon=E.STICKER),
            ],
            [btn("Отмена", callback_data="nav:home", icon=E.CROSS, style="danger")],
        ]
    )


def puzzle_config_kb(
    *,
    cols: int,
    rows: int,
    rec_cols: int,
    rec_rows: int,
    fit_mode: FitMode,
    seam_mode: SeamMode,
    sharpen: bool,
) -> InlineKeyboardMarkup:
    """Rich interactive Puzzle Configurator keyboard with template presets + custom grid."""
    def _preset_btn(c: int, r: int, label: str | None = None) -> InlineKeyboardButton:
        active = (cols == c and rows == r)
        text = label or f"{c}×{r}"
        return btn(
            text,
            callback_data=f"pzl:grid:{c}:{r}",
            icon=E.CHECK if active else E.GRID,
            style="primary" if active else None,
        )

    auto_active = (cols == rec_cols and rows == rec_rows)
    fit_txt = "Пропорции: Fit" if fit_mode == "fit" else "Заполнить: Crop"
    seam_txt = "Швы: 0px" if seam_mode == "seamless" else "Швы: Текст 3px"
    sharp_txt = "Чёткость: Вкл" if sharpen else "Чёткость: Выкл"

    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                btn(
                    f"Собрать пазл {cols}×{rows} ({cols * rows})",
                    callback_data="pzl:build",
                    icon=E.BOLT,
                    style="success",
                )
            ],
            [
                btn(
                    f"Авто {rec_cols}×{rec_rows}",
                    callback_data=f"pzl:grid:{rec_cols}:{rec_rows}",
                    icon=E.QUALITY_AUTO,
                    style="primary" if auto_active else None,
                ),
                btn("Свой размер", callback_data="pzl:custom", icon=E.KEYBOARD),
            ],
            [
                _preset_btn(2, 2),
                _preset_btn(3, 3),
                _preset_btn(4, 4),
                _preset_btn(5, 5),
            ],
            [
                _preset_btn(3, 4),
                _preset_btn(4, 3),
                _preset_btn(3, 6),
                _preset_btn(6, 3),
            ],
            [
                _preset_btn(4, 5),
                _preset_btn(5, 3),
                _preset_btn(6, 4),
                _preset_btn(6, 6),
            ],
            [
                btn(fit_txt, callback_data="pzl:toggle:fit", icon=E.CROP),
                btn(seam_txt, callback_data="pzl:toggle:seam", icon=E.SHAPES),
            ],
            [
                btn(sharp_txt, callback_data="pzl:toggle:sharpen", icon=E.BRIGHTNESS),
                btn("Название", callback_data="pzl:title", icon=E.PENCIL),
            ],
            [
                btn("Другое фото", callback_data="mode:puzzle", icon=E.ADD_PHOTO),
                btn("В меню", callback_data="nav:home", icon=E.BACK),
            ],
        ]
    )


def puzzle_done_kb(pack: PackRecord) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                btn(
                    f"Добавить пак ({pack.items_count})",
                    url=pack.url,
                    icon=E.ADD_MORE,
                    style="primary",
                )
            ],
            [
                btn("Другая сетка", callback_data="pzl:reslice", icon=E.REPEAT),
                btn("HTML-код", callback_data=f"pack:code:{pack.id}", icon=E.CODE),
            ],
            [
                btn("Удалить пак", callback_data=f"pack:delask:{pack.id}", icon=E.TRASH, style="danger"),
                btn("В меню", callback_data="nav:home", icon=E.HOME),
            ],
        ]
    )


def pack_chooser_kb(mode: Literal["emoji", "sticker"], packs: list[PackRecord]) -> InlineKeyboardMarkup:
    """Choose whether to create a brand-new pack or append to an existing one."""
    prefix = "emj" if mode == "emoji" else "stk"
    create_label = "Создать новый эмодзи-пак" if mode == "emoji" else "Создать новый стикерпак"
    icon = E.FOLDER_NEW

    rows: list[list[InlineKeyboardButton]] = [
        [btn(create_label, callback_data=f"{prefix}:new", icon=icon, style="primary")]
    ]
    for p in packs[:8]:
        short_title = p.title if len(p.title) <= 26 else p.title[:25] + "…"
        rows.append(
            [
                btn(
                    f"{short_title} ({p.items_count})",
                    callback_data=f"{prefix}:use:{p.id}",
                    icon=E.SMILE_SPARKLE if mode == "emoji" else E.STICKER,
                )
            ]
        )
    rows.append([btn("В меню", callback_data="nav:home", icon=E.BACK)])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def emoji_studio_kb(
    *,
    queued_count: int,
    fit_mode: FitMode,
    needs_repainting: bool,
    sharpen: bool,
    is_existing_pack: bool,
) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = []
    if queued_count > 0:
        rows.append(
            [
                btn(
                    f"Опубликовать ({queued_count})",
                    callback_data="emj:publish",
                    icon=E.CHECK,
                    style="success",
                )
            ]
        )

    rows.append(
        [
            btn(
                "Вписать: Fit" if fit_mode == "fit" else "Заполнить: Crop",
                callback_data="emj:toggle:fit",
                icon=E.CROP,
            ),
            btn(
                "Чёткость: Вкл" if sharpen else "Чёткость: Выкл",
                callback_data="emj:toggle:sharpen",
                icon=E.BRIGHTNESS,
            ),
        ]
    )

    extra_row: list[InlineKeyboardButton] = []
    if not is_existing_pack:
        extra_row.append(
            btn(
                "Адаптивный: Вкл" if needs_repainting else "Адаптивный: Выкл",
                callback_data="emj:toggle:repaint",
                icon=E.PIPETTE,
            )
        )
        extra_row.append(btn("Название", callback_data="emj:title", icon=E.PENCIL))
    extra_row.append(btn("Тег-эмодзи", callback_data="emj:tag", icon=E.EDIT_EMOJI))
    # Keep <= 2 buttons per row for crisp mobile layout
    if len(extra_row) == 3:
        rows.append(extra_row[:2])
        rows.append([extra_row[2]])
    else:
        rows.append(extra_row)

    footer: list[InlineKeyboardButton] = []
    if queued_count > 0:
        footer.append(btn("Очистить", callback_data="emj:clear", icon=E.TRASH, style="danger"))
    footer.append(btn("В меню", callback_data="nav:home", icon=E.BACK))
    rows.append(footer)
    return InlineKeyboardMarkup(inline_keyboard=rows)


def emoji_done_kb(pack: PackRecord) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn("Открыть эмодзи-пак", url=pack.url, icon=E.LINK_SPARKLE, style="primary")],
            [
                btn("Добавить ещё", callback_data=f"emj:use:{pack.id}", icon=E.ADD_MORE, style="success"),
                btn("Мои паки", callback_data="packs:emoji:0", icon=E.CARDS_STACK),
            ],
            [btn("В меню", callback_data="nav:home", icon=E.HOME)],
        ]
    )


def sticker_studio_kb(
    *,
    queued_count: int,
    outline_px: int,
    rounded: bool,
    shadow: bool,
    square_fit: bool,
    is_existing_pack: bool,
) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = []
    if queued_count > 0:
        rows.append(
            [
                btn(
                    f"Опубликовать ({queued_count})",
                    callback_data="stk:publish",
                    icon=E.CHECK,
                    style="success",
                )
            ]
        )

    outline_lbl = "Обводка: Выкл" if outline_px == 0 else f"Обводка: {outline_px}px"
    rows.append(
        [
            btn(outline_lbl, callback_data="stk:toggle:outline", icon=E.PEN),
            btn(
                "Скругление: Вкл" if rounded else "Скругление: Выкл",
                callback_data="stk:toggle:rounded",
                icon=E.SQUARE,
            ),
        ]
    )
    rows.append(
        [
            btn(
                "Тень: Вкл" if shadow else "Тень: Выкл",
                callback_data="stk:toggle:shadow",
                icon=E.DROP,
            ),
            btn(
                "Квадрат 512" if square_fit else "Пропорции 512",
                callback_data="stk:toggle:square",
                icon=E.FULLSCREEN,
            ),
        ]
    )

    meta_row: list[InlineKeyboardButton] = []
    if not is_existing_pack:
        meta_row.append(btn("Название", callback_data="stk:title", icon=E.PENCIL))
    meta_row.append(btn("Тег-эмодзи", callback_data="stk:tag", icon=E.EDIT_EMOJI))
    rows.append(meta_row)

    footer: list[InlineKeyboardButton] = []
    if queued_count > 0:
        footer.append(btn("Очистить", callback_data="stk:clear", icon=E.TRASH, style="danger"))
    footer.append(btn("В меню", callback_data="nav:home", icon=E.BACK))
    rows.append(footer)
    return InlineKeyboardMarkup(inline_keyboard=rows)


def sticker_done_kb(pack: PackRecord) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn("Открыть стикерпак", url=pack.url, icon=E.LINK_SPARKLE, style="primary")],
            [
                btn("Добавить ещё", callback_data=f"stk:use:{pack.id}", icon=E.ADD_MORE, style="success"),
                btn("Мои паки", callback_data="packs:sticker:0", icon=E.CARDS_STACK),
            ],
            [btn("В меню", callback_data="nav:home", icon=E.HOME)],
        ]
    )


def packs_list_kb(
    packs: list[PackRecord],
    *,
    filter_type: str,
    page: int,
    total_pages: int,
) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = [
        [
            btn("Все", callback_data="packs:all:0", icon=E.LIST, style="primary" if filter_type == "all" else None),
            btn("Пазлы", callback_data="packs:puzzle:0", icon=E.PUZZLE, style="primary" if filter_type == "puzzle" else None),
        ],
        [
            btn("Эмодзи", callback_data="packs:emoji:0", icon=E.SMILE_SPARKLE, style="primary" if filter_type == "emoji" else None),
            btn("Стикеры", callback_data="packs:sticker:0", icon=E.STICKER, style="primary" if filter_type == "sticker" else None),
        ],
    ]

    for p in packs:
        icon = E.PUZZLE if p.pack_type == "puzzle" else (E.SMILE_SPARKLE if p.pack_type == "emoji" else E.STICKER)
        suffix = f" · {p.grid_label}" if p.pack_type == "puzzle" and p.grid_label else f" ({p.items_count})"
        max_len = 26
        title = p.title if len(p.title) <= max_len else p.title[: max_len - 1] + "…"
        rows.append([btn(f"{title}{suffix}", callback_data=f"pack:view:{p.id}:{filter_type}:{page}", icon=icon)])

    if total_pages > 1:
        nav_row: list[InlineKeyboardButton] = []
        if page > 0:
            nav_row.append(btn("Назад", callback_data=f"packs:{filter_type}:{page - 1}", icon=E.BACK))
        if page + 1 < total_pages:
            nav_row.append(btn("Дальше", callback_data=f"packs:{filter_type}:{page + 1}", icon=E.SEND))
        if nav_row:
            rows.append(nav_row)

    rows.append([btn("В меню", callback_data="nav:home", icon=E.HOME)])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def pack_detail_kb(pack: PackRecord, *, back_filter: str = "all", back_page: int = 0) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = [
        [btn("Открыть в Telegram", url=pack.url, icon=E.TELEGRAM, style="primary")]
    ]
    if pack.pack_type == "puzzle":
        rows.append(
            [
                btn("Отправить пазл в чат", callback_data=f"pack:sendpuzzle:{pack.id}", icon=E.PUZZLE, style="success"),
                btn("HTML-код", callback_data=f"pack:code:{pack.id}", icon=E.CODE),
            ]
        )
    elif pack.pack_type == "emoji":
        rows.append([btn("Добавить эмодзи", callback_data=f"emj:use:{pack.id}", icon=E.ADD_MORE, style="success")])
    else:
        rows.append([btn("Добавить стикеры", callback_data=f"stk:use:{pack.id}", icon=E.ADD_MORE, style="success")])

    rows.append(
        [
            btn("Переименовать", callback_data=f"pack:rename:{pack.id}", icon=E.EDIT),
            btn("Удалить", callback_data=f"pack:delask:{pack.id}", icon=E.TRASH, style="danger"),
        ]
    )
    rows.append([btn("К списку", callback_data=f"packs:{back_filter}:{back_page}", icon=E.BACK)])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def pack_delete_confirm_kb(pack_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                btn("Да, удалить навсегда", callback_data=f"pack:delok:{pack_id}", icon=E.TRASH, style="danger"),
                btn("Отмена", callback_data=f"pack:view:{pack_id}:all:0", icon=E.BACK),
            ]
        ]
    )


def settings_kb(user: UserProfile) -> InlineKeyboardMarkup:
    effect = EFFECTS.get(user.effect_key) or EFFECTS["fire"]
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [btn(f"Эффект: {effect.title}", callback_data="set:effect", icon=E.BOLT, style="primary")],
            [
                btn(
                    "Анимации: Вкл" if user.animations_enabled else "Анимации: Выкл",
                    callback_data="set:animations",
                    icon=E.SPARKLES,
                ),
                btn(
                    "Чёткость HD: Вкл" if user.sharpen_enabled else "Чёткость HD: Выкл",
                    callback_data="set:sharpen",
                    icon=E.QUALITY_HD,
                ),
            ],
            [
                btn(
                    "Пазл: Fit" if user.default_puzzle_fit == "fit" else "Пазл: Crop",
                    callback_data="set:pzl_fit",
                    icon=E.CROP,
                ),
                btn(
                    "Швы: 0px" if user.default_puzzle_seam == "seamless" else "Швы: 3px",
                    callback_data="set:pzl_seam",
                    icon=E.SHAPES,
                ),
            ],
            [btn("В меню", callback_data="nav:home", icon=E.BACK)],
        ]
    )
