"""Application configuration loaded from environment variables / .env."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings for the Telegram Emoji & Sticker Studio bot."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    bot_token: str = Field(..., alias="BOT_TOKEN", min_length=10)
    brand_name: str = Field(default="EmojiStudio", alias="BRAND_NAME", max_length=32)
    admin_ids: Annotated[list[int], Field(default_factory=list, alias="ADMIN_IDS")]
    database_path: Path = Field(default=Path("data/studio.db"), alias="DATABASE_PATH")
    data_dir: Path = Field(default=Path("data"), alias="DATA_DIR")
    default_effects_enabled: bool = Field(default=True, alias="DEFAULT_EFFECTS_ENABLED")
    default_animations_enabled: bool = Field(default=True, alias="DEFAULT_ANIMATIONS_ENABLED")
    max_concurrent_uploads: int = Field(default=4, alias="MAX_CONCURRENT_UPLOADS", ge=1, le=8)

    # Optional Webhook mode (set WEBHOOK_URL to run HTTP server for Cloudflare Containers / PaaS)
    webhook_url: str | None = Field(default=None, alias="WEBHOOK_URL")
    webhook_path: str = Field(default="/webhook", alias="WEBHOOK_PATH")
    webhook_secret: str | None = Field(default=None, alias="WEBHOOK_SECRET")
    web_host: str = Field(default="0.0.0.0", alias="WEB_HOST")
    web_port: int = Field(default=8080, alias="PORT", ge=1, le=65535)

    @field_validator("admin_ids", mode="before")
    @classmethod
    def _parse_admin_ids(cls, value: object) -> list[int]:
        if value is None or value == "":
            return []
        if isinstance(value, int):
            return [value]
        if isinstance(value, str):
            return [int(item.strip()) for item in value.split(",") if item.strip()]
        if isinstance(value, (list, tuple, set)):
            return [int(item) for item in value]
        return []

    @property
    def banners_dir(self) -> Path:
        return self.data_dir / "banners"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.banners_dir.mkdir(parents=True, exist_ok=True)
        self.cache_dir.mkdir(parents=True, exist_ok=True)


def load_settings() -> Settings:
    """Load and validate application settings."""
    settings = Settings()  # type: ignore[call-arg]
    settings.ensure_dirs()
    return settings
