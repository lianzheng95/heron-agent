"""Seedance video -> transparent pet frames.

Two modes:

  python scripts/pet-anim/video_to_frames.py --prepare-plates
      Build raw/<scene>-plate.png (first frame composited on pure green) so the
      Seedance image-to-video call has an opaque first frame.

  python scripts/pet-anim/video_to_frames.py --all [--max-seconds 3]
      For every raw/<scene>.mp4: decode, chroma-key the green plate to alpha,
      trim/scale to the 448x512 pet canvas, write frames + animated webp +
      poster, and update assets/pet/animations/manifest.json so the runtime
      player seamlessly upgrades from 6 stills to a 24fps video loop.

Requires: pillow, numpy, imageio-ffmpeg  (`python -m pip install imageio-ffmpeg`)
"""
from __future__ import annotations

import argparse
import json
import os
import shutil

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
RAW = os.path.join(ANIM, "raw")
SCENES = os.path.join(ANIM, "scenes.json")
MANIFEST = os.path.join(ANIM, "manifest.json")

CANVAS_W, CANVAS_H = 448, 512
BOTTOM_MARGIN = 12
TARGET_H = 452
GREEN = (0, 255, 0)


# --------------------------------------------------------------------------- plates
def prepare_plates(only: list[str] | None = None) -> None:
    plan = json.load(open(SCENES, encoding="utf-8"))
    os.makedirs(RAW, exist_ok=True)
    for scene in plan["scenes"]:
        if only and scene["id"] not in only:
            continue
        frame = os.path.join(ANIM, "scenes", scene["id"], "frames", "f00.png")
        if not os.path.exists(frame):
            print(f"[skip] {scene['id']}: missing {frame} (run assemble.py first)")
            continue
        rgba = np.asarray(Image.open(frame).convert("RGBA")).astype(np.float32)
        a = rgba[..., 3:4] / 255.0
        rgb = rgba[..., :3] * a + np.array(GREEN, dtype=np.float32) * (1.0 - a)
        out = os.path.join(RAW, f"{scene['id']}-plate.png")
        Image.fromarray(rgb.astype(np.uint8), "RGB").save(out)
        print(f"[plate] {scene['id']} -> {out}")


# ----------------------------------------------------------------------- chroma key
def key_green(rgb: np.ndarray) -> np.ndarray:
    a = rgb.astype(np.float32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    dominance = g - np.maximum(r, b)
    bg = np.clip((dominance - 55.0) / 70.0, 0.0, 1.0) * np.clip((g - 120.0) / 60.0, 0.0, 1.0)
    alpha = 1.0 - bg
    am = Image.fromarray((alpha * 255).astype(np.uint8), "L").filter(ImageFilter.MinFilter(3))
    alpha = np.asarray(am).astype(np.float32) / 255.0
    spill = np.clip(dominance, 0, None) * (1.0 - alpha) * 0.85
    out = np.stack([r, np.clip(g - spill, 0, 255), b, alpha * 255.0], axis=-1)
    return out.astype(np.uint8)


def place(rgba: np.ndarray) -> Image.Image:
    ys, xs = np.where(rgba[..., 3] > 16)
    if len(xs) == 0:
        return Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    crop = Image.fromarray(rgba[y0:y1, x0:x1], "RGBA")
    scale = min(TARGET_H / crop.height, (CANVAS_W - 2) / crop.width)
    crop = crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    canvas.alpha_composite(crop, ((CANVAS_W - crop.width) // 2, CANVAS_H - BOTTOM_MARGIN - crop.height))
    return canvas


# ------------------------------------------------------------------------ video IO
def video_frames(mp4: str):
    import imageio_ffmpeg

    gen = imageio_ffmpeg.read_frames(mp4, pix_fmt="rgb24")
    meta = next(gen)
    fps = float(meta.get("fps") or 24)
    size = meta.get("size")
    for raw in gen:
        yield np.frombuffer(raw, dtype=np.uint8).reshape((size[1], size[0], 3)), fps, size


def process_scene(scene_id: str, max_seconds: float) -> None:
    mp4 = os.path.join(RAW, f"{scene_id}.mp4")
    if not os.path.exists(mp4):
        print(f"[skip] {scene_id}: missing {mp4}")
        return
    plan = json.load(open(SCENES, encoding="utf-8"))
    scene = next(s for s in plan["scenes"] if s["id"] == scene_id)
    out_dir = os.path.join(ANIM, "scenes", scene_id)
    frames_dir = os.path.join(out_dir, "frames-video")
    if os.path.isdir(frames_dir):
        shutil.rmtree(frames_dir)
    os.makedirs(frames_dir, exist_ok=True)

    kept: list[Image.Image] = []
    fps = 24.0
    for rgb, vfps, _size in video_frames(mp4):
        fps = vfps
        if len(kept) / fps >= max_seconds:
            break
        kept.append(place(key_green(rgb)))
    if not kept:
        print(f"[skip] {scene_id}: no frames decoded")
        return

    rel_frames = []
    for i, img in enumerate(kept):
        name = f"frames-video/f{i:04d}.png"
        img.save(os.path.join(out_dir, name))
        rel_frames.append({"src": f"/assets/pet/animations/scenes/{scene_id}/{name}", "ms": int(round(1000 / fps)), "dy": 0, "scale": 1.0})

    webp = os.path.join(out_dir, f"{scene_id}.webp")
    kept[0].save(
        webp,
        format="WEBP",
        save_all=True,
        append_images=kept[1:],
        duration=max(20, int(round(1000 / fps))),
        loop=0 if scene.get("loop") else 1,
        quality=88,
        method=4,
        background=(0, 0, 0, 0),
    )
    kept[0].save(os.path.join(out_dir, "poster.png"))

    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    manifest["scenes"][scene_id]["frames"] = rel_frames
    manifest["scenes"][scene_id]["totalMs"] = len(rel_frames) * rel_frames[0]["ms"]
    manifest["scenes"][scene_id]["source"] = "seedance"
    manifest["scenes"][scene_id]["webp"] = f"/assets/pet/animations/scenes/{scene_id}/{scene_id}.webp"
    json.dump(manifest, open(MANIFEST, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"[ok] {scene_id}: {len(kept)} frames @ {fps:.1f}fps -> manifest + webp")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prepare-plates", action="store_true")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--max-seconds", type=float, default=3.0)
    args = ap.parse_args()
    only = [s for s in args.only.split(",") if s] or None
    if args.prepare_plates:
        prepare_plates(only)
        return
    if not args.all and not only:
        ap.error("choose --prepare-plates or --all/--only")
    plan = json.load(open(SCENES, encoding="utf-8"))
    scenes = [s["id"] for s in plan["scenes"] if (not only or s["id"] in only) and s["id"] in (only or []) or (not only)]
    try:
        import imageio_ffmpeg  # noqa: F401
    except ImportError:
        raise SystemExit("imageio-ffmpeg missing: python -m pip install imageio-ffmpeg")
    for scene_id in scenes:
        if os.path.exists(os.path.join(RAW, f"{scene_id}.mp4")):
            process_scene(scene_id, args.max_seconds)


if __name__ == "__main__":
    main()
