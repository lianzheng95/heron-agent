"""Assemble Seedream sprite-sheets into transparent animation frames + manifest.

Reads assets/pet/animations/scenes.json + sheets/<id>.png (transparent PNG,
2 rows x 3 cols), then for every scene:
  - detect each character as a connected component (robust against wings that
    bleed across the nominal 2x3 grid lines)
  - trim transparent padding, normalise character height, anchor feet
  - write 448x512 RGBA frames
  - write an animated WebP preview + checkerboard contact sheet for review
Finally writes assets/pet/animations/manifest.json consumed by the pet player.

Usage: python scripts/pet-anim/assemble.py [--only idle,greeting]
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
from collections import deque

import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
SCENES = os.path.join(ANIM, "scenes.json")
SHEETS = os.path.join(ANIM, "sheets")
OUT = os.path.join(ANIM, "scenes")

CANVAS_W = 448
CANVAS_H = 512
BOTTOM_MARGIN = 12
TARGET_H = 452
ALPHA_THRESHOLD = 16
SAMPLE_STEP = 2  # connected components are labelled on a 2x downsampled mask


def component_boxes(rgba: np.ndarray) -> list[tuple[int, int, int, int, int]]:
    """8-connected components of the alpha mask, labelled at half resolution.

    Returns full-resolution boxes `(x0, y0, x1, y1, area)`.
    """
    h, w = rgba.shape[:2]
    small = rgba[::SAMPLE_STEP, ::SAMPLE_STEP, 3] > ALPHA_THRESHOLD
    sh, sw = small.shape
    labels = np.zeros((sh, sw), dtype=np.int32)
    boxes: list[tuple[int, int, int, int, int]] = []
    cur = 0
    # seed positions, a numpy scan keeps the Python-level loop to components
    ys, xs = np.nonzero(small)
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if labels[sy, sx]:
            continue
        cur += 1
        q: deque[tuple[int, int]] = deque([(sy, sx)])
        labels[sy, sx] = cur
        minx = maxx = sx
        miny = maxy = sy
        area = 0
        while q:
            cy, cx = q.popleft()
            area += 1
            if cx < minx:
                minx = cx
            elif cx > maxx:
                maxx = cx
            if cy < miny:
                miny = cy
            elif cy > maxy:
                maxy = cy
            for dy in (-1, 0, 1):
                ny = cy + dy
                if ny < 0 or ny >= sh:
                    continue
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx = cx + dx
                    if 0 <= nx < sw and small[ny, nx] and not labels[ny, nx]:
                        labels[ny, nx] = cur
                        q.append((ny, nx))
        boxes.append(
            (
                max(0, minx * SAMPLE_STEP - SAMPLE_STEP),
                max(0, miny * SAMPLE_STEP - SAMPLE_STEP),
                min(w, (maxx + 1) * SAMPLE_STEP + SAMPLE_STEP),
                min(h, (maxy + 1) * SAMPLE_STEP + SAMPLE_STEP),
                area,
            )
        )
    return boxes


def group_boxes_by_cell(
    boxes: list[tuple[int, int, int, int, int]], rows: int, cols: int, w: int, h: int
) -> list[tuple[int, int, int, int] | None]:
    """Assign every connected component to the cell containing its centroid."""
    groups: list[list[tuple[int, int, int, int, int]]] = [[] for _ in range(rows * cols)]
    for box in boxes:
        x0, y0, x1, y1, area = box
        cx = (x0 + x1) / 2
        cy = (y0 + y1) / 2
        col = min(cols - 1, max(0, int(cx * cols / w)))
        row = min(rows - 1, max(0, int(cy * rows / h)))
        groups[row * cols + col].append(box)
    merged: list[tuple[int, int, int, int] | None] = []
    for gi, items in enumerate(groups):
        if not items:
            merged.append(None)
            continue
        # Ignore specks (dust from the generator) unless they are all we have.
        big = [b for b in items if b[4] >= 40]
        use = big or items
        merged.append(
            (
                min(b[0] for b in use),
                min(b[1] for b in use),
                max(b[2] for b in use),
                max(b[3] for b in use),
            )
        )
    return merged


def checkerboard(w: int, h: int, step: int = 16) -> Image.Image:
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = im.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = (236, 242, 248, 255) if ((x // step + y // step) % 2 == 0) else (208, 218, 228, 255)
    return im


def contact_sheet(frames: list[Image.Image], cols: int = 3) -> Image.Image:
    tw, th = CANVAS_W // 2, CANVAS_H // 2
    rows = (len(frames) + cols - 1) // cols
    bg = checkerboard(tw * cols, th * rows)
    for i, f in enumerate(frames):
        bg.alpha_composite(f.resize((tw, th), Image.LANCZOS), ((i % cols) * tw, (i // cols) * th))
    return bg


def process_scene(scene: dict, sheet_path: str) -> dict:
    sheet = Image.open(sheet_path).convert("RGBA")
    arr = np.asarray(sheet)
    h, w = arr.shape[:2]
    rows, cols = scene["layout"]["rows"], scene["layout"]["cols"]
    expected = len(scene["frames"])
    if rows * cols != expected:
        raise SystemExit(f"{scene['id']}: layout {rows}x{cols} != {expected} frames")

    boxes = group_boxes_by_cell(component_boxes(arr), rows, cols, w, h)
    nominal_w, nominal_h = w / cols, h / rows
    crops: list[Image.Image] = []
    for i, box in enumerate(boxes):
        if box is None:
            rr, cc = divmod(i, cols)
            box = (
                int(cc * nominal_w),
                int(rr * nominal_h),
                int((cc + 1) * nominal_w),
                int((rr + 1) * nominal_h),
            )
        x0, y0, x1, y1 = box
        crops.append(sheet.crop((x0, y0, x1, y1)))

    heights = [c.height for c in crops]
    median_h = float(np.median(heights)) if heights else 1.0
    base_scale = TARGET_H / median_h

    out_dir = os.path.join(OUT, scene["id"])
    frames_dir = os.path.join(out_dir, "frames")
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(frames_dir, exist_ok=True)

    hold = scene.get("frameMs") or [160] * len(crops)
    offsets = scene.get("offsetY") or [0] * len(crops)
    scales = scene.get("frameScale") or [1.0] * len(crops)

    frames: list[Image.Image] = []
    manifest_frames = []
    for i, crop in enumerate(crops):
        # Height normalisation with a light per-frame correction, plus a width cap
        # so wide wing poses shrink instead of being clipped at the canvas border.
        correction = float(np.clip(median_h / max(1, crop.height), 0.94, 1.06))
        scale = base_scale * correction * float(scales[i] if i < len(scales) else 1.0)
        scale = min(scale, (CANVAS_W - 2) / max(1, crop.width))
        tw, th = max(1, int(round(crop.width * scale))), max(1, int(round(crop.height * scale)))
        img = crop.resize((tw, th), Image.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
        dx = (CANVAS_W - tw) // 2
        dy = int(offsets[i] if i < len(offsets) else 0)
        ty = CANVAS_H - BOTTOM_MARGIN - th + dy
        canvas.alpha_composite(img, (dx, ty))
        frames.append(canvas)
        rel = f"frames/f{i:02d}.png"
        canvas.save(os.path.join(out_dir, rel))
        manifest_frames.append(
            {
                "src": f"/assets/pet/animations/scenes/{scene['id']}/{rel}",
                "ms": int(hold[i]) if i < len(hold) else 160,
                "dy": dy,
                "scale": round(float(scales[i] if i < len(scales) else 1.0), 3),
            }
        )

    frames[0].save(
        os.path.join(out_dir, f"{scene['id']}.webp"),
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=[max(20, f["ms"]) for f in manifest_frames],
        loop=0 if scene.get("loop") else 1,
        lossless=False,
        quality=86,
        method=4,
        background=(0, 0, 0, 0),
    )
    frames[0].save(os.path.join(out_dir, "poster.png"))
    contact_sheet(frames).save(os.path.join(out_dir, "contact.png"))

    return {
        "id": scene["id"],
        "label": scene["label"],
        "brief": scene["brief"],
        "trigger": scene["trigger"],
        "loop": bool(scene.get("loop")),
        "fallbackAction": scene.get("fallbackAction") or [],
        "totalMs": sum(f["ms"] for f in manifest_frames),
        "poster": f"/assets/pet/animations/scenes/{scene['id']}/poster.png",
        "webp": f"/assets/pet/animations/scenes/{scene['id']}/{scene['id']}.webp",
        "frames": manifest_frames,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    plan = json.load(open(SCENES, encoding="utf-8"))
    only = [s for s in args.only.split(",") if s]
    entries: dict[str, dict] = {}
    manifest_path = os.path.join(ANIM, "manifest.json")
    if os.path.exists(manifest_path):
        try:
            entries = json.load(open(manifest_path, encoding="utf-8")).get("scenes", {})
        except Exception:
            entries = {}

    for scene in plan["scenes"]:
        if only and scene["id"] not in only:
            continue
        sheet_path = os.path.join(SHEETS, f"{scene['id']}.png")
        if not os.path.exists(sheet_path):
            print(f"[skip] {scene['id']}: sheet missing")
            continue
        entry = process_scene(scene, sheet_path)
        entries[scene["id"]] = entry
        print(f"[ok] {scene['id']}: {len(entry['frames'])} frames, {entry['totalMs']}ms, loop={entry['loop']}")

    manifest = {
        "version": 1,
        "character": plan["character"]["id"],
        "name": plan["character"]["name"],
        "canvas": {"w": CANVAS_W, "h": CANVAS_H},
        "reference": "/assets/pet/animations/reference/master-ref.png",
        "generatedBy": {"image": plan["models"]["image"], "videoModelForSeedance": plan["models"]["video"]},
        "order": [s["id"] for s in plan["scenes"] if s["id"] in entries],
        "scenes": entries,
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print("manifest ->", manifest_path)


if __name__ == "__main__":
    main()
