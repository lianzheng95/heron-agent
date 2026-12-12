"""Extract 3 keyed frames (25/50/75%) from raw Seedance mp4s for spot review."""
import importlib.util
import os
import sys

ROOT = r"E:\Projects\always-on-agent"
spec = importlib.util.spec_from_file_location("pv", os.path.join(ROOT, "scripts", "pet-anim", "process-videos.py"))
pv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pv)

ids = sys.argv[1:] or ["weather_hot", "weather_cold", "birthday", "music", "schedule_wait", "diary"]
out_root = os.path.join(ROOT, ".tmp-qa", "qc2")
os.makedirs(out_root, exist_ok=True)
for scene_id in ids:
    mp4 = os.path.join(ROOT, "assets", "pet", "animations", "raw", "videos", f"{scene_id}.mp4")
    if not os.path.exists(mp4):
        print("missing", scene_id)
        continue
    frames, fps = pv.decode_keyed(mp4)
    n = len(frames)
    out = os.path.join(out_root, scene_id)
    os.makedirs(out, exist_ok=True)
    for frac in (0.25, 0.5, 0.75):
        frames[int(n * frac)].save(os.path.join(out, f"f{int(frac*100):02d}.png"))
    print(scene_id, n, "frames, fps", fps)
