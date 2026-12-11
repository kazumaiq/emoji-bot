"""High-precision image processing engine for Telegram Premium Emoji, Stickers, and Seamless Puzzles.

Key quality guarantees:
- Automatic EXIF orientation handling and full RGBA alpha preservation.
- Lossless PNG encoding first (falling back to lossless WebP, then high-quality WebP only
  if needed to satisfy Telegram's 512 KB static sticker/emoji limit).
- Pre-slice canvas sharpening so tile borders never develop sharpening seam discontinuities.
- Pure-Pillow C-speed edge-smearing on transparent borders to eliminate dark GPU bilinear halos.
- Exact Telegram dimension compliance:
  - Custom Emoji: strictly 100x100 px
  - Regular Stickers: longest side strictly 512 px, other side <= 512 px
"""

from __future__ import annotations

import io
import math
import re
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

FitMode = Literal["fit", "cover"]
SeamMode = Literal["seamless", "text_safe"]

CUSTOM_EMOJI_SIZE = 100
STICKER_MAX_SIDE = 512
MAX_STATIC_BYTES = 500 * 1024  # Safe ceiling under Telegram's 512 KB limit
MAX_PUZZLE_TILES = 100  # Telegram allows up to 100 custom emoji entities per message
MAX_PUZZLE_DIM = 12

# Popular template presets shown in the Puzzle Configurator
PUZZLE_PRESETS: tuple[tuple[str, int, int], ...] = (
    ("2×2", 2, 2),
    ("3×3", 3, 3),
    ("4×4", 4, 4),
    ("5×5", 5, 5),
    ("3×4", 3, 4),
    ("4×3", 4, 3),
    ("3×5", 3, 5),
    ("5×3", 5, 3),
    ("4×5", 4, 5),
    ("6×3", 6, 3),
    ("6×4", 6, 4),
    ("3×6", 3, 6),
)


@dataclass(frozen=True, slots=True)
class ImageInfo:
    """Metadata inspected from a user-uploaded image."""

    width: int
    height: int
    has_alpha: bool
    source_format: str

    @property
    def aspect_ratio(self) -> float:
        return self.width / max(1, self.height)


@dataclass(frozen=True, slots=True)
class EncodedAsset:
    """Encoded static PNG/WebP sticker or custom emoji ready for Telegram Bot API."""

    data: bytes
    filename: str
    width: int
    height: int
    mime_ext: Literal["png", "webp"]


@dataclass(frozen=True, slots=True)
class PuzzleResult:
    """Sliced seamless puzzle tiles and layout metadata."""

    cols: int
    rows: int
    fit_mode: FitMode
    seam_mode: SeamMode
    tiles: list[EncodedAsset]

    @property
    def total_tiles(self) -> int:
        return len(self.tiles)


def load_image(raw_bytes: bytes) -> tuple[Image.Image, ImageInfo]:
    """Load raw bytes into an RGBA PIL Image with EXIF transposition and metadata."""
    with Image.open(io.BytesIO(raw_bytes)) as opened:
        source_format = (opened.format or "PNG").upper()
        # For animated GIF/WebP inputs sent as file, take the first frame cleanly
        if getattr(opened, "is_animated", False):
            opened.seek(0)
        transposed = ImageOps.exif_transpose(opened)
        rgba = transposed.convert("RGBA")

    alpha = rgba.getchannel("A")
    alpha_min, _ = alpha.getextrema()
    has_alpha = alpha_min < 255
    info = ImageInfo(
        width=rgba.width,
        height=rgba.height,
        has_alpha=has_alpha,
        source_format=source_format,
    )
    return rgba, info


def smear_transparent_edges(image: Image.Image, passes: int = 4) -> Image.Image:
    """Propagate edge RGB into adjacent alpha=0 pixels to prevent dark GPU bilinear seams.

    Original alpha channel is preserved untouched.
    """
    rgba = image.convert("RGBA")
    alpha = rgba.getchannel("A")
    a_min, a_max = alpha.getextrema()
    if a_min == 255 or a_max == 0:
        return rgba

    rgb = rgba.convert("RGB")
    # Binary mask of pixels that currently hold valid edge color
    valid = alpha.point(lambda a: 255 if a > 0 else 0)

    offsets = ((-1, 0), (1, 0), (0, -1), (0, 1))
    for _ in range(passes):
        inv_valid = ImageChops.invert(valid)
        if inv_valid.getextrema()[1] == 0:
            break
        for dx, dy in offsets:
            shifted_valid = ImageChops.offset(valid, dx, dy)
            # Zero out wrap-around edge introduced by ImageChops.offset
            w, h = valid.size
            if dx == 1:
                shifted_valid.paste(0, (0, 0, 1, h))
            elif dx == -1:
                shifted_valid.paste(0, (w - 1, 0, w, h))
            if dy == 1:
                shifted_valid.paste(0, (0, 0, w, 1))
            elif dy == -1:
                shifted_valid.paste(0, (0, h - 1, w, h))

            fill_mask = ImageChops.darker(ImageChops.invert(valid), shifted_valid)
            if fill_mask.getextrema()[1] == 0:
                continue
            shifted_rgb = ImageChops.offset(rgb, dx, dy)
            rgb = Image.composite(shifted_rgb, rgb, fill_mask)
            valid = ImageChops.lighter(valid, fill_mask)

    result = rgb.convert("RGBA")
    result.putalpha(alpha)
    return result


def _apply_crisp_sharpen(image: Image.Image, strength: Literal["light", "medium"] = "light") -> Image.Image:
    """Apply subtle unsharp mask on RGB only so alpha edges stay clean."""
    rgba = image.convert("RGBA")
    alpha = rgba.getchannel("A")
    rgb = rgba.convert("RGB")
    if strength == "medium":
        rgb = rgb.filter(ImageFilter.UnsharpMask(radius=0.9, percent=70, threshold=2))
    else:
        rgb = rgb.filter(ImageFilter.UnsharpMask(radius=0.75, percent=48, threshold=2))
    out = rgb.convert("RGBA")
    out.putalpha(alpha)
    return out


def encode_static_asset(
    image: Image.Image,
    *,
    stem: str = "asset",
    max_bytes: int = MAX_STATIC_BYTES,
    prefer_png: bool = True,
) -> EncodedAsset:
    """Encode an RGBA image in maximum original quality within Telegram's size ceiling.

    Order:
    1. Optimized lossless PNG (if `prefer_png` and <= max_bytes)
    2. Lossless WebP (method=6) if <= max_bytes
    3. High-quality WebP descending 98 -> 80 until <= max_bytes
    """
    rgba = image.convert("RGBA")
    w, h = rgba.size

    if prefer_png:
        buf = io.BytesIO()
        rgba.save(buf, format="PNG", optimize=True, compress_level=9)
        data = buf.getvalue()
        if len(data) <= max_bytes:
            return EncodedAsset(data=data, filename=f"{stem}.png", width=w, height=h, mime_ext="png")

    # Try lossless WebP
    buf = io.BytesIO()
    rgba.save(buf, format="WEBP", lossless=True, quality=100, method=6)
    data = buf.getvalue()
    if len(data) <= max_bytes:
        return EncodedAsset(data=data, filename=f"{stem}.webp", width=w, height=h, mime_ext="webp")

    # High-quality lossy WebP fallback (only for ultra-dense photographic 512x512 stickers)
    for quality in (98, 95, 92, 88, 84, 78, 70):
        buf = io.BytesIO()
        rgba.save(buf, format="WEBP", lossless=False, quality=quality, method=6)
        data = buf.getvalue()
        if len(data) <= max_bytes:
            return EncodedAsset(data=data, filename=f"{stem}.webp", width=w, height=h, mime_ext="webp")

    return EncodedAsset(data=data, filename=f"{stem}.webp", width=w, height=h, mime_ext="webp")


def make_custom_emoji(
    raw_bytes: bytes,
    *,
    fit_mode: FitMode = "fit",
    sharpen: bool = True,
    padding: int = 0,
    stem: str = "emoji",
) -> EncodedAsset:
    """Convert any image into a strict 100x100 Telegram Premium Custom Emoji."""
    img, _ = load_image(raw_bytes)
    pad = max(0, min(16, padding))
    inner = CUSTOM_EMOJI_SIZE - 2 * pad

    if fit_mode == "cover":
        resized = ImageOps.fit(
            img,
            (inner, inner),
            method=Image.Resampling.LANCZOS,
            centering=(0.5, 0.5),
        )
    else:
        scale = min(inner / img.width, inner / img.height)
        new_w = max(1, round(img.width * scale))
        new_h = max(1, round(img.height * scale))
        resized = img.resize((new_w, new_h), Image.Resampling.LANCZOS)

    if sharpen:
        resized = _apply_crisp_sharpen(resized, strength="light")

    canvas = Image.new("RGBA", (CUSTOM_EMOJI_SIZE, CUSTOM_EMOJI_SIZE), (0, 0, 0, 0))
    ox = (CUSTOM_EMOJI_SIZE - resized.width) // 2
    oy = (CUSTOM_EMOJI_SIZE - resized.height) // 2
    canvas.paste(resized, (ox, oy), resized)
    canvas = smear_transparent_edges(canvas, passes=4)
    return encode_static_asset(canvas, stem=stem, prefer_png=True)


def _apply_rounded_corners(image: Image.Image, radius_ratio: float = 0.12) -> Image.Image:
    """Apply smooth anti-aliased rounded corners to an RGBA image."""
    rgba = image.convert("RGBA")
    w, h = rgba.size
    ss = 2
    radius = max(4, int(min(w, h) * radius_ratio * ss))
    mask = Image.new("L", (w * ss, h * ss), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, w * ss - 1, h * ss - 1), radius=radius, fill=255)
    mask = mask.resize((w, h), Image.Resampling.LANCZOS)
    combined_alpha = ImageChops.darker(rgba.getchannel("A"), mask)
    out = rgba.copy()
    out.putalpha(combined_alpha)
    return out


def _add_sticker_outline_and_shadow(
    image: Image.Image,
    *,
    outline_px: int = 0,
    outline_color: tuple[int, int, int] = (255, 255, 255),
    shadow: bool = False,
) -> Image.Image:
    """Add a clean die-cut white outline and/or subtle soft shadow around a transparent sticker."""
    rgba = image.convert("RGBA")
    if outline_px <= 0 and not shadow:
        return rgba

    pad = outline_px + (14 if shadow else 0) + 4
    w, h = rgba.size
    canvas = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    padded_src = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    padded_src.paste(rgba, (pad, pad), rgba)
    alpha = padded_src.getchannel("A")

    if shadow:
        shadow_alpha = alpha.filter(ImageFilter.GaussianBlur(radius=8))
        shadow_alpha = shadow_alpha.point(lambda a: int(a * 0.35))
        shadow_layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        shadow_fill = Image.new("RGBA", canvas.size, (0, 0, 0, 255))
        shadow_fill.putalpha(shadow_alpha)
        shadow_layer.paste(shadow_fill, (0, 6), shadow_fill)
        canvas = Image.alpha_composite(canvas, shadow_layer)

    if outline_px > 0:
        # Iterative circular-like dilation + light blur threshold for smooth non-blocky outline
        dilated = alpha
        # Use MaxFilter with odd kernel sizes smoothly
        steps = max(1, outline_px // 3)
        for _ in range(steps):
            dilated = dilated.filter(ImageFilter.MaxFilter(size=7))
        rem = outline_px - steps * 3
        if rem > 0:
            dilated = dilated.filter(ImageFilter.MaxFilter(size=3))
        dilated = dilated.filter(ImageFilter.GaussianBlur(radius=1.2))
        dilated = dilated.point(lambda a: 255 if a > 96 else int(a * 2.5))
        outline_layer = Image.new("RGBA", canvas.size, (*outline_color, 255))
        outline_layer.putalpha(dilated)
        canvas = Image.alpha_composite(canvas, outline_layer)

    canvas = Image.alpha_composite(canvas, padded_src)
    # Trim unused transparent margin tightly before final 512px fit
    bbox = canvas.getbbox()
    return canvas.crop(bbox) if bbox else canvas


def make_sticker(
    raw_bytes: bytes,
    *,
    outline_px: int = 0,
    rounded_corners: bool = False,
    shadow: bool = False,
    square_fit: bool = False,
    stem: str = "sticker",
) -> EncodedAsset:
    """Convert any image into a max-quality Telegram static sticker (longest side = 512 px)."""
    img, _ = load_image(raw_bytes)

    if rounded_corners:
        img = _apply_rounded_corners(img, radius_ratio=0.12)

    # First scale down huge inputs before outline/shadow so outline thickness is consistent
    if max(img.width, img.height) > 768:
        scale_pre = 768 / max(img.width, img.height)
        img = img.resize(
            (max(1, round(img.width * scale_pre)), max(1, round(img.height * scale_pre))),
            Image.Resampling.LANCZOS,
        )

    if outline_px > 0 or shadow:
        img = _add_sticker_outline_and_shadow(img, outline_px=outline_px, shadow=shadow)

    # Enforce Telegram's strict rule: one side MUST be exactly 512 px, other <= 512 px
    if img.width >= img.height:
        new_w = STICKER_MAX_SIDE
        new_h = max(1, min(STICKER_MAX_SIDE, round(img.height * (STICKER_MAX_SIDE / img.width))))
    else:
        new_h = STICKER_MAX_SIDE
        new_w = max(1, min(STICKER_MAX_SIDE, round(img.width * (STICKER_MAX_SIDE / img.height))))

    resized = img.resize((new_w, new_h), Image.Resampling.LANCZOS)

    if square_fit and (new_w != STICKER_MAX_SIDE or new_h != STICKER_MAX_SIDE):
        canvas = Image.new("RGBA", (STICKER_MAX_SIDE, STICKER_MAX_SIDE), (0, 0, 0, 0))
        canvas.paste(resized, ((STICKER_MAX_SIDE - new_w) // 2, (STICKER_MAX_SIDE - new_h) // 2), resized)
        resized = canvas

    resized = smear_transparent_edges(resized, passes=3)
    return encode_static_asset(resized, stem=stem, prefer_png=True)


def recommend_grid(width: int, height: int) -> tuple[int, int]:
    """Choose the best-fitting (cols, rows) grid for an image's natural aspect ratio.

    Keeps columns <= 6 so mosaics look crisp without wrapping on mobile screens.
    """
    ratio = width / max(1, height)
    candidates = [
        (3, 3),
        (4, 4),
        (3, 4),
        (4, 3),
        (3, 5),
        (5, 3),
        (3, 6),
        (6, 3),
        (4, 5),
        (5, 4),
        (5, 2),
        (2, 5),
        (6, 2),
        (6, 4),
        (4, 6),
    ]

    def _score(grid: tuple[int, int]) -> float:
        c, r = grid
        grid_ratio = c / r
        ratio_err = abs(math.log(ratio / grid_ratio))
        # Slight preference for rich detail (12–20 tiles) over tiny 9-tile grids
        tiles = c * r
        size_penalty = abs(tiles - 16) * 0.012
        return ratio_err + size_penalty

    return min(candidates, key=_score)


def parse_grid_text(text: str) -> tuple[tuple[int, int] | None, str | None]:
    """Parse user-entered custom grid string like '3x3', '4х4', '6*4', '5 3'.

    Returns `(grid, error_message)`.
    """
    cleaned = text.strip().lower()
    match = re.fullmatch(r"(\d{1,2})\s*[xх×*:/\-\s]\s*(\d{1,2})", cleaned)
    if not match:
        return None, (
            "Не удалось распознать размер сетки.\n"
            "Отправь в формате <code>ШxВ</code>, например: <code>3x3</code>, <code>4x4</code>, <code>6x3</code>."
        )

    cols = int(match.group(1))
    rows = int(match.group(2))
    if cols < 1 or rows < 1:
        return None, "Ширина и высота должны быть не меньше 1."
    if cols > MAX_PUZZLE_DIM or rows > MAX_PUZZLE_DIM:
        return None, f"Максимум {MAX_PUZZLE_DIM} тайлов по одной стороне (например, до 10×10)."
    total = cols * rows
    if total < 2:
        return None, "Для пазла нужно минимум 2 тайла (например, 2×2 или 2×1). Для 1 эмодзи используй режим «Премиум эмодзи»."
    if total > MAX_PUZZLE_TILES:
        return None, (
            f"Сетка {cols}×{rows} = {total} тайлов превышает лимит Telegram "
            f"({MAX_PUZZLE_TILES} премиум эмодзи в одном сообщении)."
        )
    return (cols, rows), None


def slice_puzzle(
    raw_bytes: bytes,
    cols: int,
    rows: int,
    *,
    fit_mode: FitMode = "fit",
    seam_mode: SeamMode = "seamless",
    sharpen: bool = True,
) -> PuzzleResult:
    """Slice an image into `cols * rows` seamless 100x100 Telegram custom emoji tiles.

    - `fit_mode="fit"`: preserves natural aspect ratio inside `(cols*inner)x(rows*inner)`
      with transparent outer edges + edge-smearing (zero distortion, zero crop).
    - `fit_mode="cover"`: center-crops to exact `cols:rows` ratio so every tile is 100% filled.
    - `seam_mode="seamless"`: full 100x100 edge-to-edge tiles for bubble-free emoji mosaics.
    - `seam_mode="text_safe"`: 94x94 core + 3px edge-smeared padding per tile for text posts.
    """
    if cols < 1 or rows < 1 or cols * rows > MAX_PUZZLE_TILES:
        raise ValueError(f"Invalid puzzle grid: {cols}x{rows}")

    img, _ = load_image(raw_bytes)
    pad = 0 if seam_mode == "seamless" else 3
    inner = CUSTOM_EMOJI_SIZE - 2 * pad
    canvas_w = cols * inner
    canvas_h = rows * inner

    if fit_mode == "cover":
        mosaic = ImageOps.fit(
            img,
            (canvas_w, canvas_h),
            method=Image.Resampling.LANCZOS,
            centering=(0.5, 0.5),
        )
    else:
        scale = min(canvas_w / img.width, canvas_h / img.height)
        new_w = max(1, round(img.width * scale))
        new_h = max(1, round(img.height * scale))
        resized = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
        mosaic = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        ox = (canvas_w - new_w) // 2
        oy = (canvas_h - new_h) // 2
        mosaic.paste(resized, (ox, oy), resized)

    # IMPORTANT: Sharpen the FULL mosaic BEFORE slicing so seams never get edge halos!
    if sharpen:
        mosaic = _apply_crisp_sharpen(mosaic, strength="light")

    tiles: list[EncodedAsset] = []
    idx = 0
    for r in range(rows):
        for c in range(cols):
            idx += 1
            x0, y0 = c * inner, r * inner
            tile_core = mosaic.crop((x0, y0, x0 + inner, y0 + inner))
            if pad > 0:
                tile = Image.new("RGBA", (CUSTOM_EMOJI_SIZE, CUSTOM_EMOJI_SIZE), (0, 0, 0, 0))
                tile.paste(tile_core, (pad, pad), tile_core)
            else:
                tile = tile_core

            # Eliminate dark bilinear halos on any tile containing transparent pixels
            tile = smear_transparent_edges(tile, passes=4)
            tiles.append(encode_static_asset(tile, stem=f"tile_{idx:03d}", prefer_png=True))

    return PuzzleResult(
        cols=cols,
        rows=rows,
        fit_mode=fit_mode,
        seam_mode=seam_mode,
        tiles=tiles,
    )


def render_puzzle_preview(
    raw_bytes: bytes,
    cols: int,
    rows: int,
    *,
    fit_mode: FitMode = "fit",
    max_preview_dim: int = 720,
) -> bytes:
    """Render a crisp visual preview of the puzzle grid cut lines over a dark checkerboard."""
    img, _ = load_image(raw_bytes)
    cell = max(48, min(140, max_preview_dim // max(cols, rows)))
    canvas_w = cols * cell
    canvas_h = rows * cell

    # Subtle dark studio checkerboard background (makes transparency clearly visible)
    bg = Image.new("RGBA", (canvas_w, canvas_h), (28, 32, 40, 255))
    bg_draw = ImageDraw.Draw(bg)
    sq = max(12, cell // 4)
    for y in range(0, canvas_h, sq):
        for x in range(0, canvas_w, sq):
            if ((x // sq) + (y // sq)) % 2 == 1:
                bg_draw.rectangle((x, y, x + sq - 1, y + sq - 1), fill=(36, 41, 52, 255))

    if fit_mode == "cover":
        fitted = ImageOps.fit(img, (canvas_w, canvas_h), method=Image.Resampling.LANCZOS)
        bg = Image.alpha_composite(bg, fitted)
    else:
        scale = min(canvas_w / img.width, canvas_h / img.height)
        nw = max(1, round(img.width * scale))
        nh = max(1, round(img.height * scale))
        resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
        layer = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        layer.paste(resized, ((canvas_w - nw) // 2, (canvas_h - nh) // 2), resized)
        bg = Image.alpha_composite(bg, layer)

    # Translucent glowing grid overlay
    grid_overlay = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grid_overlay)
    for c in range(1, cols):
        x = c * cell
        gdraw.line([(x, 0), (x, canvas_h)], fill=(0, 0, 0, 120), width=3)
        gdraw.line([(x, 0), (x, canvas_h)], fill=(255, 255, 255, 200), width=1)
    for r in range(1, rows):
        y = r * cell
        gdraw.line([(0, y), (canvas_w, y)], fill=(0, 0, 0, 120), width=3)
        gdraw.line([(0, y), (canvas_w, y)], fill=(255, 255, 255, 200), width=1)
    gdraw.rectangle((0, 0, canvas_w - 1, canvas_h - 1), outline=(140, 200, 255, 220), width=3)

    final = Image.alpha_composite(bg, grid_overlay).convert("RGB")
    buf = io.BytesIO()
    final.save(buf, format="JPEG", quality=92, optimize=True)
    return buf.getvalue()
