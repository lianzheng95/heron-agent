"""
Trace flat artwork out of a raster image and emit a clean SVG path.

Pipeline: mask (grey threshold or colour distance) -> blur -> connected
components -> Moore boundary trace -> RDP simplify -> corner detection ->
Catmull-Rom cubic Beziers.

Usage:
    python scripts/brand-trace.py input.jpg out.svg [--threshold 170] [--blur 2]
        [--epsilon 1.5] [--size 1024] [--margin 0.06] [--color "#b4532f"]
        [--invert] [--all] [--mask-color "#0e1116"] [--tolerance 70]

For line art keep --all so separate strokes are all traced; isolate a single
colour with --mask-color.
"""

import argparse
import math

import numpy as np
from PIL import Image
from scipy import ndimage

# ---------------------------------------------------------------- raster -> mask


def parse_hex(value):
    value = value.lstrip("#")
    return [int(value[i : i + 2], 16) for i in (0, 2, 4)]


def load_mask(path, threshold, blur, invert, mask_color=None, tolerance=70.0,
              keep_all=False, min_area=150):
    img = Image.open(path).convert("RGB")
    arr = np.asarray(img, dtype=np.float32)
    if blur > 0:
        arr = ndimage.gaussian_filter(arr, (blur, blur, 0))

    if mask_color is not None:
        target = np.asarray(mask_color, dtype=np.float32)
        dist = np.sqrt(((arr - target) ** 2).sum(axis=2))
        mask = dist < tolerance
    else:
        grey = arr.mean(axis=2)
        mask = grey > threshold if invert else grey < threshold

    if not mask.any():
        raise SystemExit("mask is empty - adjust --threshold / --mask-color / --invert")

    labels, n = ndimage.label(mask)
    if n > 1:
        sizes = ndimage.sum(mask, labels, range(1, n + 1))
        if keep_all:
            keep = [i + 1 for i, s in enumerate(sizes) if s >= min_area]
            mask = np.isin(labels, keep)
        else:
            mask = labels == (int(np.argmax(sizes)) + 1)
    return mask


# ------------------------------------------------------------- boundary tracing

DIRS = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]


def moore_trace(binary):
    """Clockwise Moore-neighbour boundary trace of one connected region."""
    ys, xs = np.nonzero(binary)
    if len(ys) == 0:
        return []
    start = (int(ys[0]), int(xs[0]))

    contour = [start]
    current = start
    backtrack = 6  # approached the start pixel from its left
    seen = set()

    while True:
        key = (current, backtrack)
        if key in seen:
            break
        seen.add(key)

        advanced = False
        for k in range(1, 9):
            idx = (backtrack + k) % 8
            dy, dx = DIRS[idx]
            cand = (current[0] + dy, current[1] + dx)
            if binary[cand]:
                current = cand
                backtrack = (idx + 4) % 8
                contour.append(current)
                advanced = True
                break
        if not advanced:
            break
        if current == start and len(contour) > 8:
            break
        if len(contour) > 400_000:
            break

    if len(contour) > 1 and contour[-1] == contour[0]:
        contour.pop()
    return contour


def mask_to_contours(mask, keep_all=False, min_area=150):
    """Return [(outer, [holes]), ...] in (x, y) coordinates."""
    labels, n = ndimage.label(mask)
    components = []
    for index in range(1, n + 1):
        component = labels == index
        area = int(component.sum())
        if area < min_area:
            continue
        if not keep_all and components:
            break
        outer = moore_trace(np.pad(component, 1, mode="constant", constant_values=False))
        if len(outer) < 8:
            continue

        holes = []
        filled = ndimage.binary_fill_holes(component)
        hole_mask = filled & ~component
        if hole_mask.any():
            hole_labels, hole_count = ndimage.label(hole_mask)
            for h in range(1, hole_count + 1):
                part = hole_labels == h
                if part.sum() < 24:
                    continue
                holes.append(
                    moore_trace(np.pad(part, 1, mode="constant", constant_values=False))
                )

        # moore_trace works in (row, col); SVG needs (x, y)
        components.append(
            (
                [(c, r) for r, c in outer],
                [[(c, r) for r, c in hole] for hole in holes],
            )
        )
    return components


# ------------------------------------------------------------------ simplify


def rdp(points, epsilon):
    if len(points) < 4:
        return points
    pts = np.asarray(points, dtype=np.float64)
    keep = np.zeros(len(pts), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        seg = pts[j] - pts[i]
        norm = np.linalg.norm(seg)
        rel = pts[i + 1 : j] - pts[i]
        if norm < 1e-9:
            dist = np.linalg.norm(rel, axis=1)
        else:
            cross = seg[0] * rel[:, 1] - seg[1] * rel[:, 0]
            dist = np.abs(cross) / norm
        k = int(np.argmax(dist))
        if dist[k] > epsilon:
            idx = i + 1 + k
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    out = pts[keep]
    if len(out) > 2 and np.allclose(out[0], out[-1]):
        out = out[:-1]
    return [tuple(p) for p in out]


def rdp_closed(points, epsilon):
    pts = np.asarray(points, dtype=np.float64)
    if len(pts) < 8:
        return [tuple(p) for p in pts]
    distances = np.linalg.norm(pts - pts[0], axis=1)
    far = int(np.argmax(distances))
    first = rdp(points[: far + 1], epsilon)
    second = rdp(points[far:] + points[:1], epsilon)
    return first[:-1] + second[:-1]


# ------------------------------------------------------------------ bezier out


def angle_at(prev, cur, nxt):
    v1 = np.asarray(prev) - np.asarray(cur)
    v2 = np.asarray(nxt) - np.asarray(cur)
    n1 = np.linalg.norm(v1)
    n2 = np.linalg.norm(v2)
    if n1 < 1e-9 or n2 < 1e-9:
        return 180.0
    cosine = np.clip(np.dot(v1, v2) / (n1 * n2), -1, 1)
    return math.degrees(math.acos(cosine))


def closed_catmull_rom_path(points, tension=1.0, corner_deg=95.0):
    pts = [np.asarray(p, dtype=np.float64) for p in points]
    n = len(pts)
    if n < 3:
        return ""

    corners = {
        i for i in range(n) if angle_at(pts[i - 1], pts[i], pts[(i + 1) % n]) < corner_deg
    }

    d = [f"M {pts[0][0]:.2f} {pts[0][1]:.2f}"]
    i = 0
    while i < n:
        j = (i + 1) % n
        p0, p1, p2, p3 = pts[(i - 1) % n], pts[i], pts[j], pts[(j + 1) % n]
        c1 = p1 if i in corners else p1 + (p2 - p0) * (tension / 6.0)
        c2 = p2 if j in corners else p2 - (p3 - p1) * (tension / 6.0)
        d.append(
            f"C {c1[0]:.2f} {c1[1]:.2f} {c2[0]:.2f} {c2[1]:.2f} {p2[0]:.2f} {p2[1]:.2f}"
        )
        i += 1
    d.append("Z")
    return " ".join(d)


# ------------------------------------------------------------------ assemble


def normalise(contours, size, margin):
    all_points = np.concatenate([np.asarray(c, dtype=np.float64) for c in contours if c])
    lo = all_points.min(axis=0)
    hi = all_points.max(axis=0)
    span = np.maximum(hi - lo, 1e-6)
    scale = size * (1 - 2 * margin) / span.max()
    offset = np.array([size / 2.0, size / 2.0]) - (lo + span / 2.0) * scale
    return [
        [tuple(np.asarray(p, dtype=np.float64) * scale + offset) for p in c] for c in contours
    ]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--threshold", type=float, default=170)
    ap.add_argument("--blur", type=float, default=2.0)
    ap.add_argument("--epsilon", type=float, default=1.5)
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--margin", type=float, default=0.06)
    ap.add_argument("--color", default="#b4532f")
    ap.add_argument("--invert", action="store_true")
    ap.add_argument("--tension", type=float, default=1.0)
    ap.add_argument("--corner", type=float, default=95.0)
    ap.add_argument("--all", action="store_true", help="trace every stroke, not just the biggest")
    ap.add_argument("--mask-color", default=None, help="isolate one ink colour, e.g. #0e1116")
    ap.add_argument("--tolerance", type=float, default=70.0)
    ap.add_argument("--min-area", type=float, default=150)
    args = ap.parse_args()

    mask_color = parse_hex(args.mask_color) if args.mask_color else None
    mask = load_mask(
        args.src, args.threshold, args.blur, args.invert,
        mask_color, args.tolerance, args.all, args.min_area,
    )
    components = mask_to_contours(mask, args.all, args.min_area)
    if not components:
        raise SystemExit("no components found")

    contours = []
    for outer, holes in components:
        contours.append(rdp_closed(outer, args.epsilon))
        for hole in holes:
            contours.append(rdp_closed(hole, args.epsilon))
    contours = [c for c in contours if len(c) >= 3]
    normalised = normalise(contours, args.size, args.margin)

    d = " ".join(
        closed_catmull_rom_path(c, args.tension, args.corner) for c in normalised
    )
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{args.size}" height="{args.size}" '
        f'viewBox="0 0 {args.size} {args.size}" fill="none" role="img" aria-label="mark">\n'
        f'  <path fill="{args.color}" fill-rule="evenodd" d="{d}"/>\n'
        f"</svg>\n"
    )
    with open(args.out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(svg)

    print(
        f"wrote {args.out}: {len(components)} component(s), {len(normalised)} subpath(s), "
        f"{sum(len(c) for c in normalised)} points"
    )


if __name__ == "__main__":
    main()
