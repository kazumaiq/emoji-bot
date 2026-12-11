"""Tests for image_engine: custom emojis, 512px stickers, edge-smearing, and seamless puzzles."""

from __future__ import annotations

import io

from PIL import Image, ImageDraw

from bot.services.image_engine import (
    CUSTOM_EMOJI_SIZE,
    MAX_STATIC_BYTES,
    STICKER_MAX_SIDE,
    load_image,
    make_custom_emoji,
    make_sticker,
    parse_grid_text,
    recommend_grid,
    render_puzzle_preview,
    slice_puzzle,
    smear_transparent_edges,
)


def _make_sample_png(width: int, height: int, *, transparent: bool = True) -> bytes:
    mode = "RGBA" if transparent else "RGB"
    bg = (0, 0, 0, 0) if transparent else (40, 80, 160)
    img = Image.new(mode, (width, height), bg)
    draw = ImageDraw.Draw(img)
    margin_x = width // 8 if transparent else 0
    margin_y = height // 8 if transparent else 0
    draw.rectangle(
        (margin_x, margin_y, width - margin_x - 1, height - margin_y - 1),
        fill=(245, 140, 60, 255) if transparent else (245, 140, 60),
    )
    draw.ellipse(
        (width // 4, height // 4, 3 * width // 4, 3 * height // 4),
        fill=(60, 200, 255, 255) if transparent else (60, 200, 255),
    )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_smear_transparent_edges_eliminates_black_border_halos() -> None:
    # Bright white square surrounded by (0, 0, 0, 0) transparent pixels
    img = Image.new("RGBA", (40, 40), (0, 0, 0, 0))
    for y in range(10, 30):
        for x in range(10, 30):
            img.putpixel((x, y), (255, 255, 255, 255))

    smeared = smear_transparent_edges(img, passes=4)
    # Alpha must stay 0 outside the square
    assert smeared.getpixel((9, 15))[3] == 0
    # RGB immediately outside the square must be white (255, 255, 255), NOT black (0, 0, 0)!
    assert smeared.getpixel((9, 15))[:3] == (255, 255, 255)
    assert smeared.getpixel((30, 15))[:3] == (255, 255, 255)
    assert smeared.getpixel((15, 9))[:3] == (255, 255, 255)
    assert smeared.getpixel((15, 30))[:3] == (255, 255, 255)
    # Interior opaque pixels untouched
    assert smeared.getpixel((15, 15)) == (255, 255, 255, 255)


def test_make_custom_emoji_strict_100x100_preserves_alpha() -> None:
    raw = _make_sample_png(600, 900, transparent=True)
    for mode in ("fit", "cover"):
        asset = make_custom_emoji(raw, fit_mode=mode, sharpen=True)  # type: ignore[arg-type]
        assert asset.width == CUSTOM_EMOJI_SIZE
        assert asset.height == CUSTOM_EMOJI_SIZE
        assert len(asset.data) <= MAX_STATIC_BYTES
        out_img, info = load_image(asset.data)
        assert out_img.size == (100, 100)
        assert info.has_alpha is True


def test_make_sticker_strict_512_max_side_and_enhancements() -> None:
    raw_portrait = _make_sample_png(700, 1400, transparent=True)
    st = make_sticker(raw_portrait)
    assert st.height == STICKER_MAX_SIDE
    assert st.width == 256
    assert len(st.data) <= MAX_STATIC_BYTES

    raw_landscape = _make_sample_png(1200, 600, transparent=False)
    st_fancy = make_sticker(
        raw_landscape,
        outline_px=12,
        rounded_corners=True,
        shadow=True,
        square_fit=True,
    )
    assert st_fancy.width == STICKER_MAX_SIDE
    assert st_fancy.height == STICKER_MAX_SIDE
    assert len(st_fancy.data) <= MAX_STATIC_BYTES
    _, info = load_image(st_fancy.data)
    assert info.has_alpha is True


def test_slice_puzzle_seamless_and_fit_and_large_grid() -> None:
    # Solid bright color photo in cover + seamless mode must produce uniform seamless tiles
    raw_solid = _make_sample_png(900, 1200, transparent=False)

    res_3x4 = slice_puzzle(raw_solid, 3, 4, fit_mode="fit", seam_mode="seamless", sharpen=True)
    assert res_3x4.total_tiles == 12
    for tile in res_3x4.tiles:
        assert tile.width == 100 and tile.height == 100
        assert len(tile.data) <= MAX_STATIC_BYTES

    # Verify text_safe mode adds transparent 3px border with edge-smeared RGB
    res_text = slice_puzzle(raw_solid, 2, 2, fit_mode="cover", seam_mode="text_safe", sharpen=False)
    assert res_text.total_tiles == 4
    first_img, _ = load_image(res_text.tiles[0].data)
    assert first_img.getpixel((0, 50))[3] == 0
    assert first_img.getpixel((50, 50))[3] == 255
    # Smeared edge should match non-black border color, not (0, 0, 0)
    assert first_img.getpixel((2, 50))[:3] != (0, 0, 0)

    # Verify >50 tiles grid (8x8 = 64 tiles)
    res_8x8 = slice_puzzle(raw_solid, 8, 8, fit_mode="cover", seam_mode="seamless", sharpen=True)
    assert res_8x8.total_tiles == 64


def test_parse_grid_text_and_recommend_grid() -> None:
    assert parse_grid_text("3x3") == ((3, 3), None)
    assert parse_grid_text("4х4") == ((4, 4), None)  # Cyrillic х
    assert parse_grid_text("6 * 3") == ((6, 3), None)
    assert parse_grid_text("5:4") == ((5, 4), None)
    assert parse_grid_text("7 4") == ((7, 4), None)

    assert parse_grid_text("1x1")[0] is None
    assert parse_grid_text("11x10")[0] is None  # > 100 tiles
    assert parse_grid_text("15x2")[0] is None  # > 12 per side
    assert parse_grid_text("abc")[0] is None

    sq_c, sq_r = recommend_grid(1000, 1000)
    assert sq_c == sq_r

    port_c, port_r = recommend_grid(600, 1200)
    assert port_r > port_c

    land_c, land_r = recommend_grid(1600, 900)
    assert land_c > land_r


def test_render_puzzle_preview_outputs_valid_jpeg() -> None:
    raw = _make_sample_png(800, 1000, transparent=True)
    preview = render_puzzle_preview(raw, 4, 5, fit_mode="fit")
    img = Image.open(io.BytesIO(preview))
    assert img.format == "JPEG"
    assert img.width > 0 and img.height > 0
