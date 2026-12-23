#!/usr/bin/env python3
"""Add the Pixel View window-size frames to docs/design.pen (task c7d190e5).

Normal size, full size, the full size details panel and the phone layouts, light and dark. Positions are the element
boxes measured in a production build (dump.json, from pvfs-harness/dump.mjs); the scene is one capture of the real
canvas with a transparent background. Frames are spliced in after isowsDS00 so git shows only added lines, and each
new top-level node gets an entry in scripts/design/frame-map.json.
usage: gen.py <worktree>
"""
import json
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).parent
WT = Path(sys.argv[1])
PEN = WT / "docs/design.pen"
MAP = WT / "scripts/design/frame-map.json"
IMG = "images/pixel-workspace-iso-scene-20-agents.png"
# Phone captures: name tags keep their size on a small scene, so the desktop capture scaled down would be wrong.
# Both have Juno selected, so the ring is in the image.
IMG_PHONE = "images/pixel-workspace-iso-scene-20-agents-phone.png"
IMG_PHONE_WIDE = "images/pixel-workspace-iso-scene-20-agents-phone-landscape.png"
D = json.loads((HERE / "dump.json").read_text())

FONT = "IBM Plex Sans"
FG = "$chorus-foreground"
MUTED = "$chorus-muted-foreground"
# Surface colours: the globals.css token hexes (Light) and the computed hexes read back from the build (Dark),
# the same values the isows* frames use.
PAL = {
    "Light": {"bg": "#FAF8F4", "bg80": "#FAF8F4CC", "card": "#FFFFFF", "muted": "#F5F2EC", "border": "#E5E0D8",
              "input": "#E5E0D8", "outline": "#FAF8F4", "select": "#FAF8F4"},
    "Dark": {"bg": "#211E1C", "bg80": "#211E1CCC", "card": "#292623", "muted": "#37322F", "border": "#443F3B",
             "input": "#443F3B", "outline": "#2C2725", "select": "#2C2725"},
}
# The scene capture is 1392 x 774 px; the selection ring under Juno sits here in it.
SCENE_W, RING = 1392, {"x": 777, "y": 441, "w": 28, "h": 14}
LINK = "Wire the CI status check"

X0, DARK_DX = 2200, 1540
PHONE_X = X0 + 2 * DARK_DX
Y0 = 71000


class Ids:
    def __init__(self, prefix):
        self.prefix, self.n = prefix, 0

    def __call__(self):
        self.n += 1
        return f"{self.prefix}{self.n:03d}"


def build(mode, prefix):
    nid = Ids(prefix)
    P = PAL[mode]

    def text(content, size=14, fill=FG, weight="normal", name=None, **kw):
        n = {"type": "text", "id": nid(), "name": name or content[:40], "content": content,
             "fill": fill, "fontFamily": FONT, "fontSize": size, "fontWeight": weight}
        n.update(kw)
        return n

    def icon(name, size=16, fill=MUTED):
        return {"type": "icon", "id": nid(), "name": f"icon-{name}", "width": size, "height": size,
                "icon": name, "library": "lucide", "fill": fill}

    def frame(name, children, **kw):
        n = {"type": "frame", "id": nid(), "name": name}
        n.update(kw)
        n["children"] = children
        return n

    def rect(name, x, y, w, h, fill):
        return {"type": "rectangle", "id": nid(), "name": name, "x": x, "y": y, "width": w, "height": h, "fill": fill}

    def border(**kw):
        d = {"stroke": P["border"], "strokeWidth": 1, "strokeAlignment": "inner"}
        d.update(kw)
        return d

    def at(box, origin=None):
        ox, oy = (origin["x"], origin["y"]) if origin else (0, 0)
        return {"x": round(box["x"] - ox), "y": round(box["y"] - oy), "width": round(box["w"]), "height": round(box["h"])}

    def select_sm(value, name, box, placeholder=False):
        # SelectTrigger size="sm": h-8, px-3, border-input, chevron-down 16 muted
        return frame(name, [text(value, 14, MUTED if placeholder else FG, name="SelectValue"), icon("chevron-down", 16, MUTED)],
                     **at(box), cornerRadius=6, padding=[0, 12], gap=8, alignItems="center",
                     justifyContent="space_between", fill=P["select"], **border(stroke=P["input"]))

    def size_button(label, box):
        # Button variant="outline" size="sm": h-8 px-3 gap-1.5, icon 16
        return frame(f"Size button — '{label}' (Button outline sm; switches size, label says what it will do)",
                     [icon("minimize-2" if label == "Normal size" else "maximize-2", 16, FG),
                      text(label, 14, FG, "500", name="pixelCanvas.normalSize" if label == "Normal size" else "pixelCanvas.fullSize")],
                     **at(box), cornerRadius=6, padding=[0, 12], gap=6, alignItems="center", justifyContent="center",
                     fill=P["outline"], **border())

    def card(box, origin):
        # AgentDetails: section rounded-md border bg-card p-3 text-sm
        return frame("Agent activity (section, bg-card border p-3)", [
            frame("Name, state, source", [
                text("Juno", 14, FG, "500", name="Agent name"),
                frame("Badge secondary", [text("Waiting", 12, FG, "500", name="state.waiting")],
                      cornerRadius=999, padding=[2, 8], fill=P["muted"]),
                text("Agent-reported", 12, MUTED, name="source.reported"),
            ], gap=8, alignItems="center", height=22),
            text("Waiting on a machine", 14, MUTED, name="waitingOn.machine"),
            text("CI checks are still running.", 14, MUTED, name="Reported reason"),
            frame("Current work", [text("Current work", 14, MUTED, name="relatedWork"),
                                   text(LINK, 14, FG, "500", name="Link to the idea (closes the view)", underline=True)],
                  gap=4, alignItems="center"),
        ], **at(box, origin), layout="vertical", gap=4, padding=12, cornerRadius=6, fill=P["card"], **border())

    def scene(s, ring, panel, img=IMG):
        a = s["area"]
        k = s["drawn"]["w"] / SCENE_W
        kids = [
            frame("SceneCanvas — canvas render of 20 agents, fitted to the width and the height, centred", [],
                  **at(s["drawn"], a), fill={"type": "image", "enabled": True, "url": img, "mode": "fill"}),
        ]
        if ring:
            kids.append({"type": "ellipse", "id": nid(), "name": "Selection ring under Juno (drawn on the canvas)",
                         "x": round(s["drawn"]["x"] - a["x"] + RING["x"] * k), "y": round(s["drawn"]["y"] - a["y"] + RING["y"] * k),
                         "width": max(6, round(RING["w"] * k)), "height": max(3, round(RING["h"] * k)),
                         "stroke": "#FFD54A", "strokeWidth": 2 if k > 0.6 else 1, "strokeAlignment": "inner"})
        kids.append(frame("Agent count caption (bg-background/80)", [text("20 agents", 12, MUTED, name="agentCount")],
                          **at(s["caption"], a), cornerRadius=4, padding=[0, 8], alignItems="center", fill=P["bg80"]))
        if panel:
            p = s["panel"]
            side = p["w"] == 320
            pk = [rect("Panel border (border-s)" if side else "Panel border (border-t)", 0, 0, 1 if side else round(p["w"]),
                       round(p["h"]) if side else 1, P["border"]),
                  frame("Panel title (h2)", [text("Agent details", 14, FG, "500", name="pixelCanvas.details")],
                        **at(s["panelTitle"], p), alignItems="center"),
                  frame("Close details (Button ghost icon size-7; clears the selection)", [icon("x", 16, FG)],
                        **at(s["panelClose"], p), cornerRadius=6, justifyContent="center", alignItems="center"),
                  rect("Panel header rule (border-b)", round(s["panelHeader"]["x"] - p["x"]),
                       round(s["panelHeader"]["y"] - p["y"] + s["panelHeader"]["h"] - 1), round(s["panelHeader"]["w"]), 1, P["border"]),
                  card(s["sections"][0]["box"], p)]
            kids.append(frame(
                "Details panel — over the right side of the scene (sm:w-80); its list scrolls by itself" if side else
                "Details panel — along the bottom under 640 px wide (max-h 45dvh); its list scrolls by itself",
                pk, **at(p, a), layout="none", clip=True, fill=P["bg"],
                effect={"type": "shadow", "shadowType": "outer", "color": "#0000001F", "offset": {"x": 0, "y": 10}, "blur": 24}))
        return frame("Scene area (relative, rounded-lg border, overflow-hidden)", kids, **at(a), layout="none", clip=True,
                     cornerRadius=8, **border())

    def window(fid, name, x, y, s, height=None, details_below=False, ring=False, panel=False, floating=True, img=IMG):
        w = s["window"]
        kids = [
            frame("Close (DialogClose X, moved to top-6 to sit on the header row)", [icon("x", 16, FG)], **at(s["close"])),
            frame("DialogTitle", [text("All projects — Workspace", 14, FG, "600", name="title")], **at(s["title"]),
                  alignItems="center"),
            select_sm("All projects", "Scope Select (aria-label Workspace scope)", s["scope"]),
        ]
        if s["sizeButton"]:
            kids.append(size_button(s["sizeText"], s["sizeButton"]))
        kids.append(scene(s, ring, panel, img))
        kids.append(select_sm(s["inspectText"], "Inspect agent Select — in the header at full size, under the scene at normal size",
                              s["inspect"], placeholder=s["inspectText"] == "Inspect agent"))
        if details_below:
            kids.append(card(s["sections"][0]["box"], None))
        n = {"type": "frame", "id": fid, "name": name, "x": x, "y": y, "width": round(w["w"]),
             "height": height or round(w["h"]), "layout": "none", "clip": True, "fill": P["bg"], "theme": {"Mode": mode}}
        if floating:
            n.update(cornerRadius=10, **border(),
                     effect={"type": "shadow", "shadowType": "outer", "color": "#0000001F", "offset": {"x": 0, "y": 10}, "blur": 24})
        n["children"] = kids
        return n

    x = X0 + (DARK_DX if mode == "Dark" else 0)
    px = PHONE_X + (490 if mode == "Dark" else 0)
    lx = PHONE_X + 1080
    ly = Y0 + 300 + (490 if mode == "Dark" else 0)
    nd = D["normalDetails"]
    return [
        window(f"{prefix}N00", f"Dialog - Pixel Workspace normal size (window in a 1440 × 900 browser) — {mode}", x, Y0 + 300, D["normal"]),
        window(f"{prefix}ND0", f"Dialog - Pixel Workspace normal size, agent details below the scene (content; the window scrolls) — {mode}",
               x, Y0 + 1210, nd, height=round(nd["window"]["scrollH"]) + 2, details_below=True, ring=True),
        window(f"{prefix}F00", f"Dialog - Pixel Workspace full size (1440 × 900 browser) — {mode}", x, Y0 + 2252, D["full"], floating=False),
        window(f"{prefix}FD0", f"Dialog - Pixel Workspace full size, details panel over the scene — {mode}", x, Y0 + 3252,
               D["fullDetails"], ring=True, panel=True, floating=False),
        window(f"{prefix}P00", f"Mobile - Pixel Workspace (390 × 844), details panel along the bottom — {mode}", px, Y0 + 300,
               D["phoneDetails"], panel=True, floating=False, img=IMG_PHONE),
        window(f"{prefix}PW0", f"Mobile - Pixel Workspace landscape (844 × 390), details panel on the right — {mode}", lx, ly,
               D["phoneWideDetails"], panel=True, floating=False, img=IMG_PHONE_WIDE),
    ]


NOTE = (
    "Pixel View — window fits the screen, full size toggle, details panel (task c7d190e5; "
    "src/components/pixel-canvas-widget.tsx, src/components/iso/scene-canvas.tsx, src/lib/iso/scene.ts). "
    "Replaces the fixed 896 px window drawn in isowsLI00/isowsDI00; the Flat 2D view, the fallback notice and the "
    "settings card in the other isows* frames are unchanged apart from the window around them.\n"
    "• Normal size: the window is 90% of the browser width up to 1400 px and at most 90% of its height, centred. "
    "pvfsLN00/pvfsDN00 show the window in a 1440 × 900 browser (1296 × 810).\n"
    "• Full size (pvfsLF00/pvfsDF00): the 'Full size' button in the header covers the whole browser page (no gap, no "
    "border, no rounded corners); the button then reads 'Normal size'. The choice is remembered in this browser (localStorage "
    "chorus-pixel-view-size) and the button works when storage is blocked. Switching keeps the scope, the selected "
    "agents and the agents' positions. Esc closes the view at both sizes and focus returns to the control that opened it.\n"
    "• Scene fit: the iso scene is as large as fits both the width and the height it has, centred, never cropped, and "
    "refits on a browser resize or a size switch. At normal size the scene's height does not count the details.\n"
    "• Details, normal size (pvfsLND0/pvfsDND0): below the scene, with no close button. The 'Inspect agent' list "
    "now has its own row and the details sit full width under it; before, they shared its row. The scene's height "
    "does not count the details, so the scene keeps its size when they open. The window grows up to 90% of the "
    "browser height, then scrolls just far enough to show them. In the drawn 1440 × 900 browser the window is already "
    "at that limit (810 px), so it only scrolls; the frame shows the whole content (942 px). The window reserves its "
    "scrollbar's space on both sides.\n"
    "• Details, full size (pvfsLFD0/pvfsDFD0): a panel over the right side of the scene, 320 px wide, with a title "
    "and a close button that clears the selection and moves focus to the 'Inspect agent' list. Every selected agent "
    "is listed in the one panel, which scrolls by itself. The scene does not resize or move. The 'Inspect agent' "
    "list moves into the header at full size.\n"
    "• Phones (pvfsLP00/pvfsDP00, pvfsLPW0/pvfsDPW0): a browser under 640 px wide or under 500 px tall always shows "
    "the view full, with no size button, and does not change the remembered size. Under 640 px wide the panel sits "
    "along the bottom (at most 45% of the screen height); at 640 px and wider it is on the right.\n"
    "• Scene art: captures of the real canvas from a production build with 20 seeded agents, with the canvas's "
    "transparent background, so each serves both themes: images/pixel-workspace-iso-scene-20-agents.png for the "
    "desktop frames, and -phone.png and -phone-landscape.png for the phone frames (name tags keep their size on a "
    "small scene, so they crowd as shown). The normal size frames reuse the desktop capture scaled down, so their "
    "name tags are drawn about 15% smaller than the app shows them. On the desktop frames the selection ring is drawn as a node on top of "
    "the image; on the real canvas the agent's feet cover part of the ring.\n"
    "• Positions are the element boxes measured in that build, in a browser whose scrollbars take 15 px (Windows, "
    "Linux): the normal window keeps that space on both sides, so its content starts 32 px in. With overlay "
    "scrollbars (macOS) no space is reserved, so by the CSS it starts 17 px in and the scene is 30 px wider; that case "
    "was not measured. Strings: messages/*.json "
    "pixelCanvas.fullSize, normalSize, details, closeDetails. Surface colours as in the isows* frames.\n"
    "• Not drawn, because only the window around them changed: the Flat 2D view at each size (its cards scroll inside "
    "the scene area, and reflow beside an open panel so none sits under it), the fallback notice and the refresh "
    "message (both stay as rows above and below the scene at both sizes), several selected agents (more cards in the "
    "same row or panel), an empty scope (no 'Inspect agent' list), the phone sizes with no agent selected (the same frames without the "
    "panel), and the 1280 × 720, 1920 × 1080 and 2560 × 1440 sizes (same layout; at 1920 and wider the normal window "
    "is 1400 px wide, and at 1920 × 1080 it grows from 882 to 972 px when details open)."
)


def main():
    raw = PEN.read_text(encoding="utf-8")
    doc = json.loads(raw)
    existing = set()

    def walk(n):
        if isinstance(n, dict):
            if "id" in n:
                existing.add(n["id"])
            for c in n.get("children", []) or []:
                walk(c)
    for c in doc["children"]:
        walk(c)

    note = {"type": "note", "id": "pvfsnote01", "x": X0, "y": Y0 - 60,
            "name": "NOTE Pixel View window sizes, full size toggle and details panel (task c7d190e5)",
            "width": 4400, "height": 0, "content": NOTE}
    new_nodes = [note] + build("Light", "pvfsL") + build("Dark", "pvfsD")
    new_ids = []

    def collect(x):
        new_ids.append(x["id"])
        for c in x.get("children", []) or []:
            collect(c)
    for n in new_nodes:
        collect(n)
    dup = [i for i in new_ids if i in existing] + [i for i in set(new_ids) if new_ids.count(i) > 1]
    if dup:
        sys.exit(f"duplicate ids: {sorted(set(dup))[:10]}")

    # Splice after the last existing Pixel View frame, so other branches that append at the end do not conflict.
    start = raw.index('\n      "id": "isowsDS00",')
    end = raw.index("\n    }", start) + len("\n    }")
    assert raw[end] == ",", "isowsDS00 is expected to have a following sibling"
    chunks = ["\n".join("    " + line for line in json.dumps(n, indent=2, ensure_ascii=False).split("\n")) for n in new_nodes]
    out = raw[:end] + ",\n" + ",\n".join(chunks) + raw[end:]
    json.loads(out)
    PEN.write_text(out, encoding="utf-8")

    mraw = MAP.read_text(encoding="utf-8")
    anchor = mraw.index('\n    "isowsDS00": {')
    mend = mraw.index("\n    }", anchor) + len("\n    }")
    assert mraw[mend] == ","
    entries = ",\n".join(
        f'    {json.dumps(n["id"])}: {{\n      "name": {json.dumps(n["name"], ensure_ascii=False)},\n      "area": "pixel-view",\n      "action": "move"\n    }}'
        for n in new_nodes)
    mout = mraw[:mend] + ",\n" + entries + mraw[mend:]
    json.loads(mout)
    MAP.write_text(mout, encoding="utf-8")

    shutil.copyfile(HERE / "img/full.png", WT / "docs" / IMG)
    shutil.copyfile(HERE / "img/phone.png", WT / "docs" / IMG_PHONE)
    shutil.copyfile(HERE / "img/phone-landscape.png", WT / "docs" / IMG_PHONE_WIDE)
    print(f"added {len(new_nodes)} top-level nodes, {len(new_ids)} ids; image {IMG}")
    for n in new_nodes:
        print(f'  {n["id"]:11} x={n["x"]:5} y={n["y"]:5} {n.get("width")}x{n.get("height")}  {n["name"]}')


if __name__ == "__main__":
    main()
