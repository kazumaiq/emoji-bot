# Telegram Emoji, Sticker & Seamless Puzzle Studio Bot

Telegram-бот на **aiogram 3.34+ (Bot API 9.4/9.5)** для создания:
- **Бесшовных пазлов / мозаик из премиум-эмодзи** (шаблоны `Авто`, `2×2`..`6×6`, `3×6`, `6×4` и любой кастомный размер `ШxВ` до 100 тайлов, с живым визуальным превью сетки и алгоритмом анти-швов *edge-smearing*)
- **Telegram Premium эмодзи-паков** (`100×100 px`, сохранение прозрачности, режимы Fit/Crop, адаптивный цвет, пакетная загрузка и пополнение существующих паков)
- **Стикерпаков в максимальном исходном качестве** (`512 px`, lossless PNG/WebP, сохранение прозрачности, опциональные белая обводка, скругление углов и мягкая тень)
- **Оформления с премиум-эмодзи** по гайду `emoji.wivvi.net` (`<tg-emoji>`, `icon_custom_emoji_id`, цветные кнопки `primary`/`success`/`danger`), анимированными MP4-баннерами, прогресс-барами, `message_effect_id` (🔥/✨/🎉/💎/❤️) и нативным стримингом текста `sendMessageDraft`.

## Быстрый старт

1. Установи зависимости:
   ```bash
   pip install -r requirements.txt
   ```
2. Скопируй `.env.example` в `.env` и укажи токен от `@BotFather`:
   ```bash
   cp .env.example .env
   ```
3. Запусти бота локально (polling):
   ```bash
   python3 -m bot.main
   ```

## Деплой на Cloudflare

Подробная инструкция по запуску через **Cloudflare Containers** (Docker в облаке Cloudflare с режимом Webhook) и **Cloudflare Tunnel** находится в [`DEPLOY_CLOUDFLARE.md`](./DEPLOY_CLOUDFLARE.md).

## Важные требования Telegram для премиум-эмодзи

- У **владельца бота** (аккаунт, создавший бота в `@BotFather`) должна быть активная подписка **Telegram Premium** (Bot API 9.4+). Без неё вместо премиум-иконок и кнопочных иконок будут показаны обычные fallback-эмодзи.
- Для анимации стриминга `sendMessageDraft` можно включить *Forum Topic Mode* в `@BotFather` (если не включено — бот работает без ошибок с плавными прогресс-барами и анимированными баннерами).

## Запуск тестов

```bash
pytest -v
```
