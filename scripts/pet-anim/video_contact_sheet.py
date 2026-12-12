"""Combine per-clip QA contacts (videos/<id>/contact.jpg) into review sheets."""
from __future__ import annotations

import json
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
OUTDIR = os.path.join(ROOT, "screenshots", "pet-anim")

CELL_W = 300
LABEL_H = 22
COLS = 4
ROWS = 5


def font(size: int) -> ImageFont.FreeTypeFont:
    for p in [r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf"]:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                pass
    return ImageFont.load_default()


def main() -> None:
    catalog = json.load(open(CATALOG, encoding="utf-8"))
    scenes = [s for s in catalog["scenes"] if s["status"] == "video-ready"]
    per_sheet = COLS * ROWS
    sheets = (len(scenes) + per_sheet - 1) // per_sheet
    for sheet_idx in range(sheets):
        chunk = scenes[sheet_idx * per_sheet : (sheet_idx + 1) * per_sheet]
        cell_h = CELL_W  # contacts are roughly square-ish; use uniform box
        width = COLS * CELL_W + (COLS + 1) * 8
        height = 60 + ROWS * (cell_h + LABEL_H + 8)
        bg = Image.new("RGB", (width, height), (12, 19, 34))
        draw = ImageDraw.Draw(bg)
        draw.text((10, 12), f"视频动画 QC · 第 {sheet_idx + 1}/{sheets} 张 · {len(scenes)} 个视频场景", font=font(18), fill=(230, 240, 252))
        for i, scene in enumerate(chunk):
            contact = os.path.join(ANIM, "videos", scene["id"], "contact.jpg")
            if not os.path.exists(contact):
                continue
            img = Image.open(contact).convert("RGB")
            img.thumbnail((CELL_W, cell_h), Image.LANCZOS)
            x = 8 + (i % COLS) * (CELL_W + 8)
            y = 52 + (i // COLS) * (cell_h + LABEL_H + 8)
            bg.paste(img, (x, y))
            label = f"{scene['no']}. {scene['name']} ({scene['kind']}, {scene['seconds']}s)"
            draw.text((x + 2, y + img.height + 3), label[:44], font=font(12), fill=(170, 192, 218))
        out = os.path.join(OUTDIR, f"video-qc-{sheet_idx + 1}.jpg")
        bg.save(out, quality=82)
        print("sheet ->", out, bg.size)


if __name__ == "__main__":
    main()
