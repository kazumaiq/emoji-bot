# Запуск бота на Cloudflare

> **Важно понимать про Cloudflare:**
> Обычный бесплатный **Cloudflare Workers** (JS/Python Pyodide) не поддерживает нативные C-библиотеки (`Pillow`, `PyAV/libx264`, `aiogram` polling), поэтому запускать этот бот через Cloudflare нужно одним из двух официальных способов ниже.

---

## Способ 1: Cloudflare Containers (Docker прямо в облаке Cloudflare)

Подходит, если нужен **100% хостинг внутри Cloudflare** без отдельного VPS. Требуется тариф **Workers Paid ($5/мес)** и установленный **Docker** на компьютере для деплоя. Все файлы (`Dockerfile`, `wrangler.jsonc`, `worker/src/index.ts`) уже подготовлены в репозитории!

### Шаг 1. Подготовь инструменты на своём ПК
- Установи [Node.js 20+](https://nodejs.org/) и [Docker Desktop](https://www.docker.com/products/docker-desktop/) (запусти Docker).
- Клонируй репозиторий и установи `wrangler`:
  ```bash
  git clone https://github.com/kazumaiq/emoji-bot.git
  cd emoji-bot
  npm install
  ```

### Шаг 2. Авторизуйся в Cloudflare
```bash
npx wrangler login
```

### Шаг 3. Задеплой Worker + Docker-контейнер
```bash
npx wrangler deploy
```
Wrangler автоматически соберёт `Dockerfile` (с уже сгенерированными анимированными MP4-баннерами), загрузит образ в Cloudflare Registry и выдаст публичный URL вида:
```text
https://emoji-bot.<твой-субдомен>.workers.dev
```

### Шаг 4. Добавь секреты (`BOT_TOKEN` и `WEBHOOK_SECRET`)
```bash
npx wrangler secret put BOT_TOKEN
# вставь токен от @BotFather

npx wrangler secret put WEBHOOK_SECRET
# придумай любую случайную строку, например: s3cr3t_emoji_94821
```

### Шаг 5. Прогрей контейнер и активируй Telegram Webhook
1. Подожди 1–2 минуты после первого деплоя, пока Cloudflare развернёт образ.
2. Открой в браузере (или через `curl`) URL своего воркера:
   ```bash
   curl https://emoji-bot.<твой-субдомен>.workers.dev/health
   ```
   При первом запросе контейнер запустится, сам зарегистрирует Telegram Webhook (`setWebhook`) и вернёт:
   ```json
   {"status": "ok", "brand": "EmojiStudio"}
   ```
3. Открой своего бота в Telegram и нажми `/start`!

### Проверка логов и статуса
```bash
npx wrangler containers list
npx wrangler tail
```

> **Нюанс Cloudflare Containers:** контейнер засыпает через 10 минут простоя (`INACTIVITY_TIMEOUT_MS`), а его локальный диск эфемерен (статистика SQLite сбросится при холодном перезапуске, хотя все созданные паки в Telegram сохранятся навсегда). Для полностью вечной SQLite-базы и 0 мс отклика смотри **Способ 2**.

---

## Способ 2: Docker + Cloudflare Tunnel (бесплатно на Cloudflare Zero Trust)

Если у тебя есть любой недорогой VPS / домашний ПК / Raspberry Pi, можно запустить бота 24/7 с постоянным диском SQLite и пробросить защищённый HTTPS-вебхук через **Cloudflare Tunnel** (бесплатный тариф Cloudflare):

1. Создай `.env` из `.env.example` и укажи `BOT_TOKEN` (и `WEBHOOK_URL=https://bot.yourdomain.com`, `WEBHOOK_SECRET=...`, если хочешь режим webhook вместо polling).
2. Запусти контейнер с постоянным томом `data`:
   ```bash
   docker build -t emoji-bot .
   docker run -d --name emoji-bot --restart unless-stopped \
     --env-file .env \
     -v "$(pwd)/data:/app/data" \
     -p 8080:8080 \
     emoji-bot
   ```
3. В панели **Cloudflare Zero Trust → Networks → Tunnels** создай туннель, установи `cloudflared` и укажи Public Hostname `https://bot.yourdomain.com` → `http://localhost:8080`.

*(В режиме polling `WEBHOOK_URL` можно вообще оставить пустым — тогда даже туннель и домен не нужны!)*
