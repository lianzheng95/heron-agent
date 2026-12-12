"""Render every shipping asset from the brand SVG masters.

Masters (all produced by scripts/brand-compose.py from one Seedream artwork):

    heron-mark.svg        normal line weight, light theme
    heron-mark-bold.svg   +5 stroke expansion, for 32-64px
    heron-mark-small.svg  +11 stroke expansion, for 16-24px
    heron-mark-dark.svg   dark-theme palette

Outputs: the light-theme icon ladder, the transparent glyphs, the square icon,
the transparent brand-coloured Windows .ico and tray PNGs (one optical
treatment per frame) and the copies under web/public.

    python scripts/brand-build.py
"""

import io
import os
import struct
import subprocess

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageMath, ImageOps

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
# Windows app icon (.ico) and tray PNGs
#
# The shipping app icon is the brand mark itself: a transparent background with
# the original brand palette (slate-blue body #3f5a73, blue/green/red crest
# plumes, near-black line work). The previous release drew a dark rounded slate
# tile with a white bird, which is not the Heron; there is deliberately no tile,
# no outline box and no background of any kind here.
#
# Windows paints these on both dark and light chrome, and the shipped taskbar is
# dark, so the same treatment is used on every frame: the Heron silhouette is
# filled with the brand slate blue, with the original crest plumes, eye, beak and
# contour lines composited on top. The optical master per size only tunes the
# line weight so the black contour survives that pixel grid:
#
#   16-32 px - solid brand-colour body, heaviest trace (small master for 16/24)
#   48/64 px - solid brand-colour body, bold trace with a black contour on top
#   128/256  - solid brand-colour body, normal trace for the full-size icon
#
# Each frame is tight-cropped to its alpha bbox and re-centred on a transparent
# square with a 3-6% safe margin, so the bird fills the taskbar slot without
# touching the frame edge.
# ---------------------------------------------------------------------------
APP_BODY = "#3f5a73"  # brand slate, fills the Heron body on every frame
APP_ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
APP_ICON_PLAN = {
    16: "small",
    24: "small",
    32: "bold",
    48: "bold",
    64: "bold",
    128: "normal",
    256: "normal",
}
# Small frames lose edge coverage to antialiasing when they are area-averaged
# down; a mild final alpha boost restores solid pixels without changing any
# colour.
APP_ALPHA_BOOST = {16: 1.4, 24: 1.3, 32: 1.2, 48: 1.1, 64: 1.05}
APP_MARGIN = 0.04  # transparent safe margin on the long axis (3-6% band)
APP_SUPERSAMPLE = 8  # frames are composed at 8x, then area-averaged down
APP_SEAL = 9  # MaxFilter window that closes the ~7 px gap in the normal trace
APP_ERODE = 7  # MinFilter window that brings the sealed edge back to the stroke
APP_FILL_BLUR = 1.2  # softens the derived silhouette edge at master resolution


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


def resize_rgba(image, size, resample=Image.LANCZOS):
    """Resize RGBA artwork with premultiplied alpha, then un-premultiply.

    Filtering straight-alpha pixels lets the RGB of fully transparent pixels
    (black) bleed into the edge, which shows up as a dark fringe when the icon
    is painted on a light taskbar. Multiplying by alpha before the filter (and
    dividing it back out afterwards) keeps the edge colour correct.
    """
    alpha = image.getchannel("A")
    premultiplied = Image.merge(
        "RGB",
        tuple(ImageChops.multiply(band, alpha) for band in image.convert("RGB").split()),
    ).resize(size, resample)
    alpha = alpha.resize(size, resample)
    guard = alpha.point(lambda value: max(value, 1))
    straight = [
        ImageMath.lambda_eval(
            lambda args: args["convert"](args["min"](args["r"] * 255 / args["a"], 255), "L"),
            r=band,
            a=guard,
        )
        for band in premultiplied.split()
    ]
    return Image.merge("RGBA", (*straight, alpha))


def solid_body(art, colour=APP_BODY):
    """Fill the Heron silhouette with the brand body colour, keep the line work.

    The mark is a line drawing: on a transparent icon the body interior is empty
    and only the line work is left, which disappears on a dark taskbar. Sealing
    the traced outline (the normal master has one small gap), flooding the
    outside and taking the inverse gives the silhouette; filling it with the
    brand slate blue keeps the coloured Heron readable at every size, with the
    original crest plumes, eye, beak and contour lines composited on top.
    """
    alpha = art.getchannel("A")
    ink = alpha.point(lambda value: 255 if value > 100 else 0)
    sealed = ink.filter(ImageFilter.MaxFilter(APP_SEAL))
    holes = ImageOps.invert(sealed)
    ImageDraw.floodfill(holes, (0, 0), 128)
    outside = holes.point(lambda value: 255 if value == 128 else 0)
    silhouette = ImageOps.invert(outside).filter(ImageFilter.MinFilter(APP_ERODE))
    silhouette = silhouette.filter(ImageFilter.GaussianBlur(APP_FILL_BLUR))
    box = ink.getbbox()
    if box is None:
        raise SystemExit("app icon artwork rendered empty")
    covered = silhouette.point(lambda value: 255 if value else 0).histogram()[255]
    area = (box[2] - box[0]) * (box[3] - box[1])
    if covered / area < 0.05:
        # A gap the seal did not close lets the outside flood into the body and
        # silently turns the frames back into faint line drawings.
        raise SystemExit(
            f"solid-body silhouette collapsed (covered={covered}px of {area}px bbox)"
        )
    body = Image.new("RGBA", art.size, (0, 0, 0, 0))
    body.paste(Image.new("RGBA", art.size, (*rgb(colour), 255)), (0, 0), silhouette)
    body.alpha_composite(art)
    return body


def compose_app_frame(art, size, boost=1.0):
    """Compose one ICO frame independently from the optical master.

    The frame is laid out at 8x, tight-cropped to the alpha bbox and centred on
    a transparent square with an integer safe margin, then area-averaged down
    (BOX) so the alpha coverage of thin strokes lands on the final pixel grid
    and the margin survives as whole pixels.
    """
    canvas = size * APP_SUPERSAMPLE
    margin = max(1, round(size * APP_MARGIN)) * APP_SUPERSAMPLE
    inner = canvas - 2 * margin
    box = art.getchannel("A").getbbox()
    if box is None:
        raise SystemExit("app icon artwork rendered empty")
    glyph = art.crop(box)
    scale = inner / max(glyph.size)
    glyph = resize_rgba(
        glyph,
        (max(1, round(glyph.width * scale)), max(1, round(glyph.height * scale))),
    )
    frame = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    frame.alpha_composite(glyph, ((canvas - glyph.width) // 2, (canvas - glyph.height) // 2))
    frame = resize_rgba(frame, (size, size), Image.BOX)
    if boost != 1.0:
        frame.putalpha(
            frame.getchannel("A").point(lambda value: min(255, round(value * boost)))
        )
    return frame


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
    """Read the written ICO back and check the icon contract on every frame.

    A frame has to be a real, independently composed image: transparent corners
    (no tile, no white box), a non-empty tight bbox with the expected safe
    margin, visible coverage, and a share of the brand colour (a monochrome or
    white-on-dark icon would fail here).
    """
    os.makedirs(APP_QA, exist_ok=True)
    frames = {}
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
            frames[size] = frame
    for size in sorted(frames):
        frame = frames[size]
        alpha = frame.getchannel("A")
        if alpha.getextrema() != (0, 255):
            raise SystemExit(
                f"heron.ico {size}px frame is missing transparency: {alpha.getextrema()}"
            )
        corners = ((0, 0), (size - 1, 0), (0, size - 1), (size - 1, size - 1))
        corner_alpha = [alpha.getpixel(point) for point in corners]
        if any(corner_alpha):
            raise SystemExit(
                f"heron.ico {size}px frame corners are not transparent: {corner_alpha}"
            )
        box = alpha.getbbox()
        margins = (box[0], box[1], size - box[2], size - box[3])
        safe = min(margins) / size
        if not 0.02 <= safe <= 0.08:
            raise SystemExit(f"heron.ico {size}px frame safe margin off: {margins} (bbox {box})")
        coverage = sum(alpha.histogram()[1:]) / (size * size)
        if coverage < 0.04:
            raise SystemExit(f"heron.ico {size}px frame is nearly empty (coverage={coverage:.3f})")
        red, green, blue = frame.convert("RGB").split()
        chroma = ImageChops.subtract(
            ImageChops.lighter(ImageChops.lighter(red, green), blue),
            ImageChops.darker(ImageChops.darker(red, green), blue),
        )
        coloured = ImageChops.multiply(
            chroma.point(lambda value: 255 if value >= 25 else 0),
            alpha.point(lambda value: 255 if value >= 128 else 0),
        )
        shared_px = coloured.histogram()[255]
        visible_px = sum(alpha.histogram()[1:])
        colour_share = shared_px / visible_px
        # A white silhouette on a dark tile (or any monochrome re-colouring)
        # would fail this share of visible pixels carrying brand chroma.
        if colour_share < 0.04:
            raise SystemExit(
                f"heron.ico {size}px frame lost the brand colour share ({colour_share:.3f})"
            )
        print(
            f"  {size:3d}px bbox={box} margins={margins} "
            f"coverage={coverage:.2f} colour={colour_share:.2f}"
        )
    print("heron.ico frames:", ", ".join(f"{size}px" for size in sorted(frames)), "->", APP_QA)
    return frames


def write_app_qa_sheet(frames):
    """Contact sheet: every frame at actual size on light and dark taskbar."""
    os.makedirs(APP_QA, exist_ok=True)
    sizes = sorted(frames)
    pad = 16
    label_w = 64
    cell = 300
    header = 56
    width = pad * 2 + label_w + cell * 3
    height = pad * 2 + header + cell * len(sizes)
    sheet = Image.new("RGBA", (width, height), (46, 49, 55, 255))
    draw = ImageDraw.Draw(sheet)
    try:
        title_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 17)
        body_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 14)
        small_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 12)
    except OSError:
        title_font = body_font = small_font = ImageFont.load_default()
    draw.text(
        (pad, pad),
        "Heron app icon v2 — transparent, brand-coloured ICO frames",
        font=title_font,
        fill=(240, 242, 245, 255),
    )
    headers = ("light #f6f7f8 (actual)", "dark #0b0d10 (actual)", "transparent (nearest zoom)")
    for column, label in enumerate(headers):
        draw.text(
            (pad + label_w + column * cell + 10, pad + 26),
            label,
            font=small_font,
            fill=(208, 214, 222, 255),
        )

    checker = Image.new("RGBA", (cell, cell), (255, 255, 255, 255))
    squares = ImageDraw.Draw(checker)
    step = cell // 10
    for yy in range(0, cell, step):
        for xx in range(0, cell, step):
            if (xx // step + yy // step) % 2:
                squares.rectangle((xx, yy, xx + step - 1, yy + step - 1), fill=(200, 200, 200, 255))

    for row, size in enumerate(sizes):
        y = pad + header + row * cell
        draw.text((pad, y + cell // 2 - 10), f"{size}px", font=body_font, fill=(235, 238, 242, 255))
        frame = frames[size]
        backgrounds = ((246, 247, 248, 255), (11, 13, 16, 255))
        for column, background in enumerate(backgrounds):
            tile = Image.new("RGBA", (cell, cell), background)
            tile.alpha_composite(frame, ((cell - size) // 2, (cell - size) // 2))
            sheet.alpha_composite(tile, (pad + label_w + column * cell, y))
        zoom_cell = checker.copy()
        zoom = max(1, (cell - 40) // size)
        zoomed = frame.resize((size * zoom, size * zoom), Image.NEAREST)
        zoom_cell.alpha_composite(
            zoomed, ((cell - zoomed.width) // 2, (cell - zoomed.height) // 2)
        )
        zoom_label = "actual size" if zoom == 1 else f"x{zoom}"
        ImageDraw.Draw(zoom_cell).text(
            (10, cell - 20), zoom_label, font=small_font, fill=(70, 74, 80, 255)
        )
        sheet.alpha_composite(zoom_cell, (pad + label_w + 2 * cell, y))
    target = os.path.join(APP_QA, "heron-icon-qa-v2.png")
    sheet.convert("RGB").save(target)
    print("wrote", target, sheet.size)


def write_app_dark_zoom_sheet(frames):
    """Dark-taskbar close-up: the 48-256 frames enlarged on #0b0d10.

    The taskbar here is dark and runs at device-scale-factor 2, so the shell
    actually asks for the 48 px frame. This sheet proves those frames still read
    when they are not sitting on a light background.
    """
    os.makedirs(APP_QA, exist_ok=True)
    sizes = (48, 64, 128, 256)
    pad = 16
    cell = 330
    header = 58
    strip_h = 280
    width = pad * 2 + cell * len(sizes)
    height = pad * 2 + header + cell + 12 + strip_h
    sheet = Image.new("RGBA", (width, height), (46, 49, 55, 255))
    draw = ImageDraw.Draw(sheet)
    try:
        title_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 17)
        body_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 14)
        small_font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 12)
    except OSError:
        title_font = body_font = small_font = ImageFont.load_default()
    draw.text(
        (pad, pad),
        "Heron app icon v2 — dark taskbar #0b0d10, 48/64/128/256 enlarged",
        font=title_font,
        fill=(240, 242, 245, 255),
    )
    top = pad + header
    for column, size in enumerate(sizes):
        x = pad + column * cell
        zoom = max(1, (cell - 30) // size)
        enlarged = frames[size].resize((size * zoom, size * zoom), Image.NEAREST)
        tile = Image.new("RGBA", (cell, cell), (11, 13, 16, 255))
        tile.alpha_composite(
            enlarged, ((cell - enlarged.width) // 2, (cell - enlarged.height) // 2)
        )
        sheet.alpha_composite(tile, (x, top))
        draw.text(
            (x + 10, top + cell - 24),
            f"{size}px  x{zoom}",
            font=body_font,
            fill=(190, 196, 204, 255),
        )
    # actual-size strip: what the shell paints next to each other on dark
    strip_y = top + cell + 12
    strip = Image.new("RGBA", (width - pad * 2, strip_h), (11, 13, 16, 255))
    cursor = 16
    for size in sizes:
        strip.alpha_composite(frames[size], (cursor, (strip_h - size) // 2))
        cursor += size + 34
    sheet.alpha_composite(strip, (pad, strip_y))
    draw.text(
        (pad + 16, strip_y + 8),
        "actual size on dark: 48 / 64 / 128 / 256 px",
        font=small_font,
        fill=(150, 156, 164, 255),
    )
    target = os.path.join(APP_QA, "heron-icon-dark-zoom-v2.png")
    sheet.convert("RGB").save(target)
    print("wrote", target, sheet.size)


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

    # ---- Windows app icon + tray PNGs: transparent brand-coloured Heron
    # Every frame gets the solid brand-colour treatment; the transparent
    # 1024 px glyph renders above already are the optical masters and only the
    # line weight differs between them.
    app_art = {
        "normal": solid_body(glyphs["heron-mark.svg"]),
        "bold": solid_body(glyphs["heron-mark-bold.svg"]),
        "small": solid_body(glyphs["heron-mark-small.svg"]),
    }
    frames = {}
    for size in APP_ICO_SIZES:
        art = app_art[APP_ICON_PLAN[size]]
        frames[size] = compose_app_frame(art, size, boost=APP_ALPHA_BOOST.get(size, 1.0))
        frames[size].save(os.path.join(BRAND, f"heron-app-{size}.png"))
    write_ico(frames, os.path.join(BRAND, "heron.ico"))
    frames = verify_ico(os.path.join(BRAND, "heron.ico"))
    write_app_qa_sheet(frames)
    write_app_dark_zoom_sheet(frames)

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
