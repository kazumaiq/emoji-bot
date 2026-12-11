"""Main entry point for Telegram Emoji, Sticker & Seamless Puzzle Studio Bot.

Supports two runtime modes automatically:
- **Polling mode** (default when `WEBHOOK_URL` is unset): ideal for local dev & VPS.
- **Webhook mode** (when `WEBHOOK_URL` is set, e.g. Cloudflare Containers / Tunnel / PaaS):
  starts an `aiohttp` HTTP server on `0.0.0.0:$PORT` exposing `/health` and `WEBHOOK_PATH`.
"""

from __future__ import annotations

import asyncio
import logging

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.fsm.storage.memory import MemoryStorage
from aiogram.types import BotCommand
from aiogram.webhook.aiohttp_server import SimpleRequestHandler, setup_application
from aiohttp import web

from bot.config import Settings, load_settings
from bot.handlers import register_routers
from bot.services.pack_service import PackService
from bot.services.storage import Storage
from bot.ui.banners import ensure_all_banners
from bot.ui.media_nav import BannerNav

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger(__name__)


async def _configure_bot_commands(bot: Bot) -> None:
    """Register clean menu commands (plain text only, per emoji.wivvi.net guide)."""
    commands = [
        BotCommand(command="start", description="Главное меню студии"),
        BotCommand(command="puzzle", description="Сделать бесшовный пазл"),
        BotCommand(command="emoji", description="Создать премиум эмодзи-пак"),
        BotCommand(command="sticker", description="Создать стикерпак 512 px"),
        BotCommand(command="packs", description="Мои паки и пазлы"),
        BotCommand(command="settings", description="Эффекты, анимации и качество"),
        BotCommand(command="help", description="О боте и советы по качеству"),
    ]
    await bot.set_my_commands(commands)


async def _build_runtime(settings: Settings) -> tuple[Bot, Dispatcher, Storage]:
    logger.info("Ensuring animated studio banners in %s ...", settings.banners_dir)
    await asyncio.to_thread(ensure_all_banners, settings.banners_dir, settings.brand_name)

    storage = Storage(
        settings.database_path,
        default_effects=settings.default_effects_enabled,
        default_animations=settings.default_animations_enabled,
    )
    await storage.init()

    bot = Bot(
        token=settings.bot_token,
        default=DefaultBotProperties(parse_mode=ParseMode.HTML),
    )
    pack_service = PackService(
        bot,
        storage,
        brand_name=settings.brand_name,
        max_concurrent_uploads=settings.max_concurrent_uploads,
    )
    banner_nav = BannerNav(settings.banners_dir, settings.brand_name, storage)

    dp = Dispatcher(storage=MemoryStorage())
    dp["settings"] = settings
    dp["storage"] = storage
    dp["pack_service"] = pack_service
    dp["banner_nav"] = banner_nav
    register_routers(dp)
    return bot, dp, storage


def create_webhook_app(bot: Bot, dp: Dispatcher, settings: Settings) -> web.Application:
    """Create the aiohttp web application for Webhook mode (Cloudflare Containers / Tunnel)."""
    app = web.Application()

    async def health_handler(_request: web.Request) -> web.Response:
        return web.json_response({"status": "ok", "brand": settings.brand_name})

    app.router.add_get("/health", health_handler)
    app.router.add_get("/", health_handler)

    handler = SimpleRequestHandler(
        dispatcher=dp,
        bot=bot,
        secret_token=settings.webhook_secret or None,
    )
    webhook_path = settings.webhook_path if settings.webhook_path.startswith("/") else f"/{settings.webhook_path}"
    handler.register(app, path=webhook_path)
    setup_application(app, dp, bot=bot)
    return app


async def _run_webhook(bot: Bot, dp: Dispatcher, settings: Settings) -> None:
    assert settings.webhook_url is not None
    base = settings.webhook_url.rstrip("/")
    path = settings.webhook_path if settings.webhook_path.startswith("/") else f"/{settings.webhook_path}"
    full_webhook_url = base if base.endswith(path) else f"{base}{path}"

    me = await bot.get_me()
    await _configure_bot_commands(bot)
    await bot.set_webhook(
        url=full_webhook_url,
        secret_token=settings.webhook_secret or None,
        allowed_updates=dp.resolve_used_update_types(),
    )
    logger.info(
        "Bot @%s started in WEBHOOK mode on %s:%s -> %s",
        me.username,
        settings.web_host,
        settings.web_port,
        full_webhook_url,
    )

    app = create_webhook_app(bot, dp, settings)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host=settings.web_host, port=settings.web_port)
    await site.start()

    try:
        await asyncio.Event().wait()
    finally:
        await runner.cleanup()


async def run_bot() -> None:
    settings = load_settings()
    bot, dp, storage = await _build_runtime(settings)

    try:
        if settings.webhook_url:
            await _run_webhook(bot, dp, settings)
        else:
            me = await bot.get_me()
            await _configure_bot_commands(bot)
            await bot.delete_webhook(drop_pending_updates=False)
            logger.info("Bot @%s (%s) is live in POLLING mode...", me.username, settings.brand_name)
            await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())
    finally:
        await storage.close()
        await bot.session.close()


def main() -> None:
    try:
        asyncio.run(run_bot())
    except KeyboardInterrupt:
        logger.info("Bot stopped by user.")


if __name__ == "__main__":
    main()
