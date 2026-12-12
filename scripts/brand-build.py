"""Render every shipping asset from the brand SVG masters.

Masters (all produced by scripts/brand-compose.py from one Seedream artwork):

    heron-mark.svg        normal line weight, light theme
    heron-mark-bold.svg   +5 stroke expansion, for 32-64px
    heron-mark-small.svg  +11 stroke expansion, for 16-24px
    heron-mark-dark.svg   dark-theme palette

Outputs: the light-theme icon ladder, the transparent glyphs, the square icon,
the Windows .ico (dark slate tile, one optical master per frame) and the copies
under web/public.

    python scripts/brand-build.py
"""

import io
import os
import re
import struct
import subprocess

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAND = os.path.join(ROOT, "assets", "brand")
WEB = os.path.join(ROOT, "web", "public")
TMP = os.path.join(ROOT, ".tmp-brand-build")
APP_QA = os.path.join(ROOT, ".tmp-icon")

CANVAS = 1024
TILE_RADIUS = 230.4
CANVAS_LIGHT = "#f5f6f7"
CANVAS_DARK = "#0b0d10"

CHROME = os.environ.get(
    "CHROME_PATH", r"C:\Program Files\Google\Chrome\Application\chrome.exe"
)

# which master every export size uses (optical sizing)
ICON_PLAN = {
    1024: "heron-mark.svg",
    512: "heron-mark.svg",
    256: "heron-mark.svg",
    128: "heron-mark.svg",
    64: "heron-mark-bold.svg",
    48: "heron-mark-bold.svg",
    32: "heron-mark-bold.svg",
    24: "heron-mark-small.svg",
    16: "heron-mark-small.svg",
}
GLYPH_PLAN = {
    1024: "heron-mark.svg",
    512: "heron-mark.svg",
    256: "heron-mark.svg",
    128: "heron-mark-bold.svg",
    64: "heron-mark-bold.svg",
}

# ---------------------------------------------------------------------------
# Windows app icon (.ico)
#
# Windows paints the taskbar / tray / window / notification icon on both dark
# and light chrome and usually asks for 16-32 px. The light-theme PNG ladder
# above stays unchanged for docs and the web; the .ico gets its own dark slate
# tile with light-stroke artwork, and every frame is composed independently from
# the optical master that reads best at that size:
#
#   16/24 px - solid silhouette (a 1 px line drawing is a grey smudge this small)
#   32-64 px - bold line drawing, slightly boosted alpha for crisp strokes
#   128/256  - normal line drawing on the same tile
# ---------------------------------------------------------------------------
APP_BACKGROUND = "#0e1116"
APP_ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
APP_ICON_PLAN = {
    16: ("solid", "bold"),
    24: ("solid", "bold"),
    32: ("line", "bold"),
    48: ("line", "bold"),
    64: ("line", "bold"),
    128: ("line", "normal"),
    256: ("line", "normal"),
}
APP_LINE_BOOST = {32: 1.9, 48: 1.9, 64: 1.8, 128: 1.3, 256: 1.0}
APP_INSET = 0.03  # transparent safe margin around the rounded tile
APP_RADIUS = 0.225  # corner radius as a fraction of the tile side
APP_FIT = 0.87  # artist box inside the tile
# The dark master is the very same drawing with the ink palette swapped, so the
# light-theme optical masters can be recoloured instead of re-traced.
LIGHT_TO_DARK = {
    "#3f5a73": "#9db4c9",
    "#2f7a5a": "#6fbf98",
    "#b0433d": "#e07a73",
    "#0e1116": "#eceff2",
}
DARK_LAYER_ORDER = ("#9db4c9", "#6fbf98", "#e07a73", "#eceff2")


def read(name):
    return io.open(os.path.join(BRAND, name), encoding="utf-8").read()


def svg_body(svg):
    """Everything inside <svg>, without the closing tag."""
    inner = svg.split(">", 1)[1]
    return inner.rsplit("</svg>", 1)[0].strip("\n")


def wrap(body, background=None, radius=TILE_RADIUS):
    rect = ""
    if background:
        rect = f'  <rect width="{CANVAS}" height="{CANVAS}" rx="{radius}" fill="{background}"/>\n'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{CANVAS}" height="{CANVAS}" '
        f'viewBox="0 0 {CANVAS} {CANVAS}" fill="none" role="img" aria-label="Heron">\n'
        f"{rect}{body}\n</svg>\n"
    )


def rasterise(svg_text, name, size=CANVAS):
    os.makedirs(TMP, exist_ok=True)
    svg_path = os.path.join(TMP, f"{name}.svg")
    io.open(svg_path, "w", encoding="utf-8", newline="\n").write(svg_text)
    html_path = os.path.join(TMP, f"{name}.html")
    io.open(html_path, "w", encoding="utf-8").write(
        "<!doctype html><html><head><meta charset='utf-8'><style>"
        "html,body{margin:0;padding:0;background:transparent;overflow:hidden}"
        f"img{{display:block;width:{size}px;height:{size}px}}"
        f"</style></head><body><img src='{name}.svg'></body></html>"
    )
    target = os.path.join(TMP, f"{name}.png")
    subprocess.run(
        [
            CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
            "--no-sandbox", f"--user-data-dir={os.path.join(TMP, 'chrome-profile')}",
            "--default-background-color=00000000", "--force-device-scale-factor=1",
            "--virtual-time-budget=3000", f"--screenshot={target}", f"--window-size={size},{size}",
            "--allow-file-access-from-files", "file:///" + html_path.replace("\\", "/"),
        ],
        capture_output=True,
    )
    return Image.open(target).convert("RGBA")


def rgb(hex_colour):
    return tuple(int(hex_colour[index:index + 2], 16) for index in (1, 3, 5))


def recolour_dark(body):
    """Swap the light-theme fills for the dark-theme palette (same geometry)."""
    recoloured = re.sub(
        r'fill="(#[0-9a-fA-F]{6})"',
        lambda match: 'fill="%s"' % LIGHT_TO_DARK.get(match.group(1).lower(), match.group(1)),
        body,
    )
    missing = sorted(colour for colour in LIGHT_TO_DARK if colour not in body.lower())
    if missing:
        raise SystemExit(f"dark palette mapping missed light fills: {missing}")
    return recoloured


def solid_silhouette(art, grow=1):
    """Fill the traced stroke bands so 16-24 px frames read as a solid bird.

    The artwork is traced from one flat drawing, so every ink layer is a closed
    band. Flood-filling the outside of a layer's mask and keeping the pixels it
    never reached fills those bands; at 16 px a solid bird stays readable where a
    one-pixel outline cannot.
    """
    source = art.convert("RGBA")
    size = source.size
    alpha = source.getchannel("A").point(lambda value: 255 if value > 120 else 0)
    silhouette = Image.new("RGBA", size, (0, 0, 0, 0))
    for hex_colour in DARK_LAYER_ORDER:
        colour = rgb(hex_colour)
        difference = ImageChops.difference(source.convert("RGB"), Image.new("RGB", size, colour))
        red, green, blue = difference.split()
        distance = ImageChops.add(ImageChops.add(red, green), blue)
        ink = distance.point(lambda value: 255 if value < 60 else 0)
        ink = ImageChops.multiply(ink, alpha)
        # Flood the outside of the ink mask; whatever stays 255 is enclosed and
        # belongs to the silhouette (head, body, wing details, ...).
        holes = ImageOps.invert(ink)
        ImageDraw.floodfill(holes, (0, 0), 128)
        filled = ImageChops.lighter(ink, holes.point(lambda value: 255 if value == 255 else 0))
        filled = filled.filter(ImageFilter.MaxFilter(3)) if grow else filled
        silhouette.paste(Image.new("RGBA", size, (*colour, 255)), (0, 0), filled)
    return silhouette


def rounded_tile(size, background=APP_BACKGROUND):
    """Antialiased rounded tile with a small transparent safe margin."""
    big = size * 4
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    inset = round(big * APP_INSET)
    radius = round((big - 2 * inset) * APP_RADIUS)
    draw.rounded_rectangle((inset, inset, big - 1 - inset, big - 1 - inset), radius=radius, fill=background)
    return image.resize((size, size), Image.LANCZOS)


def compose_app_frame(art, size, boost=1.0):
    """Compose one ICO frame independently at 8x the target, then downsample.

    Nothing is shared with the other frames: the artwork, the stroke boost and
    the fitted size are all chosen per frame.
    """
    canvas = max(size * 8, 192)
    frame = rounded_tile(canvas)
    box = art.getchannel("A").getbbox()
    if box is None:
        raise SystemExit("app icon artwork rendered empty")
    glyph = art.crop(box)
    # Downsample to composition resolution before touching stroke weight, so the
    # boost acts on final-pixel geometry rather than on the 1024 px master.
    pre_scale = (canvas * 0.9) / max(glyph.size)
    glyph = glyph.resize(
        (max(1, round(glyph.width * pre_scale)), max(1, round(glyph.height * pre_scale))), Image.LANCZOS
    )
    if boost != 1.0:
        painted = glyph.getchannel("A").point(lambda value: min(255, round(value * boost)))
        glyph.putalpha(painted)
        glyph = glyph.filter(ImageFilter.GaussianBlur(0.4))
    box = glyph.getchannel("A").getbbox()
    glyph = glyph.crop(box)
    safe = round(canvas * (1 - 2 * APP_INSET) * APP_FIT)
    scale = safe / max(glyph.size)
    target = (max(1, round(glyph.width * scale)), max(1, round(glyph.height * scale)))
    glyph = glyph.resize(target, Image.LANCZOS)
    frame.alpha_composite(glyph, ((canvas - target[0]) // 2, (canvas - target[1]) // 2))
    return frame.resize((size, size), Image.LANCZOS)


def dib_frame(image):
    """32 bpp bottom-up DIB + 1 bpp AND mask: the classic small ICO frame."""
    image = image.convert("RGBA")
    size = image.width
    pixels = image.load()
    xor = bytearray(size * size * 4)
    cursor = 0
    for y in range(size - 1, -1, -1):
        for x in range(size):
            red, green, blue, alpha = pixels[x, y]
            xor[cursor:cursor + 4] = bytes((blue, green, red, alpha))
            cursor += 4
    stride = ((size + 31) // 32) * 4
    mask = bytearray(stride * size)
    cursor = 0
    for y in range(size - 1, -1, -1):
        row = bytearray(stride)
        for x in range(size):
            if pixels[x, y][3] < 128:
                row[x // 8] |= 0x80 >> (x % 8)
        mask[cursor:cursor + stride] = row
        cursor += stride
    header = struct.pack(
        "<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(xor) + len(mask), 0, 0, 0, 0
    )
    return header + bytes(xor) + bytes(mask)


def write_ico(frames, path):
    """Write a real multi-frame ICO: one rendered image per directory entry.

    Pillow's `save(sizes=...)` only thumbnails a single image, which is exactly
    the bug this icon had. Frames up to 128 px use the classic 32 bpp DIB so old
    Windows shells read them, 256 px uses a PNG frame.
    """
    blobs = []
    for size in sorted(frames):
        image = frames[size].convert("RGBA")
        if image.size != (size, size):
            raise SystemExit(f"ICO frame {size} has size {image.size}")
        if size >= 256:
            buffer = io.BytesIO()
            image.save(buffer, format="PNG", optimize=True)
            blob = buffer.getvalue()
        else:
            blob = dib_frame(image)
        blobs.append((size, blob))
    offset = 6 + 16 * len(blobs)
    directory = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    for size, blob in blobs:
        dimension = 0 if size >= 256 else size
        directory += struct.pack("<BBBBHHII", dimension, dimension, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    io.open(path, "wb").write(bytes(directory) + b"".join(blob for _size, blob in blobs))


def verify_ico(path):
    """Read the written ICO back, save every frame for inspection and check it."""
    os.makedirs(APP_QA, exist_ok=True)
    with Image.open(path) as icon:
        sizes = sorted(icon.ico.sizes())
        expected = sorted((size, size) for size in APP_ICO_SIZES)
        if sizes != expected:
            raise SystemExit(f"heron.ico frame list mismatch: {sizes} != {expected}")
        for size, _height in sizes:
            frame = icon.ico.getimage((size, size)).convert("RGBA")
            if frame.size != (size, size):
                raise SystemExit(f"heron.ico {size}px frame decoded as {frame.size}")
            frame.save(os.path.join(APP_QA, f"heron-ico-{size}.png"))
            histogram = frame.getchannel("A").histogram()
            coverage = sum(histogram[1:]) / (size * size)
            low, high = frame.convert("L").getextrema()
            if not 0.45 < coverage < 0.98 or high - low < 120:
                raise SystemExit(
                    f"heron.ico {size}px frame failed the readability check "
                    f"(coverage={coverage:.2f}, contrast={high - low})"
                )
    print("heron.ico frames:", ", ".join(f"{size[0]}px" for size in sizes), "->", APP_QA)
    return sizes


def main():
    bodies = {
        name: svg_body(read(name))
        for name in ("heron-mark.svg", "heron-mark-bold.svg", "heron-mark-small.svg",
                     "heron-mark-dark.svg")
    }

    # ---- tile masters, one render per optical weight
    weights = {
        "heron-mark.svg": rasterise(wrap(bodies["heron-mark.svg"], CANVAS_LIGHT), "tile-normal"),
        "heron-mark-bold.svg": rasterise(wrap(bodies["heron-mark-bold.svg"], CANVAS_LIGHT), "tile-bold"),
        "heron-mark-small.svg": rasterise(wrap(bodies["heron-mark-small.svg"], CANVAS_LIGHT), "tile-small"),
    }
    for size, master in ICON_PLAN.items():
        weights[master].resize((size, size), Image.LANCZOS).save(
            os.path.join(BRAND, f"heron-icon-{size}.png")
        )

    # ---- transparent glyphs
    glyphs = {
        "heron-mark.svg": rasterise(wrap(bodies["heron-mark.svg"]), "mark-normal"),
        "heron-mark-bold.svg": rasterise(wrap(bodies["heron-mark-bold.svg"]), "mark-bold"),
        "heron-mark-small.svg": rasterise(wrap(bodies["heron-mark-small.svg"]), "mark-small"),
    }
    for size, master in GLYPH_PLAN.items():
        glyphs[master].resize((size, size), Image.LANCZOS).save(
            os.path.join(BRAND, f"heron-glyph-{size}.png")
        )
    glyphs["heron-mark.svg"].resize((512, 512), Image.LANCZOS).save(
        os.path.join(BRAND, "heron-glyph.png")
    )

    # ---- logo (canvas backing) + square
    io.open(os.path.join(BRAND, "heron-logo.svg"), "w", encoding="utf-8", newline="\n").write(
        wrap(bodies["heron-mark.svg"], CANVAS_LIGHT)
    )
    io.open(os.path.join(BRAND, "heron-logo-dark.svg"), "w", encoding="utf-8", newline="\n").write(
        wrap(bodies["heron-mark-dark.svg"], CANVAS_DARK)
    )
    square = rasterise(wrap(bodies["heron-mark.svg"], CANVAS_LIGHT, radius=0), "square").convert("RGB")
    square.save(os.path.join(BRAND, "heron-icon-square-1024.png"))
    square.resize((256, 256), Image.LANCZOS).save(
        os.path.join(BRAND, "heron-icon-square-256.png")
    )

    # ---- Windows app icon: dark tile + per-size optical master
    app_art = {
        "normal": rasterise(wrap(bodies["heron-mark-dark.svg"]), "app-mark-normal"),
        "bold": rasterise(wrap(recolour_dark(bodies["heron-mark-bold.svg"])), "app-mark-bold"),
    }
    app_art["solid-bold"] = solid_silhouette(app_art["bold"])
    frames = {}
    for size in APP_ICO_SIZES:
        kind, weight = APP_ICON_PLAN[size]
        art = app_art[f"solid-{weight}"] if kind == "solid" else app_art[weight]
        boost = APP_LINE_BOOST[size] if kind == "line" else 1.0
        frames[size] = compose_app_frame(art, size, boost=boost)
        frames[size].save(os.path.join(BRAND, f"heron-app-{size}.png"))
    write_ico(frames, os.path.join(BRAND, "heron.ico"))
    verify_ico(os.path.join(BRAND, "heron.ico"))

    # ---- web copies
    for name in ("heron-mark.svg", "heron-logo.svg"):
        io.open(os.path.join(WEB, name), "w", encoding="utf-8", newline="\n").write(
            io.open(os.path.join(BRAND, name), encoding="utf-8").read()
        )
    io.open(os.path.join(WEB, "heron-icon.svg"), "w", encoding="utf-8", newline="\n").write(
        io.open(os.path.join(BRAND, "heron-logo.svg"), encoding="utf-8").read()
    )
    weights["heron-mark.svg"].save(os.path.join(WEB, "heron-icon.png"))
    glyphs["heron-mark.svg"].resize((512, 512), Image.LANCZOS).save(
        os.path.join(WEB, "heron-glyph.png")
    )
    weights["heron-mark-small.svg"].resize((16, 16), Image.LANCZOS).save(
        os.path.join(WEB, "favicon-16.png")
    )
    weights["heron-mark-small.svg"].resize((32, 32), Image.LANCZOS).save(
        os.path.join(WEB, "favicon-32.png")
    )
    weights["heron-mark.svg"].resize((180, 180), Image.LANCZOS).save(
        os.path.join(WEB, "apple-touch-icon.png")
    )

    print("brand build complete →", BRAND)


if __name__ == "__main__":
    main()
