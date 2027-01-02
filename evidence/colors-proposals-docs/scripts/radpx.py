# Pixel reading of the top-left corner of the first type tag in the pictures that rad.mjs took (rad/*.png, 2 device
# pixels per CSS pixel). For each pixel row from the top of the tag: how far to the right the tag's fill starts.
# A radius of 4 px (8 device pixels) gives about [4, 3, 2, 1, 0, 0]; 8 px gives about [11, 9, 7, 6, 5, 4, 3, 2, 2, 1, 1, 0].
# Usage: python3 -I radpx.py
import json
from PIL import Image
D = "/home/dev/design-gen/cpd/app"
places = json.load(open(D + "/rad.json"))
def near(a, b): return sum(abs(x - y) for x, y in zip(a[:3], b[:3])) <= 12
for name, p in places.items():
    im = Image.open(f"{D}/rad/{name}.png").convert("RGB")
    x0, y0, h = round(p["x"]), round(p["y"]), round(p["h"])
    fill = im.getpixel((x0 + 3, y0 + h // 2))
    rows = []
    for dy in range(0, 14):
        off = next((dx for dx in range(0, 30) if near(im.getpixel((x0 + dx, y0 + dy)), fill)), None)
        rows.append(off)
    print(f"{name:22} tag \"{p['text']}\" fill {fill} left offsets per row: {rows}")
