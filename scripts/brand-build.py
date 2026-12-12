"""Render every shipping asset from the brand SVG masters.

Masters (all produced by scripts/brand-compose.py from one Seedream artwork):

    heron-mark.svg        normal line weight, light theme
    heron-mark-bold.svg   +5 stroke expansion, for 32-64px
    heron-mark-small.svg  +11 stroke expansion, for 16-24px
    heron-mark-dark.svg   dark-theme palette

Outputs: the icon ladder, the .ico, the transparent glyphs, the square icon and
the copies under web/public.

    python scripts/brand-build.py
"""

import io
import os
import re
import subprocess

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRAND = os.path.join(ROOT, "assets", "brand")
WEB = os.path.join(ROOT, "web", "public")
TMP = os.path.join(ROOT, ".tmp-brand-build")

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

    # ---- .ico
    weights["heron-mark.svg"].save(
        os.path.join(BRAND, "heron.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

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
