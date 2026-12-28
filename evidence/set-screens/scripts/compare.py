# Side by side: the approved picture (left) and the built screen (right), at the same width.
import sys
from PIL import Image, ImageDraw, ImageFont
A = "/home/dev/design-gen/sets/approved/"
B = "/home/dev/design-gen/sets/app/out/"
OUT = "/home/dev/design-gen/sets/app/compare/"
PAIRS = {
    "dialog-light": "dialog-light", "dialog-dark": "dialog-dark", "dialog-mobile": "dialog-mobile-light", "dialog-reason-missing": "dialog-reason-missing-light",
    "idea-light": "idea-waiting-panel-light", "idea-dark": "idea-waiting-panel-dark", "idea-mobile": "idea-waiting-mobile-light",
    "idea-allowed": "idea-allowed-light", "idea-can-start": "idea-can-start-light", "idea-closed-pr": "idea-closed-pr-light", "idea-finished": "idea-finished-light", "idea-view-only": "idea-view-only-light",
    "kanban-light": "kanban-refused-light", "kanban-dark": "kanban-refused-dark", "kanban-both": "kanban-both-light", "kanban-mobile": "kanban-refused-mobile-light",
    "task-light": "task-waiting-panel-light", "task-dark": "task-waiting-panel-dark", "task-mobile": "task-waiting-mobile-light", "task-menu": "task-menu-light",
    "task-refused": "task-refused-light", "task-started": "task-started-light", "task-view-only": "task-view-only-light",
}
W, PAD, BAR = 720, 24, 44
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)
def fit(path):
    im = Image.open(path).convert("RGB")
    return im.resize((W, round(im.height * W / im.width)), Image.LANCZOS)
for name, built in PAIRS.items():
    left, right = fit(A + name + ".png"), fit(B + built + ".png")
    sheet = Image.new("RGB", (2 * W + 3 * PAD, max(left.height, right.height) + BAR + PAD), "#8a8a8a")
    draw = ImageDraw.Draw(sheet)
    draw.text((PAD, 10), f"Approved: {name}", fill="white", font=font)
    draw.text((2 * PAD + W, 10), f"Built: {built}", fill="white", font=font)
    sheet.paste(left, (PAD, BAR))
    sheet.paste(right, (2 * PAD + W, BAR))
    sheet.save(OUT + name + ".png")
    print(name, left.size, right.size)
