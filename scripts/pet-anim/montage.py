"""Build one review sheet: every scene as a row of its frames on a dark desk.

Usage: python scripts/pet-anim/montage.py [--out screenshots/pet-anim/all-scenes.png]
"""
from __future__ import annotations

import argparse
import json
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
MANIFEST = os.path.join(ANIM, "manifest.json")

BG = (12, 20, 38, 255)
CARD = (22, 33, 58, 255)
INK = (226, 237, 250)
DIM = (140, 160, 190)
THUMB_H = 150


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ]:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "screenshots", "pet-anim", "all-scenes.png"))
    args = ap.parse_args()
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    order = manifest.get("order") or list(manifest["scenes"].keys())
    scenes = manifest["scenes"]
    rows = len(order)
    thumb_w = int(THUMB_H * manifest["canvas"]["w"] / manifest["canvas"]["h"])
    gap = 10
    left = 210
    top = 104
    width = left + len(max([s["frames"] for s in scenes.values()], key=len)) * (thumb_w + gap) + 24
    height = top + rows * (THUMB_H + gap + 26) + 20
    canvas = Image.new("RGBA", (width, height), BG)
    draw = ImageDraw.Draw(canvas)
    title_font = load_font(26)
    label_font = load_font(18)
    small_font = load_font(14)

    draw.text((24, 24), "Heron 桌宠动画 · 10 场景分镜总览", font=title_font, fill=INK)
    draw.text(
        (24, 60),
        f"Seedream 5.0 Pro 透明精灵表 · {manifest['canvas']['w']}x{manifest['canvas']['h']} · 逐帧播放 · 人物 ID 一致",
        font=small_font,
        fill=DIM,
    )

    for ri, scene_id in enumerate(order):
        scene = scenes[scene_id]
        y = top + ri * (THUMB_H + gap + 26)
        draw.rounded_rectangle((16, y - 8, width - 16, y + THUMB_H + 22), radius=12, fill=CARD)
        tri = "循环" if scene["loop"] else "一次性"
        draw.text((32, y + 38), scene["label"], font=label_font, fill=INK)
        draw.text((32, y + 64), f"{tri} · {scene['totalMs']}ms · {len(scene['frames'])} 帧", font=small_font, fill=DIM)
        for fi, frame in enumerate(scene["frames"]):
            src = os.path.join(ANIM, "..", "..", "..", frame["src"].lstrip("/"))
            # frame["src"] is /assets/pet/animations/... -> map to repo path
            repo_rel = frame["src"].lstrip("/").split("/", 1)[1]  # drop leading "assets"
            path = os.path.join(ROOT, "assets", repo_rel)
            if not os.path.exists(path):
                path = os.path.join(ROOT, frame["src"].lstrip("/"))
            img = Image.open(path).convert("RGBA")
            img = img.resize((thumb_w, THUMB_H), Image.LANCZOS)
            x = left + fi * (thumb_w + gap)
            tile = Image.new("RGBA", (thumb_w, THUMB_H), (10, 16, 30, 255))
            tile.alpha_composite(img)
            canvas.alpha_composite(tile, (x, y))
            draw.text((x + 4, y + THUMB_H + 3), f"{fi + 1}", font=small_font, fill=DIM)

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    canvas.convert("RGB").save(args.out)
    print("montage ->", args.out, canvas.size)


if __name__ == "__main__":
    main()
