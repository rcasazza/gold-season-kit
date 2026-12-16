"""Draws docs/icon.png (256x256) for the Godot Asset Library: a gold coin with a star on the
demo's dark green, and a small 7-step streak bar. Run: python3 tools/assets/make_icon.py
Needs Pillow. Drawn at 4x and downscaled for smooth edges."""
import math
import os
import sys

from PIL import Image, ImageDraw

S = 4
W = 256 * S
BG = (34, 48, 31)        # demo background #22301f
GROUND = (61, 90, 58)    # #3d5a3a
GOLD = (242, 194, 48)    # #f2c230
GOLD_DARK = (196, 146, 22)
LIGHT = (232, 238, 242)  # #e8eef2


def star(cx, cy, r_out, r_in, points=5):
    pts = []
    for i in range(points * 2):
        r = r_out if i % 2 == 0 else r_in
        a = -math.pi / 2 + i * math.pi / points
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def draw(out_path):
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, W - 1, W - 1], radius=48 * S, fill=BG)
    d.rounded_rectangle([16 * S, 16 * S, W - 16 * S, W - 16 * S], radius=36 * S, fill=GROUND)
    cx, cy, r = 128 * S, 112 * S, 72 * S
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD_DARK)
    r2 = r - 9 * S
    d.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], fill=GOLD)
    d.polygon(star(cx, cy, 44 * S, 18 * S), fill=GOLD_DARK)
    # Streak: 7 steps, the last one tallest.
    bw, gap, base = 16 * S, 8 * S, 222 * S
    x0 = cx - (7 * bw + 6 * gap) // 2
    for i in range(7):
        h = (8 + i * 3) * S if i < 6 else 34 * S
        x = x0 + i * (bw + gap)
        d.rounded_rectangle([x, base - h, x + bw, base], radius=4 * S, fill=GOLD if i == 6 else LIGHT)
    img.resize((256, 256), Image.LANCZOS).save(out_path, optimize=True)


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, "..", "..", "docs", "icon.png")
    draw(out)
    print(os.path.normpath(out))
