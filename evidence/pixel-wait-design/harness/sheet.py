# usage: python3 sheet.py <name> <x0> <y0> <x1> <y1> <scale> <cols> <rows> [suffix]  -> out/sheet-<name>-<n>.jpg, crops of every tick on the page colour
import sys, glob
from PIL import Image, ImageDraw
name, x0, y0, x1, y1 = sys.argv[1], *map(int, sys.argv[2:6]); sc = float(sys.argv[6]); cols, rows = int(sys.argv[7]), int(sys.argv[8])
suf = sys.argv[9] if len(sys.argv) > 9 else ""
files = sorted(f for f in glob.glob(f"out/{name}-[0-9][0-9][0-9]{suf}.png"))
w, h = int((x1 - x0) * sc), int((y1 - y0) * sc)
for s in range(0, len(files), cols * rows):
    sheet = Image.new("RGB", (cols * w, rows * h), (250, 248, 244)); d = ImageDraw.Draw(sheet)
    for i, f in enumerate(files[s:s + cols * rows]):
        im = Image.open(f).convert("RGBA"); bg = Image.new("RGBA", im.size, (250, 248, 244, 255)); bg.alpha_composite(im)
        c = bg.crop((x0, y0, x1, y1)).resize((w, h), Image.LANCZOS).convert("RGB")
        sheet.paste(c, ((i % cols) * w, (i // cols) * h)); d.text(((i % cols) * w + 4, (i // cols) * h + 2), f.split("-")[-1 if not suf else -2][:3], fill=(200, 0, 0))
    sheet.save(f"out/sheet-{name}{suf}-{s // (cols * rows)}.jpg", quality=80)
    print(f"out/sheet-{name}{suf}-{s // (cols * rows)}.jpg", sheet.size)
