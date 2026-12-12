"""Build the 4-pose transparency reference used by the pet animation pipeline.

The Seedream transparent-background mode accepts exactly ONE reference image
with an alpha channel, so the four shipped heron illustrations are composed into
a single 1024x1024 sheet (2x2 grid, equal character height, transparent
background). `gen-scenes.mjs` passes it as the sole reference; the sprite-sheet
layout keeps the character identity stable across the six tiles.

It also refreshes `assets/pet/animations/reference/poses/*.png` (the four per-pose
references that `gen-keyframes.mjs` passes as multi-reference images).

Usage:
  python scripts/pet-anim/build-reference.py
  python scripts/pet-anim/build-reference.py --check   # verify sizes only

Output: assets/pet/animations/reference/master-ref.png (1024x1024 RGBA)
"""

from __future__ import annotations

import argparse
import os
import sys

from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PET = os.path.join(ROOT, "assets", "pet")
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
REF = os.path.join(ANIM, "reference")
POSES = os.path.join(REF, "poses")

# Shipped illustrations, in reading order of the reference sheet.
SOURCES = [
    ("heron-idle", "站立"),
    ("heron-happy", "开心"),
    ("heron-thinking", "思考"),
    ("heron-sleeping", "睡觉"),
]

CANVAS = 1024
CELL = CANVAS // 2
CHAR_HEIGHT = int(CELL * 0.72)  # ~72% of a cell, matching the sprite-sheet rule
BOTTOM_MARGIN = 40


def load_pose(name: str) -> Image.Image:
    path = os.path.join(PET, f"{name}.png")
    if not os.path.exists(path):
        raise SystemExit(f"missing pose illustration: {path}")
    img = Image.open(path).convert("RGBA")
    alpha = img.getchannel("A")
    bbox = alpha.getbbox()
    if bbox is None:
        raise SystemExit(f"{path} has no visible pixels")
    return img.crop(bbox)


def fit(img: Image.Image, target_h: int) -> Image.Image:
    scale = target_h / img.height
    size = (max(1, round(img.width * scale)), target_h)
    return img.resize(size, Image.LANCZOS)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="only verify the reference exists and is 1024x1024")
    args = ap.parse_args()

    master = os.path.join(REF, "master-ref.png")
    if args.check:
        if not os.path.exists(master):
            raise SystemExit(f"missing {master}")
        with Image.open(master) as im:
            if im.size != (CANVAS, CANVAS):
                raise SystemExit(f"{master} is {im.size}, expected {CANVAS}x{CANVAS}")
        print(f"OK {master} {CANVAS}x{CANVAS}")
        return

    os.makedirs(POSES, exist_ok=True)
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    for index, (name, label) in enumerate(SOURCES):
        pose = load_pose(name)
        # Refresh the per-pose reference used for multi-reference keyframes.
        pose.save(os.path.join(POSES, f"{name}.png"), optimize=True)

        scaled = fit(pose, CHAR_HEIGHT)
        col, row = index % 2, index // 2
        x = col * CELL + (CELL - scaled.width) // 2
        y = row * CELL + (CELL - BOTTOM_MARGIN - scaled.height)
        canvas.alpha_composite(scaled, (x, y))
        print(f"{label:<4} {name:<16} {pose.size} -> {scaled.size} at ({x},{y})")

    canvas.save(master, optimize=True)
    print(f"master reference -> {master} ({CANVAS}x{CANVAS})")


if __name__ == "__main__":
    main()
