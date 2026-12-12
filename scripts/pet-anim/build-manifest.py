"""Build assets/pet/animations/manifest.json from catalog.json + scenes.json.

- 10 shipped scenes keep their existing 6-frame entries (status `done`)
- scenes with `status == "video-ready"` get a `clip` entry (alpha WebM + poster)
- planned scenes without clips are skipped until their video is ready
- adds category metadata so the gallery can group all 50 animations

Usage: python scripts/pet-anim/build-manifest.py
"""
from __future__ import annotations

import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANIM = os.path.join(ROOT, "assets", "pet", "animations")
CATALOG = os.path.join(ANIM, "catalog.json")
MANIFEST = os.path.join(ANIM, "manifest.json")


def main() -> None:
    catalog = json.load(open(CATALOG, encoding="utf-8"))
    previous = json.load(open(MANIFEST, encoding="utf-8"))
    old_scenes = previous.get("scenes", {})

    entries = {}
    order = []
    category_of: dict[str, str] = {}
    for scene in catalog["scenes"]:
        sid = scene["id"]
        category_of[sid] = scene["category"]
        if scene["status"] == "done" and sid in old_scenes:
            entry = dict(old_scenes[sid])
            entry["category"] = scene["category"]
            entry["kind"] = "frames"
            entries[sid] = entry
            order.append(sid)
        elif scene["status"] == "video-ready" and scene.get("clip"):
            clip = scene["clip"]
            entries[sid] = {
                "id": sid,
                "label": scene["name"],
                "brief": scene["oneLine"],
                "trigger": scene["trigger"],
                "loop": bool(scene.get("kind") == "loop"),
                "kind": "video",
                "fallbackAction": [],
                "totalMs": clip["durationMs"],
                "poster": clip["poster"],
                "webm": clip["webm"],
                "frames": [],
                "category": scene["category"],
            }
            order.append(sid)

    manifest = {
        "version": 2,
        "character": catalog["character"]["id"],
        "name": catalog["character"]["name"],
        "canvas": {"w": 448, "h": 512},
        "reference": "/assets/pet/animations/reference/master-ref.png",
        "generatedBy": {
            "image": catalog["scenes"][0].get("videoParams", {}).get("model") if False else "doubao-seedream-5-0-pro-260628",
            "videoModel": "doubao-seedance-2-5-flash-261115",
        },
        "categories": catalog["categories"],
        "categoryOf": category_of,
        "order": order,
        "scenes": entries,
    }
    json.dump(manifest, open(MANIFEST, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    videos = sum(1 for e in entries.values() if e.get("kind") == "video")
    print(f"manifest -> {MANIFEST}: {len(entries)} scenes ({len(entries) - videos} frames + {videos} video)")


if __name__ == "__main__":
    main()
