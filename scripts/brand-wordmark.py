"""Regenerate the Heron wordmark outlines (web/src/heronWordmark.ts).

Downloads Manrope 600 from Google Fonts, converts the outlines to SVG paths and
writes the TypeScript module. The app never loads a webfont: the letterforms are
baked in, so they are identical on every platform.

    python scripts/brand-wordmark.py
"""

import io
import os

from fontTools.misc.transform import Transform
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "src", "heronWordmark.ts")
FONT_CACHE = os.path.join(ROOT, ".tmp-wordmark", "manrope-600.woff")

FAMILY = "Manrope"
WEIGHT = 600
SCALE = 1000.0
TRACKING = -18.0  # -1.8% of 1 em

UA = "Mozilla/5.0 (Windows NT 5.1; rv:5.0) Gecko/20100101 Firefox/5.0"


def _fetch(url, timeout=60):
    """urllib first, then curl — some Windows Python builds fail the TLS handshake."""
    import subprocess
    import urllib.request

    try:
        return urllib.request.urlopen(
            urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout
        ).read()
    except Exception:
        result = subprocess.run(
            ["curl", "-sSL", "-A", UA, "--max-time", str(timeout), url],
            capture_output=True,
        )
        if result.returncode != 0 or not result.stdout:
            raise SystemExit(f"could not download {url}: {result.stderr.decode(errors='ignore')}")
        return result.stdout


def ensure_font():
    if os.path.exists(FONT_CACHE):
        return FONT_CACHE
    os.makedirs(os.path.dirname(FONT_CACHE), exist_ok=True)
    css_url = f"https://fonts.googleapis.com/css?family={FAMILY}:{WEIGHT}"
    css = _fetch(css_url, 45).decode("utf-8")
    font_url = next(
        line.split("url(")[1].split(")")[0]
        for line in css.splitlines()
        if line.strip().startswith("src: url(")
    )
    io.open(FONT_CACHE, "wb").write(_fetch(font_url))
    return FONT_CACHE


def build(text):
    font = TTFont(ensure_font())
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    unit = SCALE / font["head"].unitsPerEm

    parts = []
    bounds = BoundsPen(glyphs)
    pen_x = 0.0
    for ch in text:
        glyph = glyphs[cmap[ord(ch)]]
        pen = SVGPathPen(glyphs)
        glyph.draw(TransformPen(pen, Transform(unit, 0, 0, -unit, pen_x, 0)))
        parts.append(pen.getCommands())
        glyph.draw(TransformPen(bounds, Transform(unit, 0, 0, -unit, pen_x, 0)))
        pen_x += glyph.width * unit + TRACKING

    xmin, ymin, xmax, ymax = bounds.bounds
    return {
        "d": " ".join(parts),
        "width": round(xmax - xmin, 2),
        "height": round(ymax - ymin, 2),
        "dx": round(-xmin, 2),
        "dy": round(-ymin, 2),
    }


def emit(name, word):
    return (
        f"export const {name} = {{\n"
        f"  d:\n    \"{word['d']}\",\n"
        f"  width: {word['width']},\n"
        f"  height: {word['height']},\n"
        f"  dx: {word['dx']},\n"
        f"  dy: {word['dy']},\n"
        f"}};\n"
    )


def main():
    lower = build("heron")
    title = build("Heron")
    upper = build("HERON")

    ts = (
        "/**\n"
        " * Heron wordmark — Manrope 600, tracking -1.8%.\n"
        " *\n"
        " * Outlines are baked in so the lockup never depends on a webfont being loaded,\n"
        " * and so the letterforms stay identical on every platform. The mark alone is\n"
        " * the app icon; this wordmark only appears in the titlebar lockup.\n"
        " *\n"
        " * Regenerate with: python scripts/brand-wordmark.py\n"
        " */\n\n"
        + emit("HERON_WORD_LOWER", lower)
        + "\n"
        + emit("HERON_WORD_TITLE", title)
        + "\n"
        + emit("HERON_WORD_UPPER", upper)
    )
    io.open(OUT, "w", encoding="utf-8", newline="\n").write(ts)
    print(f"wrote {OUT} ({len(ts)} chars)")
    print(f"  heron  {lower['width']}×{lower['height']}")
    print(f"  Heron  {title['width']}×{title['height']}")
    print(f"  HERON  {upper['width']}×{upper['height']}")


if __name__ == "__main__":
    main()
