# usage: python3 small.py <width> <out.png> <in.png>...  — puts the pictures side by side at the given width each, for a quick look.
import sys
from PIL import Image
w = int(sys.argv[1]); out = sys.argv[2]; ims = [Image.open(p).convert("RGB") for p in sys.argv[3:]]
ims = [im.resize((w, round(im.height * w / im.width)), Image.LANCZOS) for im in ims]
sheet = Image.new("RGB", (w * len(ims) + 8 * (len(ims) - 1), max(im.height for im in ims)), "#888888")
for i, im in enumerate(ims): sheet.paste(im, (i * (w + 8), 0))
sheet.save(out)
