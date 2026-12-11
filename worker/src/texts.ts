/** Clean HTML message templates decorated with verified emoji.wivvi.net premium icons. */

import { E, EFFECTS } from "./emojis.ts";
import {
  formatJoinedPretty,
  packGridLabel,
  type ChannelCheckStatus,
  type FitMode,
  type ImageInfo,
  type PackRecord,
  type SeamMode,
  type UserProfile,
} from "./types.ts";

export function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderProgressBar(current: number, total: number, width = 10): string {
  if (total <= 0) return "▱".repeat(width);
  const ratio = Math.max(0, Math.min(1, current / total));
  const filled = Math.round(ratio * width);
  return "▰".repeat(filled) + "▱".repeat(width - filled);
}

export function buildPuzzleHtml(
  emojiIds: string[],
  cols: number,
  rows: number,
  fallback = "🧩",
): string {
  const lines: string[] = [];
  let idx = 0;
  for (let r = 0; r < rows; r++) {
    const cells: string[] = [];
    for (let c = 0; c < cols; c++) {
      if (idx < emojiIds.length) {
        cells.push(`<tg-emoji emoji-id="${emojiIds[idx]}">${fallback}</tg-emoji>`);
        idx++;
      }
    }
    if (cells.length > 0) lines.push(cells.join(""));
  }
  return lines.join("\n");
}

export function buildPuzzleCopySnippet(
  emojiIds: string[],
  cols: number,
  rows: number,
  fallback = "🧩",
): string {
  return escapeHtml(buildPuzzleHtml(emojiIds, cols, rows, fallback));
}

export function mainMenuCaption(user: UserProfile, brandName: string): string {
  const safeBrand = escapeHtml(brandName);
  const joined = escapeHtml(formatJoinedPretty(user.joined_at));
  return (
    `${E.DIAMOND_SPARKLE.html()} <b>${safeBrand}</b> — студия премиум-эмодзи, стикеров и пазлов\n\n` +
    `${E.PUZZLE.html()} Режу картинки на <b>бесшовные пазлы</b>, создаю ` +
    `<b>премиум-эмодзи</b> и <b>стикерпаки</b> в исходном качестве.\n\n` +
    `<blockquote>` +
    `${E.ANVIL.html()} Пазлов собрано: <b>${user.puzzles_count}</b>\n` +
    `${E.CARDS_STACK.html()} Эмодзи создано: <b>${user.emojis_count}</b>\n` +
    `${E.STICKER.html()} Стикеров сделано: <b>${user.stickers_count}</b>\n` +
    `${E.CALENDAR.html()} В боте с: <b>${joined}</b>` +
    `</blockquote>\n` +
    `<i>${E.IDEA.html()} Совет: можешь просто кинуть PNG или фото прямо сюда — я сам предложу режим.</i>`
  );
}

export function uploadPromptCaption(
  mode: "puzzle" | "emoji" | "sticker",
  opts: { packTitle?: string | null; queued?: number } = {},
): string {
  let header: string;
  let extra: string;
  const queued = opts.queued ?? 0;

  if (mode === "puzzle") {
    header = `${E.PUZZLE.html()} <b>Скидывай картинку для бесшовного пазла:</b>`;
    extra =
      `\n${E.GRID.html()} После загрузки выберешь шаблон ` +
      `(<code>2×2</code>, <code>3×3</code>, <code>4×4</code>, <code>3×6</code>…) ` +
      `или задашь свой размер, например <code>5x3</code>.`;
  } else if (mode === "emoji") {
    const titleLine = opts.packTitle
      ? ` в пак «<b>${escapeHtml(opts.packTitle)}</b>»`
      : " для нового эмодзи-пака";
    header = `${E.SMILE_SPARKLE.html()} <b>Кидай картинки${titleLine}:</b>`;
    extra =
      `\n${E.SPARKLES.html()} Можно кидать <b>по одной</b> или <b>целым альбомом</b> — ` +
      `все сохраню в <code>100×100 px</code> с прозрачностью.`;
    if (queued > 0) extra += `\n\n${E.CHECK.html()} В очереди уже: <b>${queued}</b> шт.`;
  } else {
    const titleLine = opts.packTitle
      ? ` в стикерпак «<b>${escapeHtml(opts.packTitle)}</b>»`
      : " для нового стикерпака";
    header = `${E.STICKER.html()} <b>Кидай картинки${titleLine}:</b>`;
    extra =
      `\n${E.QUALITY_FHD.html()} Максимальное исходное качество <code>512 px</code> без сжатия, ` +
      `плюс опциональные обводка, скругление и тень.`;
    if (queued > 0) extra += `\n\n${E.CHECK.html()} В очереди уже: <b>${queued}</b> шт.`;
  }

  return (
    `${header}\n\n` +
    `<blockquote>` +
    `${E.DOC_LINES.html()} <b>PNG / WebP файлом</b> — без сжатия, лучше всего\n` +
    `${E.PHOTO.html()} <b>Фото</b> — тоже отлично подойдёт\n` +
    `${E.FACE_FRAME.html()} <b>Прозрачный фон</b> — полностью сохранится\n` +
    `${E.STICKER.html()} <b>Стикер</b> — обычный статичный, не анимашка` +
    `</blockquote>` +
    `${extra}`
  );
}

export function quickImageCaption(info: ImageInfo): string {
  const alphaTxt = info.hasAlpha ? "Да (сохранится)" : "Нет";
  return (
    `${E.FLASH.html()} <b>Картинка получена!</b> Что делаем?\n\n` +
    `<blockquote>` +
    `${E.PHOTO.html()} Размер: <b>${info.width}×${info.height} px</b> (${escapeHtml(info.sourceFormat)})\n` +
    `${E.FACE_FRAME.html()} Прозрачный фон: <b>${alphaTxt}</b>` +
    `</blockquote>\n` +
    `${E.MAGIC_WAND.html()} Выбери нужную студию ниже:`
  );
}

export function puzzleConfigCaption(params: {
  info: ImageInfo;
  cols: number;
  rows: number;
  recommended: [number, number];
  fitMode: FitMode;
  seamMode: SeamMode;
  sharpen: boolean;
  customTitle?: string | null;
}): string {
  const { info, cols, rows, recommended, fitMode, seamMode, sharpen, customTitle } = params;
  const total = cols * rows;
  const fitLabel = fitMode === "fit" ? "Сохранить пропорции (без обрезки)" : "Заполнить сетку (Crop)";
  const seamLabel =
    seamMode === "ios_fix"
      ? "iPhone / iOS (без сдвига строк)"
      : seamMode === "seamless"
        ? "ПК / Android (классика 1:1)"
        : "Для текста (отступ 3px)";
  const sharpLabel = sharpen ? "Вкл (HD-чёткость)" : "Выкл (как есть)";
  const recTxt = `${recommended[0]}×${recommended[1]}`;
  const titleRow = customTitle
    ? `\n${E.PENCIL.html()} Название: <b>${escapeHtml(customTitle)}</b>`
    : "";
  const imgRatio = info.width / Math.max(1, info.height);
  const gridRatio = cols / Math.max(1, rows);
  const ratioMismatch = Math.max(imgRatio / gridRatio, gridRatio / imgRatio);

  let warn = "";
  if (cols > 8) {
    warn = `\n\n${E.WARNING.html()} <i>При ширине ${cols} на узких экранах смартфонов строка может переноситься. Оптимально до 4–6 в ширину.</i>`;
  } else if (fitMode === "fit" && ratioMismatch > 1.4 && (cols !== recommended[0] || rows !== recommended[1])) {
    warn = `\n\n${E.IDEA.html()} <i>Сетка ${cols}×${rows} заметно отличается от формы картинки — для идеального заполнения выбери <b>Авто ${recTxt}</b> или переключи на <b>Crop</b>.</i>`;
  }

  return (
    `${E.PUZZLE.html()} <b>Настройка бесшовного пазла</b>\n\n` +
    `<blockquote>` +
    `${E.GRID.html()} Сетка: <b>${cols}×${rows}</b> (<b>${total}</b> премиум-эмодзи)\n` +
    `${E.QUALITY_AUTO.html()} Авто-рекомендация: <code>${recTxt}</code> (исходник ${info.width}×${info.height})\n` +
    `${E.CROP.html()} Кадрирование: <b>${fitLabel}</b>\n` +
    `${E.SHAPES.html()} Режим швов: <b>${seamLabel}</b>\n` +
    `${E.BRIGHTNESS.html()} Чёткость 100×100: <b>${sharpLabel}</b>` +
    `${titleRow}` +
    `</blockquote>` +
    `${warn}\n` +
    `${E.TOGGLES.html()} Выбери шаблон, введи свой размер (<code>4x2</code>, <code>3x3</code>…) или жми <b>Собрать пазл</b>.`
  );
}

export function puzzleCustomGridPrompt(): string {
  return (
    `${E.KEYBOARD.html()} <b>Введи свой размер сетки</b>\n\n` +
    `<blockquote>` +
    `${E.GRID.html()} Формат: <code>ШxВ</code> (ширина × высота)\n` +
    `${E.SPARKLES.html()} Примеры: <code>3x3</code>, <code>4x4</code>, <code>6x3</code>, <code>5x4</code>, <code>8x5</code>\n` +
    `${E.INFO.html()} Лимит Telegram: от <b>2</b> до <b>100</b> эмодзи (до 12 по стороне)` +
    `</blockquote>`
  );
}

export function puzzleDoneCaption(pack: PackRecord, cols: number, rows: number): string {
  return (
    `${E.CONFETTI.html()} <b>Бесшовный пазл готов!</b>\n\n` +
    `<blockquote>` +
    `${E.PUZZLE.html()} Сетка: <b>${cols}×${rows}</b> (${pack.items_count} эмодзи)\n` +
    `${E.LINK_SPARKLE.html()} Пак: <b>${escapeHtml(pack.title)}</b>\n` +
    `${E.IDEA.html()} Нажми прямо на картинку выше, чтобы сразу добавить эмодзи-пак, ` +
    `или скопируй сообщение и вставь в любой чат/канал!` +
    `</blockquote>`
  );
}

export function emojiStudioCaption(params: {
  targetTitle?: string | null;
  queuedCount: number;
  fitMode: FitMode;
  needsRepainting: boolean;
  sharpen: boolean;
  fallbackEmoji: string;
  customTitle?: string | null;
  isExistingPack: boolean;
}): string {
  const packLabel = escapeHtml(
    params.targetTitle || params.customTitle || "Новый эмодзи-пак (автоназвание)",
  );
  const fitLabel =
    params.fitMode === "fit" ? "Вписать (сохранить пропорции)" : "Заполнить квадрат (Crop)";
  const adaptLabel = params.needsRepainting
    ? "Монохром-маска (Telegram зальёт силуэт 1 цветом!)"
    : "Оригинальный (полноцветный)";
  const sharpLabel = params.sharpen ? "Вкл (HD)" : "Выкл";
  const repaintRow = params.isExistingPack
    ? params.needsRepainting
      ? `\n${E.WARNING.html()} <b>Монохром-пак:</b> Telegram перекрасит все новые эмодзи в нём в 1 цвет. Для цветных создай новый пак!`
      : ""
    : `\n${E.PIPETTE.html()} Цвет: <b>${adaptLabel}</b>`;

  return (
    `${E.SMILE_SPARKLE.html()} <b>Студия Премиум Эмодзи (100×100 · Lossless)</b>\n\n` +
    `<blockquote>` +
    `${E.FOLDER.html()} Пак: <b>${packLabel}</b>\n` +
    `${E.CARDS_STACK.html()} Загружено в очередь: <b>${params.queuedCount}</b> шт.\n` +
    `${E.CROP.html()} Кадрирование: <b>${fitLabel}</b>\n` +
    `${E.BRIGHTNESS.html()} Чёткость 100×100: <b>${sharpLabel}</b>` +
    `${repaintRow}\n` +
    `${E.TAG.html()} Символ-тег: <b>${escapeHtml(params.fallbackEmoji)}</b>` +
    `</blockquote>\n` +
    `${E.UPLOAD.html()} Отправляй <b>PNG файлом</b> (для лучшего качества), фото или стикеры, ` +
    `а затем нажми <b>Опубликовать</b>.`
  );
}

export function emojiDoneCaption(
  pack: PackRecord,
  newEmojiIds: string[],
  fallbackEmoji: string,
  createdNew: boolean,
): string {
  const action = createdNew ? "Эмодзи-пак создан!" : "Эмодзи добавлены в пак!";
  const fb = escapeHtml(fallbackEmoji);
  const previewIcons = newEmojiIds
    .slice(0, 24)
    .map((eid) => `<tg-emoji emoji-id="${eid}">${fb}</tg-emoji>`)
    .join("");
  const cacheHint = createdNew
    ? ""
    : `\n<i>${E.INFO.html()} Если пак уже установлен в Telegram, новые эмодзи появятся в списке через 1–2 мин (кеш Telegram) — либо удали и снова добавь пак по кнопке ниже.</i>`;
  return (
    `${E.CONFETTI.html()} <b>${action}</b>\n\n` +
    `<blockquote>` +
    `${E.SMILE_SPARKLE.html()} Пак: <b>${escapeHtml(pack.title)}</b>\n` +
    `${E.CARDS_STACK.html()} Всего в паке: <b>${pack.items_count}</b> / 200\n` +
    `${E.SPARKLES.html()} Новые: ${previewIcons}` +
    `</blockquote>` +
    `${cacheHint}`
  );
}

export function stickerStudioCaption(params: {
  targetTitle?: string | null;
  queuedCount: number;
  outlinePx: number;
  rounded: boolean;
  shadow: boolean;
  squareFit: boolean;
  fallbackEmoji: string;
  customTitle?: string | null;
}): string {
  const packLabel = escapeHtml(
    params.targetTitle || params.customTitle || "Новый стикерпак (автоназвание)",
  );
  const outlineLabel = params.outlinePx === 0 ? "Выкл (оригинал)" : `Белая ${params.outlinePx}px`;
  return (
    `${E.STICKER.html()} <b>Студия Стикерпаков (512 px · Lossless)</b>\n\n` +
    `<blockquote>` +
    `${E.FOLDER.html()} Пак: <b>${packLabel}</b>\n` +
    `${E.CARDS_STACK.html()} Загружено в очередь: <b>${params.queuedCount}</b> шт.\n` +
    `${E.PEN.html()} Белая обводка: <b>${outlineLabel}</b>\n` +
    `${E.SQUARE.html()} Скругление углов: <b>${params.rounded ? "Вкл" : "Выкл"}</b>\n` +
    `${E.DROP.html()} Мягкая тень: <b>${params.shadow ? "Вкл" : "Выкл"}</b>\n` +
    `${E.FULLSCREEN.html()} Квадрат 512×512: <b>${params.squareFit ? "Вкл" : "По пропорциям"}</b>\n` +
    `${E.TAG.html()} Эмодзи-тег: <b>${escapeHtml(params.fallbackEmoji)}</b>` +
    `</blockquote>\n` +
    `${E.UPLOAD.html()} Отправляй PNG-файлы, фото или стикеры (можно пачкой), ` +
    `а затем нажми <b>Опубликовать</b>.`
  );
}

export function stickerDoneCaption(
  pack: PackRecord,
  addedCount: number,
  createdNew: boolean,
): string {
  const action = createdNew ? "Стикерпак создан!" : "Стикеры добавлены в пак!";
  const cacheHint = createdNew
    ? ""
    : `\n<i>${E.INFO.html()} Если стикерпак уже установлен, Telegram обновит его через 1–2 мин (или удали и добавь пак заново).</i>`;
  return (
    `${E.CONFETTI.html()} <b>${action}</b>\n\n` +
    `<blockquote>` +
    `${E.STICKER.html()} Пак: <b>${escapeHtml(pack.title)}</b>\n` +
    `${E.QUALITY_FHD.html()} Добавлено: <b>+${addedCount}</b> (всего <b>${pack.items_count}</b> / 120)\n` +
    `${E.SHIELD_CHECK.html()} Исходное качество и прозрачность сохранены.` +
    `</blockquote>` +
    `${cacheHint}`
  );
}

export function packsListCaption(
  filterType: string,
  total: number,
  page: number,
  totalPages: number,
): string {
  const titles: Record<string, string> = {
    all: `${E.CARDS_STACK.html()} <b>Мои паки и пазлы</b>`,
    puzzle: `${E.PUZZLE.html()} <b>Мои бесшовные пазлы</b>`,
    emoji: `${E.SMILE_SPARKLE.html()} <b>Мои эмодзи-паки</b>`,
    sticker: `${E.STICKER.html()} <b>Мои стикерпаки</b>`,
  };
  const header = titles[filterType] ?? titles.all;
  if (total === 0) {
    return (
      `${header}\n\n` +
      `<blockquote>` +
      `${E.FOLDER.html()} Здесь пока пусто.\n` +
      `${E.SPARKLES.html()} Создай свой первый пазл, эмодзи-пак или стикерпак из главного меню!` +
      `</blockquote>`
    );
  }
  return (
    `${header}\n\n` +
    `<blockquote>` +
    `${E.LIST.html()} Найдено: <b>${total}</b> · Страница <b>${page + 1}/${totalPages}</b>\n` +
    `${E.EYE.html()} Нажми на любой пак, чтобы открыть, переотправить пазл, пополнить или удалить.` +
    `</blockquote>`
  );
}

export function packDetailCaption(pack: PackRecord): string {
  let badge: string;
  let unit: string;
  if (pack.pack_type === "puzzle") {
    badge = `${E.PUZZLE.html()} <b>Бесшовный пазл ${packGridLabel(pack)}</b>`;
    unit = "тайлов-эмодзи";
  } else if (pack.pack_type === "emoji") {
    badge = `${E.SMILE_SPARKLE.html()} <b>Премиум эмодзи-пак</b>`;
    unit = "эмодзи";
  } else {
    badge = `${E.STICKER.html()} <b>Стикерпак 512 px</b>`;
    unit = "стикеров";
  }

  const dateShort = pack.created_at.slice(0, 10);
  const modeLine = pack.needs_repainting
    ? `\n${E.PIPETTE.html()} Цвет: <b>Монохром-маска (ч/б)</b>`
    : "";
  return (
    `${badge}\n\n` +
    `<blockquote>` +
    `${E.PENCIL.html()} Название: <b>${escapeHtml(pack.title)}</b>\n` +
    `${E.CARDS_STACK.html()} Элементов: <b>${pack.items_count}</b> ${unit}${modeLine}\n` +
    `${E.LINK.html()} Короткое имя: <code>${escapeHtml(pack.short_name)}</code>\n` +
    `${E.CALENDAR.html()} Создан: <b>${escapeHtml(dateShort)}</b>` +
    `</blockquote>`
  );
}

export function settingsCaption(user: UserProfile): string {
  const effect = EFFECTS[user.effect_key] ?? EFFECTS.fire;
  const fitLbl = user.default_puzzle_fit === "fit" ? "Пропорции (Fit)" : "Заполнить (Cover)";
  const seamLbl =
    user.default_puzzle_seam === "ios_fix"
      ? "iPhone / iOS (без сдвига строк)"
      : user.default_puzzle_seam === "seamless"
        ? "ПК / Android (1:1)"
        : "Для текста (3px)";
  return (
    `${E.SETTINGS_IOS.html()} <b>Настройки студии</b>\n\n` +
    `<blockquote>` +
    `${E.BOLT.html()} Эффект сообщений: <b>${escapeHtml(effect.title)}</b>\n` +
    `${E.SPARKLES.html()} Анимации прогресса: <b>${user.animations_enabled ? "Вкл" : "Выкл"}</b>\n` +
    `${E.QUALITY_HD.html()} Усиление чёткости 100×100: <b>${user.sharpen_enabled ? "Вкл" : "Выкл"}</b>\n` +
    `${E.CROP.html()} Пазл по умолчанию: <b>${fitLbl}</b>\n` +
    `${E.SHAPES.html()} Швы по умолчанию: <b>${seamLbl}</b>` +
    `</blockquote>\n` +
    `${E.SLIDERS.html()} Нажимай на кнопки ниже, чтобы моментально менять параметры:`
  );
}

export function infoCaption(brandName: string): string {
  const safeBrand = escapeHtml(brandName);
  return (
    `${E.INFO.html()} <b>О студии ${safeBrand}</b>\n\n` +
    `<blockquote>` +
    `${E.PUZZLE.html()} <b>Бесшовные пазлы</b> — нарезаем любую картинку на сетку ` +
    `от <code>2×2</code> до <code>10×10</code> (или твой формат <code>ШxВ</code>) ` +
    `с алгоритмом анти-швов <i>edge-smearing</i>.\n` +
    `${E.SMILE_SPARKLE.html()} <b>Премиум эмодзи</b> — точный формат <code>100×100 px</code>, ` +
    `сохранение прозрачности и поддержка адаптивного цвета.\n` +
    `${E.STICKER.html()} <b>Стикерпаки</b> — lossless <code>512 px</code> без потери качества, ` +
    `белая контурная обводка, скругление и мягкая тень.` +
    `</blockquote>\n\n` +
    `<blockquote expandable>` +
    `${E.IDEA.html()} <b>Советы для максимального качества:</b>\n` +
    `• Отправляй исходники <b>файлом (PNG / WebP)</b>, чтобы Telegram не сжимал картинку в JPEG.\n` +
    `• Для отправки кастомных эмодзи и пазлов в чаты/каналы нужен <b>Telegram Premium</b>, ` +
    `но видеть их будут абсолютно все пользователи!\n` +
    `• Чтобы пазл идеально помещался на любом экране смартфона, рекомендуем ширину до <b>6–8</b> эмодзи.\n` +
    `• Прозрачный фон сохраняется во всех трёх режимах автоматически.` +
    `</blockquote>`
  );
}

export function subscriptionGateCaption(
  brandName: string,
  statuses: ChannelCheckStatus[],
): string {
  const safeBrand = escapeHtml(brandName);
  const lines = statuses.map(({ channel, subscribed }) => {
    const icon = subscribed ? E.CHECK.html() : E.CROSS.html();
    const stateLabel = subscribed ? "подписан" : "нужна подписка";
    return `${icon} <a href="${escapeHtml(channel.url)}">${escapeHtml(channel.title)}</a> — <b>${stateLabel}</b>`;
  });

  const pluralPrompt =
    statuses.length === 1
      ? "Чтобы пользоваться ботом, подпишись на канал:"
      : statuses.length === 2
        ? "Чтобы пользоваться ботом, подпишись на оба канала:"
        : "Чтобы пользоваться ботом, подпишись на обязательные каналы:";

  return (
    `${E.SHIELD_CHECK.html()} <b>Доступ к студии ${safeBrand}</b>\n\n` +
    `${pluralPrompt}\n\n` +
    `<blockquote>${lines.join("\n")}</blockquote>\n` +
    `${E.VERIFIED.html()} После подписки нажми кнопку <b>«Проверить подписку»</b> ниже.`
  );
}
