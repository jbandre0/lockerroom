#!/usr/bin/env python3
"""Turn the four source logos into the sizes the site actually serves.

The originals are 1024x1024 with a near-black background baked in (about #14181b). That background
is close enough to the dark theme's page colour that it disappears there; the script snaps it to
exactly --surface-0 so it does, and leaves it in place rather than keying it out, because the
artwork's lightest strokes are white and would vanish on the light theme.

Run after replacing anything in assets/brand/src/:

    python3 tools/build_brand.py
"""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "brand" / "src"
OUT = ROOT / "assets" / "brand"
SURFACE_0 = (18, 20, 23)   # --surface-0 in css/app.css
TOL = 26                   # how far from the corner colour still counts as background


def load(name):
    return Image.open(SRC / name).convert("RGB")


def renormalize(im):
    """Replace the source's own near-black with the site's page colour, exactly."""
    a = np.asarray(im).astype(np.int16)
    bg = a[2, 2].copy()
    mask = np.abs(a - bg).sum(2) < TOL
    a[mask] = SURFACE_0
    return Image.fromarray(a.astype(np.uint8))


def ink_box(im, pad_frac=0.0):
    """The bounding box of everything that is not background, optionally padded."""
    a = np.asarray(im).astype(np.int16)
    bg = a[2, 2]
    ys, xs = np.where(np.abs(a - bg).sum(2) > TOL)
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    if pad_frac:
        p = int(round(max(x1 - x0, y1 - y0) * pad_frac))
        x0, y0, x1, y1 = x0 - p, y0 - p, x1 + p, y1 + p
    return x0, y0, x1, y1


def square(im, pad_frac=0.06):
    """Crop to the art, then pad back out to a square of page colour."""
    x0, y0, x1, y1 = ink_box(im, pad_frac)
    side = max(x1 - x0, y1 - y0)
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    out = Image.new("RGB", (side, side), SURFACE_0)
    crop = im.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side))
    out.paste(crop, (0, 0))
    return out


def save(im, name, size):
    im.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
    print(f"  {name:22} {size}x{size}")


print("badge -> icons")
badge = square(renormalize(load("badge.webp")))
for size in (32, 48, 64, 180, 192, 512):
    save(badge, f"mark-{size}.png", size)

print("hoop -> page mark")
hoop = square(renormalize(load("hoop.webp")))
for size in (128, 256):
    save(hoop, f"hoop-{size}.png", size)

print("lockup -> about page and social card")
lock = renormalize(load("lockup.png"))
for size in (256, 512):
    save(square(lock), f"lockup-{size}.png", size)

# The social card is 1200x630: the lockup centred on page colour, nothing cropped.
card = Image.new("RGB", (1200, 630), SURFACE_0)
art = square(lock, pad_frac=0.0)
art = art.resize((560, 560), Image.LANCZOS)
card.paste(art, ((1200 - 560) // 2, (630 - 560) // 2))
card.save(OUT / "og.png", optimize=True)
print("  og.png                 1200x630")

print("wordmark -> kept at source size only (the live text wordmark reads better in the header)")
