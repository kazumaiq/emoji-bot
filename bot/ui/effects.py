"""Verified Telegram Bot API message_effect_id presets for animated chat effects."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final


@dataclass(frozen=True, slots=True)
class MessageEffect:
    """Telegram animated message effect preset."""

    key: str
    title: str
    icon_emoji: str
    effect_id: str | None


EFFECTS: Final[dict[str, MessageEffect]] = {
    "fire": MessageEffect("fire", "Огонь", "🔥", "5104841245755180586"),
    "sparkles": MessageEffect("sparkles", "Искры", "✨", "5089460564141278042"),
    "confetti": MessageEffect("confetti", "Конфетти", "🎉", "5046509860389126442"),
    "diamond": MessageEffect("diamond", "Алмаз", "💎", "4965608262968804599"),
    "heart": MessageEffect("heart", "Сердца", "❤️", "5159385139981059251"),
    "off": MessageEffect("off", "Выключены", "🚫", None),
}

EFFECT_ORDER: Final[tuple[str, ...]] = ("fire", "sparkles", "confetti", "diamond", "heart", "off")


def get_effect_id(effect_key: str, *, fallback_key: str = "fire") -> str | None:
    """Resolve user effect preference key into a Telegram message_effect_id (or None)."""
    preset = EFFECTS.get(effect_key) or EFFECTS.get(fallback_key)
    return preset.effect_id if preset else None


def next_effect_key(current_key: str) -> str:
    """Cycle to the next effect preset key."""
    try:
        idx = EFFECT_ORDER.index(current_key)
    except ValueError:
        return EFFECT_ORDER[0]
    return EFFECT_ORDER[(idx + 1) % len(EFFECT_ORDER)]
