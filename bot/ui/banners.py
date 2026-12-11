"""Programmatic generator for sleek, looping H.264 MP4 studio banners (Telegram GIF headers).

Telegram displays silent H.264 MP4 files sent with `send_animation` as crisp,
smooth looping GIF banners with minimal file size (~35–70 KB each).
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Literal

from PIL import Image, ImageDraw, ImageFilter, ImageFont

BannerName = Literal["home", "upload", "puzzle", "emoji", "sticker"]

BANNER_WIDTH = 640
BANNER_HEIGHT = 220
FPS = 24
DURATION_SECONDS = 3.0
TOTAL_FRAMES = int(FPS * DURATION_SECONDS)

# Palettes inspired by refined dark-metallic Telegram iOS aesthetics
_PALETTES: dict[BannerName, tuple[tuple[int, int, int], tuple[int, int, int], tuple[int, int, int]]] = {
    "home": ((42, 46, 56), (92, 98, 112), (168, 210, 255)),
    "upload": ((38, 44, 52), (86, 94, 106), (130, 195, 255)),
    "puzzle": ((34, 42, 62), (76, 98, 146), (118, 190, 255)),
    "emoji": ((48, 38, 66), (108, 84, 148), (220, 170, 255)),
    "sticker": ((32, 52, 56), (72, 114, 118), (130, 235, 210)),
}


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size=size)
    return ImageFont.load_default()


def _make_background(
    width: int,
    height: int,
    c_dark: tuple[int, int, int],
    c_mid: tuple[int, int, int],
    c_accent: tuple[int, int, int],
    phase: float,
) -> Image.Image:
    """Create a smooth animated metallic/glass gradient background."""
    # Render small gradient and upscale bicubically for silky smooth banding-free glow
    gw, gh = 160, 55
    bg = Image.new("RGB", (gw, gh))
    px = bg.load()
    assert px is not None

    angle = phase * 2 * math.pi
    orb1_x = 0.5 + 0.30 * math.cos(angle)
    orb1_y = 0.48 + 0.18 * math.sin(angle)
    orb2_x = 0.5 - 0.34 * math.cos(angle + 1.1)
    orb2_y = 0.52 - 0.16 * math.sin(angle + 1.1)

    for y in range(gh):
        ny = y / (gh - 1)
        for x in range(gw):
            nx = x / (gw - 1)
            # Base diagonal metallic sheen
            base_t = max(0.0, min(1.0, 0.35 + 0.45 * nx + 0.25 * (1.0 - ny)))
            r = c_dark[0] + (c_mid[0] - c_dark[0]) * base_t
            g = c_dark[1] + (c_mid[1] - c_dark[1]) * base_t
            b = c_dark[2] + (c_mid[2] - c_dark[2]) * base_t

            # Soft drifting atmospheric light orbs
            d1 = math.hypot((nx - orb1_x) * 1.4, (ny - orb1_y) * 1.0)
            glow1 = math.exp(-d1 * d1 * 6.5) * 0.48
            d2 = math.hypot((nx - orb2_x) * 1.3, (ny - orb2_y) * 1.0)
            glow2 = math.exp(-d2 * d2 * 5.0) * 0.28

            r = min(255, int(r + c_accent[0] * glow1 + c_mid[0] * glow2))
            g = min(255, int(g + c_accent[1] * glow1 + c_mid[1] * glow2))
            b = min(255, int(b + c_accent[2] * glow1 + c_mid[2] * glow2))
            px[x, y] = (r, g, b)

    return bg.resize((width, height), Image.Resampling.BICUBIC)


def _draw_sparkle(draw: ImageDraw.ImageDraw, cx: float, cy: float, radius: float, color: tuple[int, int, int, int]) -> None:
    """Draw a crisp 4-point star sparkle."""
    if radius <= 1.0:
        return
    inner = radius * 0.26
    pts = [
        (cx, cy - radius),
        (cx + inner, cy - inner),
        (cx + radius, cy),
        (cx + inner, cy + inner),
        (cx, cy + radius),
        (cx - inner, cy + inner),
        (cx - radius, cy),
        (cx - inner, cy - inner),
    ]
    draw.polygon(pts, fill=color)


def _draw_home_emblem(overlay: ImageDraw.ImageDraw, cx: float, cy: float, phase: float) -> None:
    """Faceted levitating crystal diamond inspired by premium Telegram style."""
    bob = math.sin(phase * 2 * math.pi) * 10.0
    y0 = cy + bob

    # Soft shadow beneath diamond
    shadow_w = 68 - bob * 0.6
    overlay.ellipse(
        (cx - shadow_w, cy + 78, cx + shadow_w, cy + 96),
        fill=(10, 12, 18, 70),
    )

    # Outer diamond coordinates (2x supersampled coordinates)
    top_l = (cx - 56, y0 - 52)
    top_r = (cx + 56, y0 - 52)
    mid_l = (cx - 92, y0 - 6)
    mid_r = (cx + 92, y0 - 6)
    bot = (cx, y0 + 82)
    in_l = (cx - 34, y0 - 6)
    in_r = (cx + 34, y0 - 6)

    # Facet shading with gentle animated shimmer
    shimmer = 0.5 + 0.5 * math.sin(phase * 2 * math.pi)
    c_top = (242, 246, 255, 245)
    c_tl = (206, 216, 232, 245)
    c_tr = (224, 232, 246, 245)
    c_bl = (150, 162, 182, 245)
    c_bm = (int(184 + 26 * shimmer), int(196 + 24 * shimmer), int(218 + 22 * shimmer), 245)
    c_br = (130, 142, 162, 245)
    stroke = (60, 68, 82, 255)

    overlay.polygon([top_l, top_r, in_r, in_l], fill=c_top, outline=stroke)
    overlay.polygon([top_l, in_l, mid_l], fill=c_tl, outline=stroke)
    overlay.polygon([top_r, mid_r, in_r], fill=c_tr, outline=stroke)
    overlay.polygon([mid_l, in_l, bot], fill=c_bl, outline=stroke)
    overlay.polygon([in_l, in_r, bot], fill=c_bm, outline=stroke)
    overlay.polygon([in_r, mid_r, bot], fill=c_br, outline=stroke)

    # Crisp outline border
    overlay.line([top_l, top_r, mid_r, bot, mid_l, top_l], fill=stroke, width=5, joint="curve")

    # Twinkling glints on corners
    s1 = 18.0 * (0.45 + 0.55 * abs(math.sin(phase * 2 * math.pi)))
    s2 = 13.0 * (0.45 + 0.55 * abs(math.cos(phase * 2 * math.pi + 0.8)))
    _draw_sparkle(overlay, cx - 54, y0 - 18, s1, (255, 255, 255, 245))
    _draw_sparkle(overlay, cx + 64, y0 - 44, s2, (215, 238, 255, 225))


def _draw_upload_emblem(overlay: ImageDraw.ImageDraw, cx: float, cy: float, phase: float) -> None:
    """Floating circular glass badge with smooth pulsing drop-in arrow."""
    pulse = math.sin(phase * 2 * math.pi)
    arrow_dy = pulse * 10.0

    # Tray/dock line at bottom
    tray_y = cy + 62
    overlay.rounded_rectangle(
        (cx - 72, tray_y - 8, cx + 72, tray_y + 16),
        radius=12,
        fill=(26, 30, 38, 175),
        outline=(210, 225, 245, 130),
        width=3,
    )

    # Frosted dark glass circle
    r = 66 + pulse * 2.5
    overlay.ellipse(
        (cx - r, cy - r - 10, cx + r, cy + r - 10),
        fill=(32, 36, 44, 210),
        outline=(235, 242, 255, 150),
        width=4,
    )

    # Crisp downward arrow
    ay = cy - 10 + arrow_dy
    overlay.line([(cx, ay - 30), (cx, ay + 24)], fill=(246, 250, 255, 250), width=10)
    overlay.line([(cx - 24, ay + 2), (cx, ay + 28), (cx + 24, ay + 2)], fill=(246, 250, 255, 250), width=10, joint="curve")


def _draw_puzzle_emblem(overlay: ImageDraw.ImageDraw, cx: float, cy: float, phase: float) -> None:
    """3x3 glowing seamless mosaic tiles gently breathing together into unity."""
    # Smooth ease: separate slightly then snap seamlessly together
    sep = (0.5 - 0.5 * math.cos(phase * 2 * math.pi)) ** 2 * 14.0
    tile = 44
    colors = [
        (132, 198, 255), (166, 216, 255), (198, 232, 255),
        (114, 176, 248), (156, 206, 255), (182, 222, 255),
        (96, 154, 238), (138, 188, 250), (168, 210, 255),
    ]
    for row in range(3):
        for col in range(3):
            dx = (col - 1) * (tile + sep)
            dy = (row - 1) * (tile + sep)
            x0 = cx + dx - tile / 2
            y0 = cy + dy - tile / 2
            c = colors[row * 3 + col]
            rad = max(2, int(sep * 0.6))
            overlay.rounded_rectangle(
                (x0, y0, x0 + tile, y0 + tile),
                radius=rad,
                fill=(c[0], c[1], c[2], 230),
                outline=(255, 255, 255, 180 if sep > 2 else 70),
                width=2,
            )
    if sep < 2.5:
        _draw_sparkle(overlay, cx + 68, cy - 64, 18.0, (255, 255, 255, 240))


def _draw_emoji_emblem(overlay: ImageDraw.ImageDraw, cx: float, cy: float, phase: float) -> None:
    """Luminous custom emoji orb with orbiting premium sparkles."""
    bob = math.sin(phase * 2 * math.pi) * 7.0
    y0 = cy + bob
    r = 66
    overlay.ellipse(
        (cx - r, y0 - r, cx + r, y0 + r),
        fill=(235, 216, 255, 235),
        outline=(255, 255, 255, 210),
        width=5,
    )
    # Eyes & cheerful smile
    overlay.ellipse((cx - 28, y0 - 20, cx - 12, y0 - 4), fill=(54, 42, 82, 255))
    overlay.ellipse((cx + 12, y0 - 20, cx + 28, y0 - 4), fill=(54, 42, 82, 255))
    overlay.arc((cx - 32, y0 - 6, cx + 32, y0 + 36), start=15, end=165, fill=(54, 42, 82, 255), width=8)

    # Orbiting sparkles
    for i, (ang_off, dist, sz) in enumerate([(0.0, 96, 20), (2.2, 88, 14), (4.3, 94, 16)]):
        ang = phase * 2 * math.pi + ang_off
        sx = cx + math.cos(ang) * dist
        sy = cy + math.sin(ang) * (dist * 0.55)
        twinkle = 0.55 + 0.45 * math.sin(phase * 4 * math.pi + i)
        _draw_sparkle(overlay, sx, sy, sz * twinkle, (255, 246, 255, 240))


def _draw_sticker_emblem(overlay: ImageDraw.ImageDraw, cx: float, cy: float, phase: float) -> None:
    """Glossy die-cut sticker card with subtle animated corner peel."""
    bob = math.sin(phase * 2 * math.pi) * 6.0
    peel = 26 + 10 * (0.5 + 0.5 * math.sin(phase * 2 * math.pi))
    y0 = cy + bob
    half = 66

    # Main sticker polygon with bottom-right corner cut for peel fold
    x_l, x_r = cx - half, cx + half
    y_t, y_b = y0 - half, y0 + half
    pts = [
        (x_l, y_t),
        (x_r, y_t),
        (x_r, y_b - peel),
        (x_r - peel, y_b),
        (x_l, y_b),
    ]
    overlay.polygon(pts, fill=(238, 252, 248, 240), outline=(48, 86, 88, 240))
    overlay.line(pts + [pts[0]], fill=(48, 86, 88, 240), width=5, joint="curve")

    # Curled peel triangle
    fold = [
        (x_r, y_b - peel),
        (x_r - peel, y_b - peel),
        (x_r - peel, y_b),
    ]
    overlay.polygon(fold, fill=(140, 212, 198, 245), outline=(48, 86, 88, 240))

    # Minimal star graphic inside sticker
    _draw_sparkle(overlay, cx - 10, y0 - 8, 26.0, (54, 134, 130, 235))


def _render_frame(name: BannerName, phase: float, brand_name: str) -> Image.Image:
    """Render one anti-aliased frame (2x supersampled overlay composited onto gradient)."""
    c_dark, c_mid, c_accent = _PALETTES[name]
    bg = _make_background(BANNER_WIDTH, BANNER_HEIGHT, c_dark, c_mid, c_accent, phase).convert("RGBA")

    # 2x supersampled crisp vector overlay
    ss = 2
    layer = Image.new("RGBA", (BANNER_WIDTH * ss, BANNER_HEIGHT * ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx, cy = (BANNER_WIDTH * ss) / 2, (BANNER_HEIGHT * ss) / 2

    if name == "home":
        _draw_home_emblem(draw, cx, cy, phase)
    elif name == "upload":
        _draw_upload_emblem(draw, cx, cy, phase)
    elif name == "puzzle":
        _draw_puzzle_emblem(draw, cx, cy, phase)
    elif name == "emoji":
        _draw_emoji_emblem(draw, cx, cy, phase)
    elif name == "sticker":
        _draw_sticker_emblem(draw, cx, cy, phase)

    # Subtle bottom-right brand watermark (just like IMG_2899 / IMG_2900)
    font = _load_font(22 * ss // 2)
    bbox = draw.textbbox((0, 0), brand_name, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(
        (BANNER_WIDTH * ss - tw - 28, BANNER_HEIGHT * ss - th - 20),
        brand_name,
        font=font,
        fill=(255, 255, 255, 135),
    )

    layer_small = layer.resize((BANNER_WIDTH, BANNER_HEIGHT), Image.Resampling.LANCZOS)
    combined = Image.alpha_composite(bg, layer_small)

    # Subtle vignette border for glassy card polish
    vignette = Image.new("RGBA", (BANNER_WIDTH, BANNER_HEIGHT), (0, 0, 0, 0))
    vdraw = ImageDraw.Draw(vignette)
    vdraw.rectangle((0, 0, BANNER_WIDTH - 1, BANNER_HEIGHT - 1), outline=(255, 255, 255, 35), width=2)
    combined = Image.alpha_composite(combined, vignette)
    return combined.convert("RGB")


def _encode_mp4(frames: list[Image.Image], output_path: Path) -> Path:
    """Encode PIL RGB frames into a compact, Telegram-friendly H.264 MP4."""
    import av

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with av.open(str(output_path), mode="w", format="mp4") as container:
        stream = container.add_stream("libx264", rate=FPS)
        stream.width = BANNER_WIDTH
        stream.height = BANNER_HEIGHT
        stream.pix_fmt = "yuv420p"
        stream.options = {"crf": "23", "preset": "fast", "movflags": "+faststart"}

        for img in frames:
            vframe = av.VideoFrame.from_image(img)
            for packet in stream.encode(vframe):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return output_path


def _encode_gif(frames: list[Image.Image], output_path: Path) -> Path:
    """Fallback animated GIF encoder if PyAV/libx264 is unavailable."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    duration_ms = int(1000 / FPS)
    frames[0].save(
        output_path,
        save_all=True,
        append_images=frames[1:],
        duration=duration_ms,
        loop=0,
        optimize=True,
    )
    return output_path


def ensure_banner(name: BannerName, banners_dir: Path, brand_name: str = "EmojiStudio") -> Path:
    """Generate (if missing) and return path to an animated studio banner."""
    safe_brand = "".join(ch for ch in brand_name.lower() if ch.isalnum()) or "studio"
    mp4_path = banners_dir / f"{name}_{safe_brand}.mp4"
    gif_path = banners_dir / f"{name}_{safe_brand}.gif"
    if mp4_path.exists() and mp4_path.stat().st_size > 1024:
        return mp4_path
    if gif_path.exists() and gif_path.stat().st_size > 1024:
        return gif_path

    frames = [_render_frame(name, idx / TOTAL_FRAMES, brand_name) for idx in range(TOTAL_FRAMES)]
    try:
        return _encode_mp4(frames, mp4_path)
    except Exception:
        return _encode_gif(frames, gif_path)


def ensure_all_banners(banners_dir: Path, brand_name: str = "EmojiStudio") -> dict[BannerName, Path]:
    """Generate all studio banners at startup so runtime menu switches are instant."""
    names: tuple[BannerName, ...] = ("home", "upload", "puzzle", "emoji", "sticker")
    return {name: ensure_banner(name, banners_dir, brand_name) for name in names}
