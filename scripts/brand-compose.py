"""Turn a Seedream artwork into a multi-ink SVG.

The chosen generation is flat artwork on paper: one dark ink for the bird, three
saturated inks for the crest feathers. This script separates them by hue,
traces each with scripts/brand-trace.py, and writes one SVG whose layers are
already in painting order (feathers behind the bird).

    python scripts/brand-compose.py artwork.jpg out.svg \
        --ink "#0e1116" --feather "#3f5a73,#2f7a5a,#b0433d" [--dilate 5]

--dilate thickens every stroke, which is how the small-size artwork is produced
from the same drawing.
"""

import argparse
import importlib.util
import io
import os

import numpy as np
from PIL import Image
from scipy import ndimage

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("brand_trace", os.path.join(HERE, "brand-trace.py"))
bt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bt)


def parse_colours(value):
    return [c.strip() for c in value.split(",") if c.strip()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--ink", default="#0e1116")
    ap.add_argument("--feather", default="#3f5a73,#2f7a5a,#b0433d")
    ap.add_argument("--dilate", type=int, default=0)
    ap.add_argument("--blur", type=float, default=1.4)
    ap.add_argument("--epsilon", type=float, default=1.7)
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--margin", type=float, default=0.07)
    args = ap.parse_args()

    feather_colours = parse_colours(args.feather)
    if len(feather_colours) != 3:
        raise SystemExit("--feather needs exactly three colours")

    img = np.asarray(Image.open(args.src).convert("RGB"), dtype=np.float32) / 255.0
    img = ndimage.gaussian_filter(img, (args.blur, args.blur, 0))
    r, g, b = img[:, :, 0], img[:, :, 1], img[:, :, 2]
    mx, mn = img.max(axis=2), img.min(axis=2)
    delta = np.maximum(mx - mn, 1e-6)
    sat = delta / np.maximum(mx, 1e-6)
    val = mx

    hue = np.zeros_like(mx)
    is_r = mx == r
    is_g = (mx == g) & ~is_r
    is_b = ~(is_r | is_g)
    hue[is_r] = (60 * ((g - b) / delta) % 360)[is_r]
    hue[is_g] = (60 * ((b - r) / delta) + 120)[is_g]
    hue[is_b] = (60 * ((r - g) / delta) + 240)[is_b]

    ink_mask = (val < 0.42) & (sat < 0.35)
    coloured = (sat > 0.10) & (val < 0.93) & ~ink_mask
    masks = {
        "ink": ink_mask,
        "feather-1": coloured & (hue >= 180) & (hue < 270),
        "feather-2": coloured & (hue >= 55) & (hue < 185),
        "feather-3": coloured & ((hue < 30) | (hue >= 330)),
    }
    min_area = {"ink": 200, "feather-1": 24, "feather-2": 24, "feather-3": 24}

    traced = {}
    for name, mask in masks.items():
        m = ndimage.binary_dilation(mask, np.ones((3, 3)), iterations=args.dilate) if args.dilate else mask
        m = ndimage.binary_closing(m, np.ones((3, 3)), iterations=3 if name != "ink" else 1)
        components = bt.mask_to_contours(m, keep_all=True, min_area=min_area[name] + args.dilate * 40)
        groups = []
        for outer, holes in components:
            groups.append(bt.rdp_closed(outer, args.epsilon))
            for hole in holes:
                groups.append(bt.rdp_closed(hole, args.epsilon))
        traced[name] = [c for c in groups if len(c) >= 3]

    points = np.asarray([p for g in traced.values() for c in g for p in c], dtype=np.float64)
    lo, hi = points.min(axis=0), points.max(axis=0)
    scale = args.size * (1 - 2 * args.margin) / max(hi - lo)
    offset = np.array([args.size / 2, args.size / 2]) - (lo + hi) / 2 * scale

    def place(contour):
        return [tuple(np.asarray(p) * scale + offset) for p in contour]

    palette = {
        "feather-1": feather_colours[0],
        "feather-2": feather_colours[1],
        "feather-3": feather_colours[2],
        "ink": args.ink,
    }
    layers = []
    for name in ("feather-1", "feather-2", "feather-3", "ink"):
        if not traced.get(name):
            continue
        d = " ".join(bt.closed_catmull_rom_path(place(c), 1.0, 95.0) for c in traced[name])
        layers.append(f'  <path fill="{palette[name]}" fill-rule="evenodd" d="{d}"/>')

    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{args.size}" height="{args.size}" '
        f'viewBox="0 0 {args.size} {args.size}" fill="none" role="img" aria-label="Heron">\n'
        + "\n".join(layers)
        + "\n</svg>\n"
    )
    io.open(args.out, "w", encoding="utf-8", newline="\n").write(svg)
    print(f"wrote {args.out}: {len(layers)} layers, {len(svg)} chars (dilate={args.dilate})")


if __name__ == "__main__":
    main()
