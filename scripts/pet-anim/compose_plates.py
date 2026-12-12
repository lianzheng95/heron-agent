"""Compose Seedance first-frame green plates from transparent keyframes.

Seedance video models do not accept alpha, so each approved keyframe is laid out
on a pure-green 3:4 canvas that will be chroma-keyed back to transparency after
the video is generated.

Usage:
  python scripts/pet-anim/compose_plates.py                 # all planned scenes with keyframes
  python scripts/pet-anim/compose_plates.py --only search,coffee
  python scripts/pet-anim/compose_plates.py --source existing --only idle   # smoke test
"""
from __future__ import annotations

import argparse
import json
import os

import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
KEYFRAMES = os.path.join(ANIM, "keyframes")
PLATES = os.path.join(ANIM, "raw", "plates")
GREEN = (0, 255, 0, 255)
CANVAS_W, CANVAS_H = 768, 1024
BOTTOM_MARGIN = 52


def content_bbox(img: Image.Image, threshold: int = 12) -> tuple[int, int, int, int] | None:
    """Bounding box of the character/props.

    Handles both transparent keyframes (alpha channel) and green-screen
    keyframes (opaque #00FF00 background) so the same composer works for the
    multi-reference keyframe pipeline.
    """
    arr = np.asarray(img)
    if arr.shape[2] == 4 and (arr[..., 3] < 250).any():
        ys, xs = np.where(arr[..., 3] > threshold)
    else:
        rgb = arr[..., :3].astype(np.int16)
        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        greenish = (g > 150) & (g - np.maximum(r, b) > 55)
        ys, xs = np.where(~greenish)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def alpha_bbox(rgba: np.ndarray, threshold: int = 12) -> tuple[int, int, int, int] | None:
    ys, xs = np.where(rgba[..., 3] > threshold)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def compose(src_png: str, out_png: str) -> None:
    img = Image.open(src_png).convert("RGBA")
    box = content_bbox(img)
    if box:
        # pad a little so wings/props are not flush against the crop edge
        pad = 12
        left = max(0, box[0] - pad)
        top = max(0, box[1] - pad)
        right = min(img.width, box[2] + pad)
        bottom = min(img.height, box[3] + pad)
        img = img.crop((left, top, right, bottom))
    target_h = int(CANVAS_H * 0.80)
    target_w = int(CANVAS_W * 0.88)
    scale = min(target_h / img.height, target_w / img.width)
    img = img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), GREEN)
    x = (CANVAS_W - img.width) // 2
    y = CANVAS_H - BOTTOM_MARGIN - img.height
    canvas.alpha_composite(img, (x, max(0, y)))
    canvas.convert("RGB").save(out_png)


def source_path(scene_id: str, source: str) -> str:
    if source == "existing":
        return os.path.join(ANIM, "scenes", scene_id, "frames", "f00.png")
    return os.path.join(KEYFRAMES, f"{scene_id}.png")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--category", default="")
    ap.add_argument("--source", choices=["keyframes", "existing"], default="keyframes")
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    only = [s for s in args.only.split(",") if s]
    out_dir = args.out or PLATES
    os.makedirs(out_dir, exist_ok=True)

    catalog = json.load(open(CATALOG, encoding="utf-8"))
    scenes = catalog["scenes"]
    if args.source == "keyframes":
        scenes = [s for s in scenes if s["status"] != "done"]
    if only:
        scenes = [s for s in scenes if s["id"] in only]
    if args.category:
        scenes = [s for s in scenes if s["category"] == args.category]

    done, missing = [], []
    for scene in scenes:
        src = source_path(scene["id"], args.source)
        if not os.path.exists(src):
            missing.append(scene["id"])
            continue
        out = os.path.join(out_dir, f"{scene['id']}-plate.png")
        compose(src, out)
        done.append(scene["id"])
    # Merge with the existing index so a `--source existing` run (upgrading the 10
    # first-generation scenes) does not erase the record of the keyframe plates.
    index_path = os.path.join(out_dir, "index.json")
    previous: dict = {}
    try:
        previous = json.load(open(index_path, encoding="utf-8"))
    except (OSError, ValueError):
        previous = {}
    sources = dict(previous.get("sources") or {})
    for sid in done:
        sources[sid] = args.source
    plates = sorted(set(previous.get("plates") or []) | set(done))
    still_missing = sorted((set(previous.get("missing") or []) | set(missing)) - set(done))
    json.dump(
        {
            "canvas": [CANVAS_W, CANVAS_H],
            "plates": plates,
            "missing": still_missing,
            "sources": sources,
        },
        open(index_path, "w", encoding="utf-8"),
        ensure_ascii=False,
        indent=2,
    )
    print(f"[plates] {len(done)} composed -> {out_dir}; missing: {len(missing)}")
    if missing:
        print("        missing keyframes:", ", ".join(missing))


if __name__ == "__main__":
    main()
