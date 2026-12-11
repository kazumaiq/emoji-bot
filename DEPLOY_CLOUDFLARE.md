# Запуск бота на Cloudflare Workers (100% бесплатно, прямо с телефона!)

Бот переписан под **бесплатный тариф Cloudflare Workers Free** (`$0/мес`) — без Docker и без платного плана Workers Paid (`$5/мес`):
- Весь бот работает прямо на **Cloudflare Workers** (`worker/src/`).
- Постоянная база данных пользователей, паков и фоновых задач работает на **SQLite Durable Objects** (доступно на Free-тарифе: 100 000 запросов/день и 5 ГБ SQLite бесплатно).
- Обработка изображений (PNG, JPG, WebP, пазлы до `10×10`, эмодзи `100×100`, стикеры `512 px` с обводкой/тенью/скруглением) работает через нативные Web Streams и WASM-кодеки (`MozJPEG` + `libwebp`).
- Анимированные MP4-баннеры (`public/banners/*.mp4`) подключены как **Workers Static Assets** и кэшируются в Telegram по `file_id`.

---

## Пошаговый запуск с телефона (через GitHub → Cloudflare)

### Шаг 1. Подключи репозиторий в Cloudflare Dashboard
1. Открой [dash.cloudflare.com](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Import a repository** (или открой уже созданный воркер `emoji-bot`).
2. Выбери репозиторий `kazumaiq/emoji-bot`, ветку `main`.
3. В **Settings → Builds** проверь команды:
   - **Build command:** можно оставить пустым (или `npm run typecheck`)
   - **Deploy command:** `npx wrangler deploy`
4. Нажми **Save and Deploy** и дождись зелёного статуса сборки (**Success**).

### Шаг 2. Добавь `BOT_TOKEN` в Variables and Secrets
1. Внутри воркера `emoji-bot` перейди в **Settings → Variables and Secrets** *(именно сюда, НЕ в Build variables!)*.
2. Нажми **Add**:
   - **Type:** `Secret` (или `Text`)
   - **Variable name:** `BOT_TOKEN`
   - **Value:** твой токен от `@BotFather`
3. *(Необязательно)* Можно добавить `WEBHOOK_SECRET` — любую случайную строку из букв и цифр (например `emoji_s3cr3t_94821`), чтобы защитить webhook.
4. Нажми **Deploy / Save**.

### Шаг 3. Один раз открой адрес воркера в браузере
Открой свой URL воркера в браузере на телефоне:
```text
https://emoji-bot.<твой-субдомен>.workers.dev/
```
При открытии этой страницы воркер **сам зарегистрирует Telegram Webhook и меню команд**, а на экране появится зелёная карточка **«● Бот активен (Workers Free)»** с кнопкой **«Открыть @твой_бот в Telegram»**!

*(Для JSON-проверки также доступен `/health`, а для принудительной перерегистрации вебхука — `/setup`.)*

---

## Альтернатива: локальный запуск Python-версии (VPS / ПК)

Python-версия бота (`bot/`) сохранена в репозитории для запуска локально или на VPS через polling:

```bash
pip install -r requirements.txt
cp .env.example .env
# укажи BOT_TOKEN в .env
python3 -m bot.main
```
