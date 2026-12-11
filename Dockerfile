# Multi-stage / slim Python 3.12 container ready for Cloudflare Containers (linux/amd64) & Docker
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    DATA_DIR=/app/data \
    DATABASE_PATH=/app/data/studio.db

# Fonts for crisp animated studio banners
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY bot ./bot

# Pre-generate animated studio banners during image build so container cold starts are instant
RUN python3 -c "from pathlib import Path; from bot.ui.banners import ensure_all_banners; ensure_all_banners(Path('/app/data/banners'), 'EmojiStudio')"

EXPOSE 8080

CMD ["python3", "-m", "bot.main"]
