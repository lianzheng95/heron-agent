"""Objective QC metrics for generated video clips (alpha area stability, loop seam)."""
import json
import os
import subprocess
import tempfile

import numpy as np
from PIL import Image
import imageio_ffmpeg

ROOT = r"E:\Projects\always-on-agent"
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
VIDEOS = os.path.join(ANIM, "videos")
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


def load_alpha_frames(path: str):
    tmp = tempfile.mkdtemp(prefix="qc-")
    try:
        # `libvpx-vp9` is required: ffmpeg's native VP9 decoder drops the alpha
        # plane, which made every metric read as a perfect 1.000/0.000 before.
        subprocess.run(
            [
                FFMPEG,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-c:v",
                "libvpx-vp9",
                "-i",
                path,
                "-pix_fmt",
                "rgba",
                os.path.join(tmp, "f%05d.png"),
            ],
            check=True,
            timeout=180,
        )
        names = sorted(os.listdir(tmp))
        for name in names:
            yield np.asarray(Image.open(os.path.join(tmp, name)).convert("RGBA"))
    finally:
        import shutil

        shutil.rmtree(tmp, ignore_errors=True)


catalog = json.load(open(CATALOG, encoding="utf-8"))
rows = []
for scene in catalog["scenes"]:
    if scene["status"] != "video-ready":
        continue
    path = os.path.join(VIDEOS, scene["id"], f"{scene['id']}.webm")
    if not os.path.exists(path):
        continue
    areas, boxes = [], []
    first = last = None
    h = w = None
    for arr in load_alpha_frames(path):
        if h is None:
            h, w = arr.shape[:2]
        alpha = arr[..., 3] > 48
        area = int(alpha.sum())
        ys, xs = np.where(alpha)
        box = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())) if len(xs) else None
        areas.append(area)
        boxes.append(box)
        sil = alpha[::8, ::8] if len(xs) else None
        if first is None:
            first = sil
        last = sil
    n = len(areas)
    if n < 3:
        rows.append({"id": scene["id"], "frames": n, "note": "too short"})
        continue
    a = np.array(areas, dtype=np.float64)
    med = float(np.median(a)) or 1.0
    jumps = float(np.max(np.abs(np.diff(a)))) / med
    area_ratio = float(a.max() / max(1.0, a.min()))
    # bbox centre drift (fraction of frame)
    cx = [(b[0] + b[2]) / 2 / w for b in boxes if b]
    cy = [(b[1] + b[3]) / 2 / h for b in boxes if b]
    drift = max(max(cx) - min(cx), max(cy) - min(cy)) if cx else 0
    loop_iou = None
    if first is not None and last is not None and first.shape == last.shape:
        inter = np.logical_and(first, last).sum()
        union = np.logical_or(first, last).sum()
        loop_iou = float(inter / union) if union else 1.0
    rows.append(
        {
            "id": scene["id"],
            "no": scene["no"],
            "name": scene["name"],
            "kind": scene["kind"],
            "frames": n,
            "areaRatio": round(area_ratio, 3),
            "maxJump": round(jumps, 3),
            "drift": round(drift, 3),
            "loopIou": None if loop_iou is None else round(loop_iou, 3),
        }
    )

rows.sort(key=lambda r: (r.get("maxJump", 0) + max(0, r.get("areaRatio", 1) - 1.15)), reverse=True)
out = os.path.join(ROOT, "screenshots", "pet-anim", "video-qc-metrics.json")
json.dump(rows, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print(f"{'id':14s} {'kind':6s} {'frames':6s} {'areaRatio':9s} {'maxJump':8s} {'drift':6s} loopIou")
for r in rows:
    print(
        f"{r['id']:14s} {r['kind']:6s} {r['frames']:6d} {r.get('areaRatio', 0):9.3f} "
        f"{r.get('maxJump', 0):8.3f} {r.get('drift', 0):6.3f} {r.get('loopIou')}"
    )
print("->", out)
