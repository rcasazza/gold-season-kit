"""Draws docs/thumbnail.png (1280x720, 16:9) for the Godot Asset Store listing: the icon's coin
and streak art with the kit's name on the left, and the real season panel from docs/demo.gif on
the right. Run: python3 tools/assets/make_thumbnail.py [out.png]
Needs Pillow 10.1+ built with FreeType (for its bundled scalable default font). Drawn at 2x and
downscaled. Output is byte-identical between runs on the same Pillow install."""
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_icon import BG, GOLD, GOLD_DARK, GROUND, LIGHT, star  # noqa: E402

OUT_W, OUT_H = 1280, 720
S = 2
W, H = OUT_W * S, OUT_H * S
MUTED = (176, 190, 172)

# The standings frame of docs/demo.gif (640x480), cropped to the season panel without the
# caption bar. Re-check these if the GIF is re-recorded.
GIF_SIZE = (640, 480)
FRAME = 333
PANEL_BOX = (136, 28, 504, 448)


def font(size):
    return ImageFont.load_default(size=size * S)


def panel_shot(gif_path):
    gif = Image.open(gif_path)
    if gif.size != GIF_SIZE or getattr(gif, "n_frames", 1) <= FRAME:
        raise SystemExit(f"{gif_path}: expected {GIF_SIZE[0]}x{GIF_SIZE[1]} with more than {FRAME} frames; "
                         "update FRAME and PANEL_BOX in make_thumbnail.py")
    gif.seek(FRAME)
    return gif.convert("RGB").crop(PANEL_BOX)


def coin_and_streak(d, cx, cy, r):
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD_DARK)
    r2 = r * 0.875
    d.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], fill=GOLD)
    d.polygon(star(cx, cy, r * 0.61, r * 0.25), fill=GOLD_DARK)
    # Streak: 7 steps beside the coin, the last one tallest and gold.
    bw, gap = r * 0.2, r * 0.1
    base = cy + r
    x0 = cx + r + r * 0.35
    for i in range(7):
        h = r * (0.22 + i * 0.09) if i < 6 else r * 0.9
        x = x0 + i * (bw + gap)
        d.rounded_rectangle([x, base - h, x + bw, base], radius=bw * 0.25, fill=GOLD if i == 6 else LIGHT)


def draw(out_path, gif_path):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    m = 36 * S
    d.rounded_rectangle([m, m, W - m, H - m], radius=40 * S, fill=GROUND)

    # Left: art and text.
    left = 96 * S
    coin_and_streak(d, left + 70 * S, 200 * S, 70 * S)
    y = 330 * S
    d.text((left, y), "Season Kit", font=font(76), fill=LIGHT, stroke_width=S, stroke_fill=LIGHT)
    d.text((left, y + 86 * S), "for Nakama", font=font(76), fill=GOLD, stroke_width=S, stroke_fill=GOLD)
    sub = font(28)
    d.text((left, y + 196 * S), "Weekly seasons, rank rewards", font=sub, fill=LIGHT)
    d.text((left, y + 236 * S), "and daily streaks for Godot 4", font=sub, fill=LIGHT)
    d.text((left, y + 296 * S), "Free · Apache-2.0", font=font(24), fill=MUTED)

    # Right: the real panel, scaled to fit with a soft shadow, and a label saying it is the demo's
    # dev-mode season (the GIF's caption, which said so, is cropped off).
    shot = panel_shot(gif_path)
    ph = 530 * S
    pw = round(shot.width * ph / shot.height)
    shot = shot.resize((pw, ph), Image.LANCZOS)
    px, py = W - 96 * S - pw, 72 * S
    shadow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(shadow).rounded_rectangle([px + 8 * S, py + 12 * S, px + pw + 8 * S, py + ph + 12 * S], radius=16 * S, fill=150)
    img.paste((14, 20, 13), mask=shadow.filter(ImageFilter.GaussianBlur(14 * S)))
    mask = Image.new("L", (pw, ph), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, pw - 1, ph - 1], radius=16 * S, fill=255)
    img.paste(shot, (px, py), mask)
    note = "Demo: a one-minute test season (dev mode)"
    nf = font(20)
    nw = d.textlength(note, font=nf)
    d.text((px + (pw - nw) / 2, py + ph + 18 * S), note, font=nf, fill=MUTED)

    img.resize((OUT_W, OUT_H), Image.LANCZOS).save(out_path, optimize=True)


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    docs = os.path.join(here, "..", "..", "docs")
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(docs, "thumbnail.png")
    draw(out, os.path.join(docs, "demo.gif"))
    print(os.path.normpath(out))
