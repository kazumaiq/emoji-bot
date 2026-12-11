"""Finite State Machine (FSM) states for all Studio workflows."""

from __future__ import annotations

from aiogram.fsm.state import State, StatesGroup


class PuzzleStates(StatesGroup):
    """Seamless custom emoji puzzle creation flow."""

    waiting_image = State()
    configuring = State()
    waiting_custom_grid = State()
    waiting_custom_title = State()


class EmojiPackStates(StatesGroup):
    """Telegram Premium Custom Emoji pack creation / appending flow."""

    choosing_pack = State()
    collecting = State()
    waiting_title = State()
    waiting_fallback_emoji = State()


class StickerPackStates(StatesGroup):
    """Max-quality 512px regular sticker pack creation / appending flow."""

    choosing_pack = State()
    collecting = State()
    waiting_title = State()
    waiting_fallback_emoji = State()


class PackManageStates(StatesGroup):
    """Pack management sub-flows."""

    waiting_new_title = State()
