"""Build the Heron brand assets from the AIGC source image.

The mark itself is generated with an image model (prompt + model in
`assets/brand/prompts.json`); this script does the deterministic rest: it cuts
the heron out of the generated background, recolours it with the brand palette,
and writes the icon sizes, favicons, `.ico` and the alternate palettes.

    python scripts/brand-from-aigc.py

Requires Pillow + numpy (both bundled with the workspace Python).
"""

from __future__ import annotations

from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets" / "brand" / "source" / "aigc-warm-heron.png"
OUT = ROOT / "assets" / "brand"
WEB = ROOT / "web" / "public"
ALT = OUT / "alternatives"

CREAM = (246, 243, 238)
ACCENT = (180, 83, 47)
CYAN = (87, 224, 216)
TEAL_TOP = (28, 92, 92)
TEAL_BOTTOM = (13, 47, 52)


def gradient_tile(size: int, top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    base = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(base)
    for y in range(size):
        ratio = y / max(1, size - 1)
        color = tuple(round(top[i] + (bottom[i] - top[i]) * ratio) for i in range(3))
        draw.line([(0, y), (size, y)], fill=color)
    return base.convert("RGBA")


def rounded(image: Image.Image, radius_ratio: float = 0.226) -> Image.Image:
    size = image.width
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * radius_ratio), fill=255)
    result = image.convert("RGBA")
    result.putalpha(mask)
    return result


def colorize(mark: Image.Image, color: tuple[int, int, int]) -> Image.Image:
    array = np.asarray(mark)
    output = np.zeros_like(array)
    for channel in range(3):
        output[..., channel] = color[channel]
    output[..., 3] = array[..., 3]
    return Image.fromarray(output, mode="RGBA")


def largest_component(mask: np.ndarray, seed: tuple[int, int]) -> np.ndarray:
    height, width = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    queue: deque[tuple[int, int]] = deque([seed])
    seen[seed[1], seed[0]] = True
    while queue:
        x, y = queue.popleft()
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < width and 0 <= ny < height and mask[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                queue.append((nx, ny))
    return seen


def extract_mark(source: Image.Image) -> Image.Image:
    """Cut the heron out of its generated background.

    The generated background is a vertical gradient, so the key colour is
    estimated per row from the left edge (the bird never reaches it). The
    largest connected foreground region is the bird; its eye stays a hole.
    """
    array = np.asarray(source).astype(np.int16)
    background = np.median(array[:, :8, :], axis=1)
    distance = np.sqrt(((array - background[:, None, :]) ** 2).sum(axis=2))
    bird = largest_component(distance > 30, seed=(640, 420))
    alpha = Image.fromarray((bird.astype(np.uint8) * 255), mode="L")
    alpha = alpha.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    alpha = alpha.point(lambda value: 255 if value > 128 else 0)
    bbox = alpha.getbbox()
    if bbox is None:
        raise SystemExit("could not find the heron mark in the source image")
    mark = source.crop(bbox).convert("RGBA")
    mark.putalpha(alpha.crop(bbox))
    return mark


def scaled(mark: Image.Image, canvas: int, coverage: float) -> Image.Image:
    target = max(1, int(canvas * coverage))
    scale = min(target / mark.width, target / mark.height)
    return mark.resize((max(1, round(mark.width * scale)), max(1, round(mark.height * scale))), Image.LANCZOS)


def compose(
    mark: Image.Image,
    coverage: float,
    top: tuple[int, int, int],
    bottom: tuple[int, int, int],
    mark_color: tuple[int, int, int],
    ring_color: tuple[int, int, int] | None = None,
) -> Image.Image:
    tile = gradient_tile(1024, top, bottom)
    if ring_color is not None:
        rings = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
        draw = ImageDraw.Draw(rings)
        draw.ellipse([212, 212, 812, 812], outline=(*ring_color, 26), width=6)
        draw.ellipse([152, 152, 872, 872], outline=(*ring_color, 13), width=4)
        tile.alpha_composite(rings)
    artwork = scaled(mark, 1024, coverage)
    tile.alpha_composite(colorize(artwork, mark_color), ((1024 - artwork.width) // 2, (1024 - artwork.height) // 2))
    return tile


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    ALT.mkdir(parents=True, exist_ok=True)
    WEB.mkdir(parents=True, exist_ok=True)
    source = Image.open(SOURCE).convert("RGB")
    mark = extract_mark(source)

    # Default: deep teal tile, cream heron, two faint "always watching" rings.
    default = compose(mark, 0.60, TEAL_TOP, TEAL_BOTTOM, CREAM, CREAM)
    square = default
    rounded_icon = rounded(default)
    rounded_icon.save(OUT / "heron-icon-1024.png")
    rounded_icon.resize((512, 512), Image.LANCZOS).save(OUT / "heron-icon-512.png")
    for size in (256, 128, 64, 32, 16):
        rounded_icon.resize((size, size), Image.LANCZOS).save(OUT / f"heron-icon-{size}.png")
    square.save(OUT / "heron-icon-square-1024.png")
    square.resize((256, 256), Image.LANCZOS).save(OUT / "heron-icon-square-256.png")
    rounded_icon.save(WEB / "heron-icon.png")
    square.resize((180, 180), Image.LANCZOS).save(WEB / "apple-touch-icon.png")
    square.save(
        OUT / "heron.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    # 16–32 px favicons: bigger mark, no rings.
    small = rounded(compose(mark, 0.78, TEAL_TOP, TEAL_BOTTOM, CREAM))
    small.resize((32, 32), Image.LANCZOS).save(WEB / "favicon-32.png")
    small.resize((16, 16), Image.LANCZOS).save(WEB / "favicon-16.png")

    # Transparent in-app glyph, tinted with the UI accent so the shell stays warm.
    glyph_mark = scaled(mark, 1024, 0.60)
    glyph = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    glyph.alpha_composite(colorize(glyph_mark, ACCENT), ((1024 - glyph_mark.width) // 2, (1024 - glyph_mark.height) // 2))
    glyph.save(OUT / "heron-glyph.png")
    glyph.resize((512, 512), Image.LANCZOS).save(OUT / "heron-glyph-512.png")
    glyph.resize((512, 512), Image.LANCZOS).save(WEB / "heron-glyph.png")

    # Alternate palettes (documented in the brand README, not wired into the app).
    variants = {
        "warm": compose(mark, 0.60, (200, 103, 60), (150, 64, 36), CREAM, CREAM),
        "dark": compose(mark, 0.60, (24, 33, 38), (11, 16, 19), CYAN, CYAN),
        "light": compose(mark, 0.60, (250, 246, 238), (230, 220, 205), ACCENT, ACCENT),
    }
    for name, image in variants.items():
        rounded(image).resize((512, 512), Image.LANCZOS).save(ALT / f"{name}-512.png")
        image.save(ALT / f"{name}-square-1024.png")

    print("brand assets written to", OUT)


if __name__ == "__main__":
    main()
