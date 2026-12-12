"""Build a labelled overview sheet of all 50 animations (one poster per scene).

Existing 10 frame scenes use scenes/<id>/poster.png; generated video scenes use
videos/<id>/poster.png. Grouped by category, 5 cards per row.

Usage: python scripts/pet-anim/overview_sheet.py
"""
from __future__ import annotations

import json
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
OUT = os.path.join(ROOT, "screenshots", "pet-anim", "all-50-scenes.png")

CARD_W, CARD_H = 230, 262
GAP = 14
COLS = 5
CAT_ORDER = ["agent", "interaction", "leisure", "emotion"]


def font(size: int) -> ImageFont.FreeTypeFont:
    for p in [r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\msyhbd.ttc", r"C:\Windows\Fonts\simhei.ttf"]:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                pass
    return ImageFont.load_default()


def poster_for(scene: dict) -> str | None:
    candidates = [
        os.path.join(ANIM, "scenes", scene["id"], "poster.png"),
        os.path.join(ANIM, "videos", scene["id"], "poster.png"),
    ]
    for c in candidates:
        if os.path.exists(c):
            return c
    return None


def main() -> None:
    catalog = json.load(open(CATALOG, encoding="utf-8"))
    cats = catalog["categories"]
    groups = {c: [s for s in catalog["scenes"] if s["category"] == c] for c in CAT_ORDER}
    total = sum(len(g) for g in groups.values())
    rows_per_group = {c: (len(g) + COLS - 1) // COLS for c, g in groups.items()}
    head = 92
    group_head = 46
    width = GAP + COLS * (CARD_W + GAP)
    height = head + sum(group_head + rows_per_group[c] * (CARD_H + GAP) for c in CAT_ORDER) + GAP
    bg = Image.new("RGB", (width, height), (10, 17, 32))
    draw = ImageDraw.Draw(bg)
    draw.text((GAP + 8, 18), "Heron 桌宠 · 50 个动画总览", font=font(30), fill=(235, 243, 253))
    draw.text(
        (GAP + 8, 56),
        f"{total} 个场景（已完成 {sum(1 for s in catalog['scenes'] if s['status'] == 'done')} 个逐帧 + 已生成视频 "
        f"{sum(1 for s in catalog['scenes'] if s['status'] == 'video-ready')} 个） · 人物 ID 一致 · 透明背景",
        font=font(15),
        fill=(150, 172, 200),
    )
    y = head
    for cat in CAT_ORDER:
        group = groups[cat]
        draw.text((GAP + 8, y + 8), f"{cats[cat]['cn']} · {len(group)} 个", font=font(20), fill=(196, 214, 238))
        y += group_head
        for i, scene in enumerate(group):
            x = GAP + (i % COLS) * (CARD_W + GAP)
            yy = y + (i // COLS) * (CARD_H + GAP)
            card = Image.new("RGB", (CARD_W, CARD_H), (20, 30, 52))
            poster = poster_for(scene)
            if poster:
                img = Image.open(poster).convert("RGBA")
                img.thumbnail((CARD_W - 16, CARD_H - 64), Image.LANCZOS)
                tile = Image.new("RGBA", (CARD_W - 16, CARD_H - 64), (16, 25, 44, 255))
                tile.alpha_composite(img, ((tile.width - img.width) // 2, (tile.height - img.height) // 2))
                card.paste(tile.convert("RGB"), (8, 8))
            d = ImageDraw.Draw(card)
            d.text((10, CARD_H - 52), f"{scene['no']}. {scene['name']}"[:24], font=font(14), fill=(232, 240, 250))
            kind = "循环" if scene["kind"] == "loop" else "一次性"
            status = "视频" if scene["status"] == "video-ready" else "逐帧"
            d.text((10, CARD_H - 32), f"{status} · {kind} · {scene['seconds']}s", font=font(12), fill=(130, 155, 185))
            bg.paste(card, (x, yy))
        y += rows_per_group[cat] * (CARD_H + GAP)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bg.save(OUT)
    print("overview ->", OUT, bg.size, "scenes:", total)


if __name__ == "__main__":
    main()
