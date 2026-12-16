/** Telegram Bot API 9.4/9.5 keyboards with custom emoji icons, colors, and safe non-Premium fallback. */

import { E, EFFECTS, fallbackForEmojiId, type PremiumEmoji } from "./emojis.ts";
import { BANNER_STYLE_ORDER, BANNER_STYLES, type BannerStyleKey } from "./text_banner.ts";
import {
  packGridLabel,
  packUrl,
  type ButtonStyle,
  type ChannelCheckStatus,
  type FitMode,
  type InlineKeyboardButton,
  type InlineKeyboardMarkup,
  type PackRecord,
  type RequiredChannel,
  type SeamMode,
  type UserProfile,
} from "./types.ts";

export function btn(
  text: string,
  opts: {
    callbackData?: string;
    url?: string;
    switchInlineQuery?: string;
    switchInlineQueryCurrentChat?: string;
    icon?: PremiumEmoji;
    style?: ButtonStyle;
  } = {},
): InlineKeyboardButton {
  const button: InlineKeyboardButton = { text };
  if (opts.callbackData !== undefined) button.callback_data = opts.callbackData;
  if (opts.url !== undefined) button.url = opts.url;
  if (opts.switchInlineQuery !== undefined) button.switch_inline_query = opts.switchInlineQuery;
  if (opts.switchInlineQueryCurrentChat !== undefined) {
    button.switch_inline_query_current_chat = opts.switchInlineQueryCurrentChat;
  }
  if (opts.icon !== undefined) button.icon_custom_emoji_id = opts.icon.id;
  if (opts.style !== undefined) button.style = opts.style;
  return button;
}

/** Strip Bot API 9.4 icon_custom_emoji_id & style if Telegram rejects them (e.g. non-Premium owner). */
export function stripKeyboardExtras(markup: InlineKeyboardMarkup): InlineKeyboardMarkup {
  return {
    inline_keyboard: markup.inline_keyboard.map((row) =>
      row.map((button) => {
        const prefix = fallbackForEmojiId(button.icon_custom_emoji_id);
        const text = prefix ? `${prefix} ${button.text}` : button.text;
        const clean: InlineKeyboardButton = { text };
        if (button.callback_data !== undefined) clean.callback_data = button.callback_data;
        if (button.url !== undefined) clean.url = button.url;
        if (button.switch_inline_query !== undefined) {
          clean.switch_inline_query = button.switch_inline_query;
        }
        if (button.switch_inline_query_current_chat !== undefined) {
          clean.switch_inline_query_current_chat = button.switch_inline_query_current_chat;
        }
        return clean;
      }),
    ),
  };
}

export function mainMenuKb(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        btn("Сделать пазл", { callbackData: "mode:puzzle", icon: E.PUZZLE, style: "primary" }),
        btn("Текст-баннер", { callbackData: "mode:banner", icon: E.TEXT_SPARKLE, style: "primary" }),
      ],
      [
        btn("Эмодзи-пак", { callbackData: "mode:emoji", icon: E.SMILE_SPARKLE }),
        btn("Стикерпак", { callbackData: "mode:sticker", icon: E.STICKER }),
      ],
      [btn("Мои паки и пазлы", { callbackData: "packs:all:0", icon: E.CARDS_STACK })],
      [
        btn("Настройки", { callbackData: "nav:settings", icon: E.SETTINGS }),
        btn("Информация", { callbackData: "nav:info", icon: E.INFO }),
      ],
    ],
  };
}

export function groupRedirectKb(botUsername?: string | null): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      btn("Мои паки", {
        switchInlineQueryCurrentChat: "",
        icon: E.SHARE,
        style: "primary",
      }),
      btn("Стикеры", {
        switchInlineQueryCurrentChat: "стикеры",
        icon: E.STICKER,
      }),
    ],
  ];
  if (botUsername) {
    rows.push([
      btn("Открыть студию в ЛС", {
        url: `https://t.me/${botUsername.replace(/^@/, "")}`,
        icon: E.TELEGRAM,
        style: "success",
      }),
    ]);
  }
  return { inline_keyboard: rows };
}

export function backToMenuKb(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[btn("В меню", { callbackData: "nav:home", icon: E.BACK })]],
  };
}

export function quickImageKb(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [btn("Бесшовный пазл", { callbackData: "quick:puzzle", icon: E.PUZZLE, style: "primary" })],
      [
        btn("Эмодзи-пак", { callbackData: "quick:emoji", icon: E.SMILE_SPARKLE }),
        btn("В стикерпак", { callbackData: "quick:sticker", icon: E.STICKER }),
      ],
      [btn("Отмена", { callbackData: "nav:home", icon: E.CROSS, style: "danger" })],
    ],
  };
}

export function quickAlbumKb(count: number, token?: string, puzzle = true, tgs = false): InlineKeyboardMarkup {
  const action = (name: string) => "quick:" + name + (token ? ":" + token : "");
  const rows: InlineKeyboardMarkup["inline_keyboard"] = [];
  if (token) {
    rows.push([btn(tgs ? "Собрать эмодзи" : "Собрать эмодзи · 100×100", { callbackData: action("fast_emoji"), style: "success" })]);
    if (count <= 120) rows.push([btn("Собрать стикеры · 512 px", { callbackData: action("fast_sticker"), style: "success" })]);
  }
  rows.push([
    btn("Настроить эмодзи", { callbackData: action("album_emoji"), icon: E.SMILE_SPARKLE }),
    btn("Настроить стикеры", { callbackData: action("album_sticker"), icon: E.STICKER }),
  ]);
  if (token) rows.push([
    btn("Назвать эмодзи-пак", { callbackData: action("name_emoji"), icon: E.PENCIL }),
    btn("Назвать стикерпак", { callbackData: action("name_sticker"), icon: E.PENCIL }),
  ]);
  if (puzzle) rows.push([btn("Пазл из первого файла", { callbackData: action("puzzle"), icon: E.PUZZLE })]);
  rows.push([btn("Отмена", { callbackData: "nav:home", icon: E.CROSS, style: "danger" })]);
  return { inline_keyboard: rows };
}

export function puzzleConfigKb(params: {
  cols: number;
  rows: number;
  recCols: number;
  recRows: number;
  fitMode: FitMode;
  seamMode: SeamMode;
  sharpen: boolean;
}): InlineKeyboardMarkup {
  const { cols, rows, recCols, recRows, fitMode, seamMode, sharpen } = params;
  const presetBtn = (c: number, r: number, label?: string): InlineKeyboardButton => {
    const active = cols === c && rows === r;
    return btn(label ?? `${c}×${r}`, {
      callbackData: `pzl:grid:${c}:${r}`,
      icon: active ? E.CHECK : E.GRID,
      style: active ? "primary" : undefined,
    });
  };

  const autoActive = cols === recCols && rows === recRows;
  const fitTxt = fitMode === "fit" ? "Fit (целиком)" : "Crop (во всю)";
  const seamTxt =
    seamMode === "ios_fix"
      ? "Швы: iPhone/iOS"
      : seamMode === "seamless"
        ? "Швы: ПК/Android"
        : "Швы: Текст 3px";
  const sharpTxt = sharpen ? "Чёткость: Вкл" : "Чёткость: Выкл";

  return {
    inline_keyboard: [
      [
        btn(`Собрать пазл ${cols}×${rows} (${cols * rows})`, {
          callbackData: "pzl:build",
          icon: E.BOLT,
          style: "success",
        }),
      ],
      [
        btn(`Авто ${recCols}×${recRows}`, {
          callbackData: `pzl:grid:${recCols}:${recRows}`,
          icon: E.QUALITY_AUTO,
          style: autoActive ? "primary" : undefined,
        }),
        btn("Свой размер", { callbackData: "pzl:custom", icon: E.KEYBOARD }),
      ],
      [presetBtn(2, 2), presetBtn(3, 3), presetBtn(4, 4), presetBtn(5, 5)],
      [presetBtn(3, 1), presetBtn(4, 1), presetBtn(3, 2), presetBtn(4, 2)],
      [presetBtn(3, 4), presetBtn(4, 3), presetBtn(3, 5), presetBtn(5, 3)],
      [
        btn(fitTxt, { callbackData: "pzl:toggle:fit", icon: E.CROP }),
        btn(seamTxt, { callbackData: "pzl:toggle:seam", icon: E.SHAPES }),
      ],
      [
        btn(sharpTxt, { callbackData: "pzl:toggle:sharpen", icon: E.BRIGHTNESS }),
        btn("Название", { callbackData: "pzl:title", icon: E.PENCIL }),
      ],
      [
        btn("Другое фото", { callbackData: "mode:puzzle", icon: E.ADD_PHOTO }),
        btn("В меню", { callbackData: "nav:home", icon: E.BACK }),
      ],
    ],
  };
}

export function puzzleDoneKb(pack: PackRecord): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        btn(`Добавить пак (${pack.items_count})`, {
          url: packUrl(pack),
          icon: E.ADD_MORE,
          style: "primary",
        }),
      ],
      [
        btn("Поделиться паком", {
          switchInlineQuery: pack.title.slice(0, 24),
          icon: E.SHARE,
          style: "success",
        }),
      ],
      [
        btn("Другая сетка", { callbackData: "pzl:reslice", icon: E.REPEAT }),
        btn("HTML-код", { callbackData: `pack:code:${pack.id}`, icon: E.CODE }),
      ],
      [
        btn("Удалить пак", { callbackData: `pack:delask:${pack.id}`, icon: E.TRASH, style: "danger" }),
        btn("В меню", { callbackData: "nav:home", icon: E.HOME }),
      ],
    ],
  };
}

export function packChooserKb(mode: "emoji" | "sticker", packs: PackRecord[]): InlineKeyboardMarkup {
  const prefix = mode === "emoji" ? "emj" : "stk";
  const createLabel = mode === "emoji" ? "Создать новый эмодзи-пак" : "Создать новый стикерпак";
  const rows: InlineKeyboardButton[][] = [
    [btn(createLabel, { callbackData: `${prefix}:new`, icon: E.FOLDER_NEW, style: "primary" })],
  ];
  for (const p of packs.slice(0, 8)) {
    const shortTitle = p.title.length <= 24 ? p.title : `${p.title.slice(0, 23)}…`;
    const meta = p.needs_repainting ? `ч/б · ${p.items_count}` : `${p.items_count}`;
    rows.push([
      btn(`${shortTitle} (${meta})`, {
        callbackData: `${prefix}:use:${p.id}`,
        icon: mode === "emoji" ? E.SMILE_SPARKLE : E.STICKER,
      }),
    ]);
  }
  rows.push([btn("В меню", { callbackData: "nav:home", icon: E.BACK })]);
  return { inline_keyboard: rows };
}

export function emojiStudioKb(params: {
  queuedCount: number;
  fitMode: FitMode;
  needsRepainting: boolean;
  sharpen: boolean;
  isExistingPack: boolean;
}): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [];
  if (params.queuedCount > 0) {
    rows.push([
      btn(`Опубликовать (${params.queuedCount})`, {
        callbackData: "emj:publish",
        icon: E.CHECK,
        style: "success",
      }),
    ]);
  }

  rows.push([
    btn(params.fitMode === "fit" ? "Режим: Fit" : "Режим: Crop", {
      callbackData: "emj:toggle:fit",
      icon: E.CROP,
    }),
    btn(params.sharpen ? "Чёткость: Вкл" : "Чёткость: Выкл", {
      callbackData: "emj:toggle:sharpen",
      icon: E.BRIGHTNESS,
    }),
  ]);

  if (!params.isExistingPack) {
    rows.push([
      btn("Название", { callbackData: "emj:title", icon: E.PENCIL }),
      btn("Тег-эмодзи", { callbackData: "emj:tag", icon: E.EDIT_EMOJI }),
    ]);
    rows.push([
      btn(
        params.needsRepainting
          ? "Монохром-маска (ч/б): Вкл"
          : "Монохром-маска (ч/б): Выкл",
        {
          callbackData: "emj:toggle:repaint",
          icon: E.PIPETTE,
          style: params.needsRepainting ? "danger" : undefined,
        },
      ),
    ]);
  } else {
    rows.push([btn("Тег-эмодзи", { callbackData: "emj:tag", icon: E.EDIT_EMOJI })]);
  }

  const footer: InlineKeyboardButton[] = [];
  if (params.queuedCount > 0) {
    footer.push(btn("Очистить", { callbackData: "emj:clear", icon: E.TRASH, style: "danger" }));
  }
  footer.push(btn("В меню", { callbackData: "nav:home", icon: E.BACK }));
  rows.push(footer);
  return { inline_keyboard: rows };
}

export function emojiDoneKb(pack: PackRecord): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [btn("Открыть эмодзи-пак", { url: packUrl(pack), icon: E.LINK_SPARKLE, style: "primary" })],
      [
        btn("Поделиться паком", {
          switchInlineQuery: pack.title.slice(0, 24),
          icon: E.SHARE,
        }),
      ],
      [
        btn("Добавить ещё", { callbackData: `emj:use:${pack.id}`, icon: E.ADD_MORE, style: "success" }),
        btn("Мои паки", { callbackData: "packs:emoji:0", icon: E.CARDS_STACK }),
      ],
      [btn("Переименовать", { callbackData: `pack:rename:${pack.id}` }),
       btn("Статистика", { callbackData: `pack:stats:${pack.id}` })],
      [btn("В меню", { callbackData: "nav:home", icon: E.HOME })],
    ],
  };
}

export function stickerStudioKb(params: {
  queuedCount: number;
  outlinePx: number;
  rounded: boolean;
  shadow: boolean;
  squareFit: boolean;
  isExistingPack: boolean;
}): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [];
  if (params.queuedCount > 0) {
    rows.push([
      btn(`Опубликовать (${params.queuedCount})`, {
        callbackData: "stk:publish",
        icon: E.CHECK,
        style: "success",
      }),
    ]);
  }

  const outlineLbl = params.outlinePx === 0 ? "Обводка: Выкл" : `Обводка: ${params.outlinePx}px`;
  rows.push([
    btn(outlineLbl, { callbackData: "stk:toggle:outline", icon: E.PEN }),
    btn(params.rounded ? "Скругление: Вкл" : "Скругление: Выкл", {
      callbackData: "stk:toggle:rounded",
      icon: E.SQUARE,
    }),
  ]);
  rows.push([
    btn(params.shadow ? "Тень: Вкл" : "Тень: Выкл", {
      callbackData: "stk:toggle:shadow",
      icon: E.DROP,
    }),
    btn(params.squareFit ? "Квадрат 512" : "Пропорции 512", {
      callbackData: "stk:toggle:square",
      icon: E.FULLSCREEN,
    }),
  ]);

  const metaRow: InlineKeyboardButton[] = [];
  if (!params.isExistingPack) {
    metaRow.push(btn("Название", { callbackData: "stk:title", icon: E.PENCIL }));
  }
  metaRow.push(btn("Тег-эмодзи", { callbackData: "stk:tag", icon: E.EDIT_EMOJI }));
  rows.push(metaRow);

  const footer: InlineKeyboardButton[] = [];
  if (params.queuedCount > 0) {
    footer.push(btn("Очистить", { callbackData: "stk:clear", icon: E.TRASH, style: "danger" }));
  }
  footer.push(btn("В меню", { callbackData: "nav:home", icon: E.BACK }));
  rows.push(footer);
  return { inline_keyboard: rows };
}

export function stickerDoneKb(pack: PackRecord): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [btn("Открыть стикерпак", { url: packUrl(pack), icon: E.LINK_SPARKLE, style: "primary" })],
      [
        btn("Стикеры в чат", {
          switchInlineQuery: `стикеры ${pack.id}`,
          icon: E.SHARE,
          style: "success",
        }),
      ],
      [
        btn("Добавить ещё", { callbackData: `stk:use:${pack.id}`, icon: E.ADD_MORE, style: "success" }),
        btn("Мои паки", { callbackData: "packs:sticker:0", icon: E.CARDS_STACK }),
      ],
      [btn("Переименовать", { callbackData: `pack:rename:${pack.id}` }),
       btn("Статистика", { callbackData: `pack:stats:${pack.id}` })],
      [btn("В меню", { callbackData: "nav:home", icon: E.HOME })],
    ],
  };
}

export function packsListKb(
  packs: PackRecord[],
  filterType: string,
  page: number,
  totalPages: number,
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      btn("Все", {
        callbackData: "packs:all:0",
        icon: E.LIST,
        style: filterType === "all" ? "primary" : undefined,
      }),
      btn("Пазлы", {
        callbackData: "packs:puzzle:0",
        icon: E.PUZZLE,
        style: filterType === "puzzle" ? "primary" : undefined,
      }),
    ],
    [
      btn("Эмодзи", {
        callbackData: "packs:emoji:0",
        icon: E.SMILE_SPARKLE,
        style: filterType === "emoji" ? "primary" : undefined,
      }),
      btn("Стикеры", {
        callbackData: "packs:sticker:0",
        icon: E.STICKER,
        style: filterType === "sticker" ? "primary" : undefined,
      }),
    ],
  ];

  for (const p of packs) {
    const icon =
      p.pack_type === "puzzle" ? E.PUZZLE : p.pack_type === "emoji" ? E.SMILE_SPARKLE : E.STICKER;
    const gridLbl = packGridLabel(p);
    const suffix = p.pack_type === "puzzle" && gridLbl ? ` · ${gridLbl}` : ` (${p.items_count})`;
    const title = p.title.length <= 26 ? p.title : `${p.title.slice(0, 25)}…`;
    rows.push([
      btn(`${title}${suffix}`, {
        callbackData: `pack:view:${p.id}:${filterType}:${page}`,
        icon,
      }),
    ]);
  }

  if (totalPages > 1) {
    const navRow: InlineKeyboardButton[] = [];
    if (page > 0) {
      navRow.push(btn("Назад", { callbackData: `packs:${filterType}:${page - 1}`, icon: E.BACK }));
    }
    if (page + 1 < totalPages) {
      navRow.push(btn("Дальше", { callbackData: `packs:${filterType}:${page + 1}`, icon: E.SEND }));
    }
    if (navRow.length > 0) rows.push(navRow);
  }

  rows.push([btn("В меню", { callbackData: "nav:home", icon: E.HOME })]);
  return { inline_keyboard: rows };
}

export function packDetailKb(
  pack: PackRecord,
  backFilter = "all",
  backPage = 0,
): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [btn("Открыть в Telegram", { url: packUrl(pack), icon: E.TELEGRAM, style: "primary" })],
  ];
  if (pack.pack_type === "puzzle") {
    rows.push([
      btn("Отправить пазл", {
        callbackData: `pack:sendpuzzle:${pack.id}`,
        icon: E.PUZZLE,
        style: "success",
      }),
      btn("Поделиться", {
        switchInlineQuery: pack.title.slice(0, 24),
        icon: E.SHARE,
      }),
    ]);
    rows.push([
      btn("HTML-код", { callbackData: `pack:code:${pack.id}`, icon: E.CODE }),
      btn("Обложка пака", { callbackData: `pack:thumb:${pack.id}`, icon: E.PHOTO }),
    ]);
  } else if (pack.pack_type === "emoji") {
    rows.push([
      btn("Добавить ещё", {
        callbackData: `emj:use:${pack.id}`,
        icon: E.ADD_MORE,
        style: "success",
      }),
      btn("Редактор пака", {
        callbackData: `pack:edit:${pack.id}:0`,
        icon: E.SLIDERS,
        style: "primary",
      }),
    ]);
    rows.push([
      btn("Обложка пака", { callbackData: `pack:thumb:${pack.id}`, icon: E.PHOTO }),
      btn("Переименовать", { callbackData: `pack:rename:${pack.id}`, icon: E.EDIT }),
    ]);
    rows.push([
      btn("Поделиться", {
        switchInlineQuery: pack.title.slice(0, 24),
        icon: E.SHARE,
      }),
      btn("Удалить", { callbackData: `pack:delask:${pack.id}`, icon: E.TRASH, style: "danger" }),
    ]);
  } else {
    rows.push([
      btn("Стикеры в чат", {
        switchInlineQuery: `стикеры ${pack.id}`,
        icon: E.SHARE,
        style: "success",
      }),
    ]);
    rows.push([
      btn("Добавить ещё", {
        callbackData: `stk:use:${pack.id}`,
        icon: E.ADD_MORE,
      }),
      btn("Редактор пака", {
        callbackData: `pack:edit:${pack.id}:0`,
        icon: E.SLIDERS,
        style: "primary",
      }),
    ]);
    rows.push([
      btn("Обложка пака", { callbackData: `pack:thumb:${pack.id}`, icon: E.PHOTO }),
      btn("Переименовать", { callbackData: `pack:rename:${pack.id}`, icon: E.EDIT }),
    ]);
  }

  if (pack.pack_type === "puzzle") {
    rows.push([
      btn("Переименовать", { callbackData: `pack:rename:${pack.id}`, icon: E.EDIT }),
      btn("Удалить", { callbackData: `pack:delask:${pack.id}`, icon: E.TRASH, style: "danger" }),
    ]);
  } else if (pack.pack_type === "sticker") {
    rows.push([
      btn("Удалить пак", { callbackData: `pack:delask:${pack.id}`, icon: E.TRASH, style: "danger" }),
    ]);
  }

  if (pack.pack_type === "emoji") {
    rows.push([btn("Заменить все эмодзи", { callbackData: `pack:replace:${pack.id}`, icon: E.EDIT })]);
  }
  rows.push([btn("Статистика и ссылка", { callbackData: `pack:stats:${pack.id}`, icon: E.STATS })]);
  rows.push([btn("К списку", { callbackData: `packs:${backFilter}:${backPage}`, icon: E.BACK })]);
  return { inline_keyboard: rows };
}

export function packEditorKb(params: {
  pack: PackRecord;
  items: Array<{ index: number; emoji: string }>;
  page: number;
  totalPages: number;
}): InlineKeyboardMarkup {
  const { pack, items, page, totalPages } = params;
  const rows: InlineKeyboardButton[][] = [];

  for (let i = 0; i < items.length; i += 2) {
    const pair = items.slice(i, i + 2).map((item) =>
      btn(`#${item.index + 1} ${item.emoji || "⭐"}`, {
        callbackData: `pack:item:${pack.id}:${item.index}:${page}`,
      }),
    );
    rows.push(pair);
  }

  if (totalPages > 1) {
    const navRow: InlineKeyboardButton[] = [];
    if (page > 0) {
      navRow.push(
        btn("Назад", { callbackData: `pack:edit:${pack.id}:${page - 1}`, icon: E.BACK }),
      );
    }
    if (page + 1 < totalPages) {
      navRow.push(
        btn("Дальше", { callbackData: `pack:edit:${pack.id}:${page + 1}`, icon: E.SEND }),
      );
    }
    if (navRow.length > 0) rows.push(navRow);
  }

  rows.push([
    btn("Обложка пака", { callbackData: `pack:thumb:${pack.id}`, icon: E.PHOTO }),
    btn("К паку", { callbackData: `pack:view:${pack.id}:all:0`, icon: E.BACK }),
  ]);
  return { inline_keyboard: rows };
}

export function packItemDetailKb(params: {
  packId: number;
  index: number;
  total: number;
  page: number;
  isSticker: boolean;
}): InlineKeyboardMarkup {
  const { packId, index, total, page, isSticker } = params;
  const rows: InlineKeyboardButton[][] = [];

  if (total > 1) {
    const moveRow: InlineKeyboardButton[] = [];
    if (index > 0) {
      moveRow.push(
        btn("В начало #1", {
          callbackData: `pack:itemmove:${packId}:${index}:0:${page}`,
          icon: E.UPLOAD,
        }),
      );
      moveRow.push(
        btn("← Выше", {
          callbackData: `pack:itemmove:${packId}:${index}:${index - 1}:${page}`,
        }),
      );
    }
    if (index < total - 1) {
      moveRow.push(
        btn("Ниже →", {
          callbackData: `pack:itemmove:${packId}:${index}:${index + 1}:${page}`,
        }),
      );
    }
    if (moveRow.length > 0) rows.push(moveRow);
  }

  const actionRow: InlineKeyboardButton[] = [
    btn("Сменить тег", {
      callbackData: `pack:itemtag:${packId}:${index}:${page}`,
      icon: E.EDIT_EMOJI,
      style: "primary",
    }),
  ];
  if (isSticker) {
    actionRow.push(
      btn("Показать стикер", {
        callbackData: `pack:itemshow:${packId}:${index}:${page}`,
        icon: E.EYE,
      }),
    );
  } else {
    actionRow.push(
      btn("На обложку", {
        callbackData: `pack:itemthumb:${packId}:${index}:${page}`,
        icon: E.PHOTO,
      }),
    );
  }
  rows.push(actionRow);

  if (total > 1) {
    rows.push([
      btn("Удалить элемент", {
        callbackData: `pack:itemdel:${packId}:${index}:${page}`,
        icon: E.TRASH,
        style: "danger",
      }),
    ]);
  } else {
    rows.push([
      btn("Удалить весь пак", {
        callbackData: `pack:delask:${packId}`,
        icon: E.TRASH,
        style: "danger",
      }),
    ]);
  }

  rows.push([
    btn("К редактору", {
      callbackData: `pack:edit:${packId}:${page}`,
      icon: E.BACK,
    }),
  ]);
  return { inline_keyboard: rows };
}

export function packThumbPromptKb(packId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        btn("Сбросить обложку", {
          callbackData: `pack:thumbclear:${packId}`,
          icon: E.TRASH,
          style: "danger",
        }),
      ],
      [btn("К паку", { callbackData: `pack:view:${packId}:all:0`, icon: E.BACK })],
    ],
  };
}

export function bannerStudioKb(params: {
  style: BannerStyleKey;
  cols: number;
  rows: number;
  seamMode: SeamMode;
}): InlineKeyboardMarkup {
  const { style, cols, rows, seamMode } = params;
  const styleBtn = (key: BannerStyleKey): InlineKeyboardButton => {
    const active = style === key;
    return btn(BANNER_STYLES[key].shortLabel, {
      callbackData: `bnr:style:${key}`,
      icon: active ? E.CHECK : E.BRUSH_SPARKLE,
      style: active ? "primary" : undefined,
    });
  };
  const gridBtn = (c: number, r: number): InlineKeyboardButton => {
    const active = cols === c && rows === r;
    return btn(`${c}×${r}`, {
      callbackData: `bnr:grid:${c}:${r}`,
      icon: active ? E.CHECK : E.GRID,
      style: active ? "primary" : undefined,
    });
  };

  const seamTxt =
    seamMode === "ios_fix"
      ? "Швы: iOS"
      : seamMode === "seamless"
        ? "Швы: ПК"
        : "Швы: 3px";

  const row2Grids: InlineKeyboardButton[] = [gridBtn(4, 2), gridBtn(5, 2)];
  if (rows > 1) {
    row2Grids.push(btn(seamTxt, { callbackData: "bnr:toggle:seam", icon: E.SHAPES }));
  }

  return {
    inline_keyboard: [
      [
        btn(`Собрать баннер ${cols}×${rows} (${cols * rows})`, {
          callbackData: "bnr:build",
          icon: E.BOLT,
          style: "success",
        }),
      ],
      BANNER_STYLE_ORDER.slice(0, 3).map(styleBtn),
      BANNER_STYLE_ORDER.slice(3, 6).map(styleBtn),
      [gridBtn(3, 1), gridBtn(4, 1), gridBtn(5, 1), gridBtn(6, 1)],
      row2Grids,
      [
        btn("Другой текст", { callbackData: "bnr:text", icon: E.KEYBOARD }),
        btn("Название", { callbackData: "bnr:title", icon: E.PENCIL }),
      ],
      [btn("В меню", { callbackData: "nav:home", icon: E.BACK })],
    ],
  };
}

export function adminHomeKb(params: {
  opEnabled: boolean;
  channelsCount: number;
  hasActiveBroadcast: boolean;
}): InlineKeyboardMarkup {
  const opStatus = params.opEnabled ? `Вкл · ${params.channelsCount}` : "Выкл";
  const rows: InlineKeyboardButton[][] = [
    [
      btn(`Спонсоры / ОП (${opStatus})`, {
        callbackData: "adm:sponsors",
        icon: E.SHIELD_CHECK,
        style: "primary",
      }),
    ],
  ];
  if (params.hasActiveBroadcast) {
    rows.push([
      btn("Остановить рассылку", {
        callbackData: "adm:bcast:stop",
        icon: E.CROSS,
        style: "danger",
      }),
    ]);
  } else {
    rows.push([
      btn("Сделать рассылку", {
        callbackData: "adm:bcast:start",
        icon: E.SEND,
        style: "success",
      }),
    ]);
  }
  rows.push([
    btn("Обновить", { callbackData: "adm:home", icon: E.REPEAT }),
    btn("В меню", { callbackData: "nav:home", icon: E.HOME }),
  ]);
  return { inline_keyboard: rows };
}

export function adminSponsorsKb(params: {
  enabled: boolean;
  channels: RequiredChannel[];
  isCustom: boolean;
}): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = [
    [
      btn(params.enabled ? "ОП включена (нажми выкл)" : "ОП выключена (нажми вкл)", {
        callbackData: "adm:sp:toggle",
        icon: params.enabled ? E.CHECK : E.CROSS,
        style: params.enabled ? "success" : "danger",
      }),
    ],
    [
      btn("Добавить канал", {
        callbackData: "adm:sp:add",
        icon: E.ADD_MORE,
        style: "primary",
      }),
      btn("Проверить права", {
        callbackData: "adm:sp:check",
        icon: E.VERIFIED,
      }),
    ],
  ];

  params.channels.forEach((ch, idx) => {
    const label = ch.title.length <= 24 ? ch.title : `${ch.title.slice(0, 23)}…`;
    rows.push([
      btn(`Удалить: ${label}`, {
        callbackData: `adm:sp:del:${idx}`,
        icon: E.TRASH,
        style: "danger",
      }),
    ]);
  });

  const footer: InlineKeyboardButton[] = [];
  if (params.isCustom) {
    footer.push(btn("Сброс к дефолту", { callbackData: "adm:sp:reset", icon: E.REPEAT }));
  }
  footer.push(btn("В админку", { callbackData: "adm:home", icon: E.BACK }));
  rows.push(footer);
  return { inline_keyboard: rows };
}

export function adminBroadcastConfirmKb(hasButton: boolean): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        btn("Запустить рассылку", {
          callbackData: "adm:bcast:go",
          icon: E.BOLT,
          style: "success",
        }),
      ],
      [
        btn(hasButton ? "Изменить URL-кнопку" : "Добавить URL-кнопку", {
          callbackData: "adm:bcast:btn",
          icon: E.LINK,
          style: "primary",
        }),
      ],
      [
        btn("Отмена", {
          callbackData: "adm:home",
          icon: E.CROSS,
          style: "danger",
        }),
      ],
    ],
  };
}

export function packDeleteConfirmKb(packId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        btn("Да, удалить навсегда", {
          callbackData: `pack:delok:${packId}`,
          icon: E.TRASH,
          style: "danger",
        }),
        btn("Отмена", { callbackData: `pack:view:${packId}:all:0`, icon: E.BACK }),
      ],
    ],
  };
}

export function settingsKb(user: UserProfile): InlineKeyboardMarkup {
  const effect = EFFECTS[user.effect_key] ?? EFFECTS.fire;
  return {
    inline_keyboard: [
      [
        btn(`Эффект: ${effect.title}`, {
          callbackData: "set:effect",
          icon: E.BOLT,
          style: "primary",
        }),
      ],
      [
        btn(user.animations_enabled ? "Анимации: Вкл" : "Анимации: Выкл", {
          callbackData: "set:animations",
          icon: E.SPARKLES,
        }),
        btn(user.sharpen_enabled ? "Чёткость HD: Вкл" : "Чёткость HD: Выкл", {
          callbackData: "set:sharpen",
          icon: E.QUALITY_HD,
        }),
      ],
      [
        btn(user.default_puzzle_fit === "fit" ? "Пазл: Fit" : "Пазл: Crop", {
          callbackData: "set:pzl_fit",
          icon: E.CROP,
        }),
        btn(
          user.default_puzzle_seam === "ios_fix"
            ? "Швы: iPhone/iOS"
            : user.default_puzzle_seam === "seamless"
              ? "Швы: ПК/Android"
              : "Швы: 3px",
          {
            callbackData: "set:pzl_seam",
            icon: E.SHAPES,
          },
        ),
      ],
      [btn("В меню", { callbackData: "nav:home", icon: E.BACK })],
    ],
  };
}

export function subscriptionGateKb(statuses: ChannelCheckStatus[]): InlineKeyboardMarkup {
  const rows: InlineKeyboardButton[][] = statuses.map((item, idx) => {
    const icon = item.subscribed ? E.CHECK : idx === 0 ? E.TELEGRAM : E.STAR_TG;
    return [
      btn(item.channel.title, {
        url: item.channel.url,
        icon,
        style: item.subscribed ? undefined : "primary",
      }),
    ];
  });

  rows.push([
    btn("Проверить подписку", {
      callbackData: "sub:check",
      icon: E.VERIFIED,
      style: "success",
    }),
  ]);

  return { inline_keyboard: rows };
}
