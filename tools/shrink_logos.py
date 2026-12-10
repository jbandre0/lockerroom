"""Shrink the downloaded logos to the size the site actually draws them at.

    python3 -I tools/shrink_logos.py [--size 72]

ESPN serves 500px PNGs; the UI draws them at 22px, so 72px covers a 3x screen with room to spare.
This takes the folder from about 18 MB to about 2 MB, which matters for a repo that is also the
deployed site. Run it once after tools/fetch_logos.mjs; running it again is harmless because an
already-small file is left alone.
"""
import os
import sys
from PIL import Image

SIZE = 72
if "--size" in sys.argv:
    SIZE = int(sys.argv[sys.argv.index("--size") + 1])

DIR = "assets/logos"
before = after = 0
changed = skipped = 0

for name in sorted(os.listdir(DIR)):
    if not name.endswith(".png"):
        continue
    path = os.path.join(DIR, name)
    before += os.path.getsize(path)
    try:
        with Image.open(path) as im:
            im.load()
            if max(im.size) <= SIZE:
                after += os.path.getsize(path)
                skipped += 1
                continue
            im = im.convert("RGBA")
            im.thumbnail((SIZE, SIZE), Image.LANCZOS)
            im.save(path, "PNG", optimize=True)
        changed += 1
    except Exception as exc:                                  # a broken download is not fatal
        print(f"  skipped {name}: {exc}")
    after += os.path.getsize(path)

print(f"logos: {changed} resized to {SIZE}px, {skipped} already small")
print(f"  {before / 1e6:.1f} MB -> {after / 1e6:.1f} MB")
