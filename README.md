# Telegram Emoji, Sticker & Seamless Puzzle Studio Bot

Telegram-бот (Bot API 9.4/9.5) для создания:
- **Бесшовных пазлов / мозаик из премиум-эмодзи** (шаблоны `Авто`, `2×2`..`6×6`, `3×6`, `6×4` и любой кастомный размер `ШxВ` до 100 тайлов, с живым визуальным превью сетки и алгоритмом анти-швов *edge-smearing*)
- **Telegram Premium эмодзи-паков** (`100×100 px`, сохранение прозрачности, режимы Fit/Crop, адаптивный цвет, пакетная загрузка и пополнение существующих паков)
- **Стикерпаков в максимальном исходном качестве** (`512 px`, lossless PNG/WebP, сохранение прозрачности, опциональные белая обводка, скругление углов и мягкая тень)
- **Оформления с премиум-эмодзи** (`<tg-emoji>`, `icon_custom_emoji_id`, цветные кнопки `primary`/`success`/`danger` с автоматическим fallback без Premium), анимированными MP4-баннерами, прогресс-барами, `message_effect_id` (🔥/✨/🎉/💎/❤️) и нативным стримингом текста `sendMessageDraft`.

## Деплой на Cloudflare Workers Free ($0/мес, прямо с телефона)

Основная версия в [`worker/`](./worker) работает **на 100% бесплатном тарифе Cloudflare Workers Free** (SQLite Durable Objects + Static Assets + WASM MozJPEG/WebP + нативный PNG):
- Подробная пошаговая инструкция: [`DEPLOY_CLOUDFLARE.md`](./DEPLOY_CLOUDFLARE.md)
- После деплоя через GitHub добавь `BOT_TOKEN` в **Settings → Variables and Secrets** и один раз открой `https://<твой-воркер>.workers.dev/` в браузере — бот сам подключит webhook.

## Локальный запуск Python-версии (polling / VPS)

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

## Важные требования Telegram для премиум-эмодзи

- У **владельца бота** (аккаунт, создавший бота в `@BotFather`) должна быть активная подписка **Telegram Premium** (Bot API 9.4+), чтобы отображались кастомные эмодзи на кнопках и в сообщениях. Если подписки нет — бот всё равно работает стабильно, автоматически переключаясь на обычные эмодзи.

## Тестирование

```bash
npm run typecheck
npm test
npx wrangler deploy --dry-run
```
