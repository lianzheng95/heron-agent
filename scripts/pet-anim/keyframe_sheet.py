"""Contact sheet for the 40 generated keyframes (approval / QA)."""
from __future__ import annotations

import json
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
KEYFRAMES = os.path.join(ANIM, "keyframes")
OUT = os.path.join(ROOT, "screenshots", "pet-anim", "keyframes-40.png")

TILE = 240
GAP = 10
COLS = 5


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
    scenes = [s for s in catalog["scenes"] if s["status"] != "done" and os.path.exists(os.path.join(KEYFRAMES, f"{s['id']}.png"))]
    scenes = [s for s in scenes if os.path.getsize(os.path.join(KEYFRAMES, f"{s['id']}.png")) > 100_000]
    rows = (len(scenes) + COLS - 1) // COLS
    head = 64
    width = COLS * (TILE + GAP) + GAP
    height = head + rows * (TILE + GAP + 24) + GAP
    bg = Image.new("RGB", (width, height), (12, 20, 38))
    draw = ImageDraw.Draw(bg)
    draw.text((GAP, 14), f"Heron 桌宠 40 场景首帧定妆图（Seedream 5.0 Pro · 绿幕多参考）", font=font(24), fill=(235, 242, 252))
    for i, scene in enumerate(scenes):
        img = Image.open(os.path.join(KEYFRAMES, f"{scene['id']}.png")).convert("RGB")
        # 统一缩放到方形 tile 内的 85%
        img.thumbnail((int(TILE * 0.92), int(TILE * 0.92)), Image.LANCZOS)
        tile = Image.new("RGB", (TILE, TILE), (24, 34, 56))
        tile.paste(img, ((TILE - img.width) // 2, (TILE - img.height) // 2))
        x = GAP + (i % COLS) * (TILE + GAP)
        y = head + (i // COLS) * (TILE + GAP + 24)
        bg.paste(tile, (x, y))
        label = f"{scene['no']}. {scene['name']}"[:26]
        draw.text((x + 2, y + TILE + 3), label, font=font(15), fill=(180, 200, 224))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bg.save(OUT, quality=88)
    print("sheet ->", OUT, bg.size, len(scenes), "scenes")


if __name__ == "__main__":
    main()
