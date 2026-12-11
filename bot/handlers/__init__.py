"""Router registry wiring all studio handler modules in strict priority order."""

from __future__ import annotations

from aiogram import Dispatcher

from bot.handlers import emoji_pack, packs, puzzle, start, sticker_pack


def register_routers(dp: Dispatcher) -> None:
    """Register global commands/nav first, stateful studios next, quick catch-all last."""
    dp.include_router(start.router)
    dp.include_router(puzzle.router)
    dp.include_router(emoji_pack.router)
    dp.include_router(sticker_pack.router)
    dp.include_router(packs.router)
    dp.include_router(start.quick_router)
