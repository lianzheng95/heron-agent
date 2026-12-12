"""Turn generated Seedance clips into transparent pet animation clips.

Generalises the original video_to_frames.py for the 50-scene catalogue:

  * `--all` / `--only`: process assets/pet/animations/raw/videos/<id>.mp4
    - decode + chroma-key to transparent frames
    - trim to the catalogue target duration (1-2s, complex 3-4s; the model is
      always asked for 4s because Seedance 2.5 flash i2v requires >=4s)
    - for loop scenes pick the trim window whose first/last silhouettes match
      best, so the loop seam is invisible
    - encode a VP9-alpha WebM (small, smooth 24fps) + poster into
      assets/pet/animations/videos/<id>/
    - mark the scene `video-ready` in catalog.json
  * `--input <mp4> --scene <id> --out <dir>`: QA a single clip without touching
    the catalogue (writes frames + contact sheet only).

Requires: pillow, numpy, imageio-ffmpeg.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import tempfile

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
RAW_VIDEOS = os.path.join(ANIM, "raw", "videos")
OUT_VIDEOS = os.path.join(ANIM, "videos")

CANVAS_W, CANVAS_H = 448, 512
BOTTOM_MARGIN = 12
TARGET_H = 452
GREEN = (0, 255, 0)


def key_green(rgb: np.ndarray) -> np.ndarray:
    a = rgb.astype(np.float32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    dominance = g - np.maximum(r, b)
    bg = np.clip((dominance - 55.0) / 70.0, 0.0, 1.0) * np.clip((g - 120.0) / 60.0, 0.0, 1.0)
    alpha = 1.0 - bg
    am = Image.fromarray((alpha * 255).astype(np.uint8), "L").filter(ImageFilter.MinFilter(3))
    alpha = np.asarray(am).astype(np.float32) / 255.0
    # Despill twice: video compression smears green into edges more than stills.
    spill = np.clip(dominance, 0, None) * (1.0 - alpha) * 0.9
    g = np.clip(g - spill, 0, 255)
    spill2 = np.clip(g - np.maximum(r, b), 0, None) * (1.0 - alpha) * 0.6
    g = np.clip(g - spill2, 0, 255)
    out = np.stack([r, g, b, alpha * 255.0], axis=-1)
    return out.astype(np.uint8)


def place(rgba: np.ndarray) -> Image.Image:
    ys, xs = np.where(rgba[..., 3] > 16)
    if len(xs) == 0:
        return Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    crop = Image.fromarray(rgba[y0:y1, x0:x1], "RGBA")
    scale = min(TARGET_H / crop.height, (CANVAS_W - 2) / crop.width)
    crop = crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    canvas.alpha_composite(crop, ((CANVAS_W - crop.width) // 2, CANVAS_H - BOTTOM_MARGIN - crop.height))
    return canvas


def checkerboard(w: int, h: int, step: int = 16) -> Image.Image:
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = im.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = (236, 242, 248, 255) if ((x // step + y // step) % 2 == 0) else (208, 218, 228, 255)
    return im


def contact_sheet(frames: list[Image.Image], cols: int = 8) -> Image.Image:
    tw, th = CANVAS_W // 2, CANVAS_H // 2
    rows = max(1, (len(frames) + cols - 1) // cols)
    bg = checkerboard(tw * cols, th * rows)
    for i, f in enumerate(frames):
        bg.alpha_composite(f.resize((tw, th), Image.LANCZOS), ((i % cols) * tw, (i // cols) * th))
    return bg


def silhouette(img: Image.Image, size: int = 32) -> np.ndarray:
    a = np.asarray(img.resize((size, size), Image.BILINEAR))[..., 3] > 64
    return a


def loop_iou(a: np.ndarray, b: np.ndarray) -> float:
    inter = np.logical_and(a, b).sum()
    union = np.logical_or(a, b).sum()
    return float(inter / union) if union else 1.0


def decode_keyed(mp4: str, max_seconds: float = 30.0) -> tuple[list[Image.Image], float]:
    import imageio_ffmpeg

    gen = imageio_ffmpeg.read_frames(mp4, pix_fmt="rgb24")
    meta = next(gen)
    fps = float(meta.get("fps") or 24)
    size = meta.get("size")
    frames: list[Image.Image] = []
    for raw in gen:
        if len(frames) / fps >= max_seconds:
            break
        rgb = np.frombuffer(raw, dtype=np.uint8).reshape((size[1], size[0], 3))
        frames.append(place(key_green(rgb)))
    return frames, fps


def pick_window(frames: list[Image.Image], fps: float, target_s: float, loop: bool) -> tuple[int, int]:
    target = max(1, int(round(target_s * fps)))
    target = min(target, len(frames))
    if not loop or target >= len(frames):
        return 0, target
    sil = [silhouette(f) for f in frames]
    best_start, best = 0, -1.0
    for start in range(0, len(frames) - target + 1):
        score = loop_iou(sil[start], sil[start + target - 1])
        # Slight preference for starting near the beginning (action usually peaks early)
        score -= start * 0.0002
        if score > best:
            best, best_start = score, start
    return best_start, best_start + target


def encode_webm(frames: list[Image.Image], fps: float, out_webm: str) -> None:
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    tmp = tempfile.mkdtemp(prefix="pet-video-frames-")
    try:
        for i, frame in enumerate(frames):
            frame.save(os.path.join(tmp, f"f{i:05d}.png"))
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-framerate",
            str(fps),
            "-i",
            os.path.join(tmp, "f%05d.png"),
            "-c:v",
            "libvpx-vp9",
            "-pix_fmt",
            "yuva420p",
            "-b:v",
            "0",
            "-crf",
            "30",
            "-an",
            "-auto-alt-ref",
            "0",
            "-f",
            "webm",
            out_webm,
        ]
        subprocess.run(cmd, check=True, timeout=300)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def process_one(scene: dict, mp4: str, out_dir: str, update_catalog: bool) -> dict:
    frames, fps = decode_keyed(mp4)
    if not frames:
        raise RuntimeError("no frames decoded")
    target_s = float(scene.get("seconds") or 2)
    loop = scene.get("kind") == "loop"
    start, end = pick_window(frames, fps, target_s, loop)
    trimmed = frames[start:end]
    os.makedirs(out_dir, exist_ok=True)
    webm = os.path.join(out_dir, f"{scene['id']}.webm")
    encode_webm(trimmed, fps, webm)
    trimmed[0].save(os.path.join(out_dir, "poster.png"))
    contact_sheet(trimmed).convert("RGB").save(os.path.join(out_dir, "contact.jpg"), quality=78)
    meta = {
        "id": scene["id"],
        "kind": "video",
        "fps": fps,
        "frames": len(trimmed),
        "durationMs": int(round(len(trimmed) * 1000 / fps)),
        "loop": loop,
        "trimStart": start,
        "trimEnd": end,
        "sourceSeconds": round(len(frames) / fps, 2),
        "webm": f"/assets/pet/animations/videos/{scene['id']}/{scene['id']}.webm",
        "poster": f"/assets/pet/animations/videos/{scene['id']}/poster.png",
        "bytes": os.path.getsize(webm),
    }
    json.dump(meta, open(os.path.join(out_dir, "clip-meta.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    return meta


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--category", default="")
    ap.add_argument("--input", default="")
    ap.add_argument("--scene", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--max-seconds", type=float, default=6.0)
    args = ap.parse_args()

    catalog = json.load(open(CATALOG, encoding="utf-8"))

    if args.input:
        if not args.scene or not args.out:
            raise SystemExit("--input requires --scene <id> and --out <dir>")
        scene = next((s for s in catalog["scenes"] if s["id"] == args.scene), {"id": args.scene, "kind": "once", "seconds": args.max_seconds})
        frames, fps = decode_keyed(args.input, args.max_seconds)
        os.makedirs(args.out, exist_ok=True)
        for i, frame in enumerate(frames):
            frame.save(os.path.join(args.out, f"f{i:04d}.png"))
        contact_sheet(frames).save(os.path.join(args.out, "contact.png"))
        print(f"[qa] {scene['id']}: {len(frames)} frames @ {fps:.1f}fps -> {args.out}")
        return

    if not args.all and not args.only:
        ap.error("choose --all / --only, or --input for a single-clip QA")
    only = [s for s in args.only.split(",") if s]
    scenes = [s for s in catalog["scenes"] if s["status"] != "done"]
    if only:
        scenes = [s for s in scenes if s["id"] in only]
    if args.category:
        scenes = [s for s in scenes if s["category"] == args.category]

    processed, missing = 0, []
    for scene in scenes:
        mp4 = os.path.join(RAW_VIDEOS, f"{scene['id']}.mp4")
        if not os.path.exists(mp4):
            missing.append(scene["id"])
            continue
        out_dir = os.path.join(OUT_VIDEOS, scene["id"])
        try:
            meta = process_one(scene, mp4, out_dir, update_catalog=True)
        except Exception as e:  # noqa: BLE001
            print(f"[fail] {scene['id']}: {e}")
            continue
        scene["status"] = "video-ready"
        scene["clip"] = {
            "webm": meta["webm"],
            "poster": meta["poster"],
            "durationMs": meta["durationMs"],
            "loop": meta["loop"],
            "fps": meta["fps"],
            "frames": meta["frames"],
        }
        processed += 1
        print(
            f"[ok] {scene['id']}: {meta['frames']} frames {meta['durationMs']}ms "
            f"(trim {meta['trimStart']}-{meta['trimEnd']} of {meta['sourceSeconds']}s) {meta['bytes'] // 1024}KB"
        )
    if processed:
        json.dump(catalog, open(CATALOG, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"[processed] {processed}; missing raw videos: {len(missing)}")
    if missing:
        print("           ", ", ".join(missing))


if __name__ == "__main__":
    main()
