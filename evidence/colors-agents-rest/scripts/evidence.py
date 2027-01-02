# usage: python3 evidence.py — writes the pictures for the evidence branch of task f908351f into ../evidence, at half size.
from PIL import Image
A = "/home/dev/design-gen/car/approved"; F = "/home/dev/design-gen/car/app/out-final"; S = "/home/dev/design-gen/car/app/out-swarm"; O = "/home/dev/design-gen/car/evidence"

def load(path, box=None, width=None):
    im = Image.open(path).convert("RGB")
    if box: im = im.crop(box)
    w = width or im.width // 2
    return im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)

def side(out, *ims):
    sheet = Image.new("RGB", (sum(i.width for i in ims) + 16 * (len(ims) - 1), max(i.height for i in ims)), "#808080")
    x = 0
    for im in ims:
        sheet.paste(im, (x, 0)); x += im.width + 16
    sheet.save(f"{O}/{out}", optimize=True)

def one(out, path, box=None, width=None):
    load(path, box, width).save(f"{O}/{out}", optimize=True)

for t in ("light", "dark"):
    # Left: the approved picture. Right: the running app (local build with the swarm switch on), the rows from the first proposal approval on.
    side(f"pending-approved-and-app-{t}.png", load(f"{A}/pending-{t}.png"), load(f"{S}/pending-{t}.png", (0, 2880, 2880, 4600)))
    one(f"pending-{t}.png", f"{F}/pending-{t}.png")
    one(f"pending-phone-{t}.png", f"{F}/pending-phone-{t}.png")
    side(f"agents-approved-and-app-{t}.png", load(f"{A}/agents-{t}.png"), load(f"{F}/agents-{t}.png"))
    one(f"settings-{t}.png", f"{F}/settings-{t}.png")
    one(f"comments-{t}.png", f"{F}/comments-mention-{t}.png", (1400, 0, 2880, 2400))
    one(f"setup-install-{t}.png", f"{F}/setup-install-{t}.png")
    one(f"setup-welcome-{t}.png", f"{F}/setup-welcome-{t}.png")
    one(f"notifications-{t}.png", f"{F}/notifications-{t}.png", (0, 0, 1400, 2600))
    one(f"notifications-swarm-{t}.png", f"{S}/notifications-{t}.png", (0, 0, 1400, 2600))
    one(f"search-{t}.png", f"{F}/search-{t}.png")
    one(f"activity-{t}.png", f"{F}/activity-{t}.png")
    one(f"branches-{t}.png", f"{F}/branches-{t}.png")
one("setup-install-before-light.png", f"{F}/setup-old-light.png")
side("api-key-390-before-after-light-dark.png", load(f"{F}/key-old-light.png", (0, 0, 780, 1000), 390), load(f"{F}/key-created-light.png", (0, 0, 780, 1000), 390), load(f"{F}/key-created-dark.png", (0, 0, 780, 1000), 390))
