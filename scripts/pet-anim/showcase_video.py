"""Render a labelled showcase MP4 of all 50 pet animations.

For each scene in manifest order: sample ~1.5s at 24fps, composite the
transparent character over a desktop-like gradient with scene number/name/
category/duration labels, then encode H.264 with ffmpeg.

- frame scenes: reuse the shipped PNG frames (with their ms durations)
- video scenes: re-decode the raw Seedance mp4, chroma-key it and use the exact
  trimmed window stored in videos/<id>/clip-meta.json

Output: screenshots/pet-anim/50-scenes-showcase.mp4
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
MANIFEST = os.path.join(ANIM, "manifest.json")
CATALOG = os.path.join(ANIM, "catalog.json")
OUT = os.path.join(ROOT, "screenshots", "pet-anim", "50-scenes-showcase.mp4")

W, H = 1280, 720
FPS = 24
SCENE_SECONDS = 1.5
TRANSITION = 6  # frames

spec = importlib.util.spec_from_file_location("pv", os.path.join(ROOT, "scripts", "pet-anim", "process-videos.py"))
pv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pv)


def font(size: int) -> ImageFont.FreeTypeFont:
    for p in [r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\msyhbd.ttc", r"C:\Windows\Fonts\simhei.ttf"]:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except OSError:
                pass
    return ImageFont.load_default()


def background() -> Image.Image:
    bg = Image.new("RGB", (W, H), (10, 18, 34))
    top = (18, 30, 56)
    bottom = (8, 14, 28)
    d = ImageDraw.Draw(bg)
    for y in range(H):
        t = y / H
        c = tuple(int(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        d.line([(0, y), (W, y)], fill=c)
    # soft teal glow bottom-right
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([W - 520, H - 360, W + 220, H + 260], fill=(18, 92, 110))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    bg = Image.blend(bg, glow, 0.35)
    return bg


def load_frames(scene: dict, catalog_scene: dict) -> tuple[list[Image.Image], list[int]]:
    """Return frames + per-frame ms for the scene (already looping-friendly)."""
    if scene.get("kind") == "video":
        cid = scene["id"]
        meta = json.load(open(os.path.join(ANIM, "videos", cid, "clip-meta.json"), encoding="utf-8"))
        raw = os.path.join(ANIM, "raw", "videos", f"{cid}.mp4")
        frames, _fps = pv.decode_keyed(raw)
        trimmed = frames[meta["trimStart"] : meta["trimEnd"]]
        ms = int(round(1000 / meta["fps"]))
        return trimmed, [ms] * len(trimmed)
    frames = []
    holds = []
    for frame in scene.get("frames", []):
        src = os.path.join(ROOT, frame["src"].lstrip("/"))
        frames.append(Image.open(src).convert("RGBA"))
        holds.append(int(frame.get("ms", 160)))
    return frames, holds


def expand_to_fps(frames: list[Image.Image], holds: list[int], target_frames: int) -> list[Image.Image]:
    """Resample a variable-hold frame sequence to exactly target_frames at 24fps."""
    total = sum(holds) or 1
    out = []
    acc = 0
    idx = 0
    for i in range(target_frames):
        t = (i + 0.5) / target_frames * total
        while acc + holds[idx] <= t and idx < len(holds) - 1:
            acc += holds[idx]
            idx += 1
        out.append(frames[idx])
    return out


def main() -> None:
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    catalog = json.load(open(CATALOG, encoding="utf-8"))
    catalog_by_id = {s["id"]: s for s in catalog["scenes"]}
    cats = catalog["categories"]
    order = manifest["order"]
    total = len(order)
    target_frames = int(SCENE_SECONDS * FPS)
    tiles: list[Image.Image] = []
    tmpdir = tempfile.mkdtemp(prefix="pet-showcase-")
    print("rendering", total, "scenes ->", tmpdir)
    title_font = font(52)
    sub_font = font(24)
    label_font = font(40)
    meta_font = font(22)
    small_font = font(20)
    pos = 0
    for si, sid in enumerate(order):
        scene = manifest["scenes"][sid]
        cat_scene = catalog_by_id[sid]
        try:
            frames, holds = load_frames(scene, cat_scene)
            sampled = expand_to_fps(frames, holds, target_frames)
        except Exception as e:  # noqa: BLE001
            print("skip", sid, e)
            continue
        cat = cats.get(cat_scene["category"], {"cn": "场景"})
        kind = "循环" if scene.get("loop") else "一次性"
        for fi, char in enumerate(sampled):
            img = background().copy()
            d = ImageDraw.Draw(img)
            # character scaled to fit ~620px tall, feet anchored
            scale = min(620 / char.height, 560 / char.width)
            ch = char.resize((max(1, int(char.width * scale)), max(1, int(char.height * scale))), Image.LANCZOS)
            x = (W - ch.width) // 2
            y = H - 64 - ch.height
            img.paste(ch, (x, y), ch)
            # labels
            d.text((64, 54), f"{si + 1:02d} / {total:02d}", font=small_font, fill=(120, 160, 200))
            d.text((64, 84), scene["label"], font=label_font, fill=(238, 245, 255))
            d.text(
                (64, 140),
                f"{cat['cn']} · {kind} · {scene['totalMs'] / 1000:.1f}s",
                font=meta_font,
                fill=(150, 190, 225),
            )
            d.text((64, H - 46), scene.get("trigger", "")[:64], font=small_font, fill=(120, 150, 185))
            # progress bar
            bar_w = W - 128
            d.rounded_rectangle([64, H - 22, 64 + bar_w, H - 14], radius=4, fill=(30, 44, 70))
            filled = int(((si + (fi + 1) / target_frames) / total) * bar_w)
            d.rounded_rectangle([64, H - 22, 64 + max(8, filled), H - 14], radius=4, fill=(56, 180, 210))
            img.save(os.path.join(tmpdir, f"f{pos:06d}.png"))
            pos += 1
        print(f"{si + 1}/{total} {sid} rendered")
    ffmpeg = __import__("imageio_ffmpeg").get_ffmpeg_exe()
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-framerate",
        str(FPS),
        "-i",
        os.path.join(tmpdir, "f%06d.png"),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "21",
        "-movflags",
        "+faststart",
        OUT,
    ]
    subprocess.run(cmd, check=True, timeout=900)
    shutil.rmtree(tmpdir, ignore_errors=True)
    print("showcase ->", OUT, f"{os.path.getsize(OUT) / 1024 / 1024:.1f}MB, {pos} frames")


if __name__ == "__main__":
    main()
