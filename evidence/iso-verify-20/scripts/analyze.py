#!/usr/bin/env python3
"""Analyse out/probe-<dpr>x.json: clips drawn, clip animation, walker facing vs travel, name tags."""
import json, math, sys
from collections import Counter, defaultdict

d = json.load(open(sys.argv[1] if len(sys.argv) > 1 else "out/probe-1x.json"))
sheet = d["sheet"]
cell = {}
for clip, c in sheet["clips"].items():
    for view, frames in c["frames"].items():
        cell[tuple(frames[0])] = (clip, view)
strip = {int(k): cell.get((v["sx"], v["sy"])) for k, v in d["strips"].items()}
assert all(strip.values()), "unmapped strip"
HEAD_M = {"walk": 1.78, "idle-wait": 1.72, "type": 1.45, "read": 1.45, "write": 1.78, "play": 1.72}
FLIP = {"SE": "sw", "E": "w", "NE": "nw"}
OCT = ["se", "s", "sw", "w", "nw", "n", "ne", "e"]  # index = round(atan2(dgy, dgx) / 45deg); +gx is down-right on screen

def facing(ch):
    clip, view = strip[ch["strip"]]
    return FLIP[view] if ch["flip"] else view.lower()

def travel(dx, dy):
    # Unproject a screen step onto the floor: dx ~ (dgx - dgy) * 2, dy ~ (dgx + dgy).
    diff, s = dx / 2, dy
    dgx, dgy = (s + diff) / 2, (s - diff) / 2
    return OCT[round(math.atan2(dgy, dgx) / (math.pi / 4)) % 8]

frames = d["frames"]
static = [f for f in frames if f["t"] < d["tWalk"]]
out = {"frames": len(frames), "staticFrames": len(static), "canvasCss": d["canvas"]}

# --- static scene: clips and animation
f0 = static[0]
out["static"] = {
    "characters": len(f0["chars"]),
    "clips": dict(Counter(strip[c["strip"]][0] for c in f0["chars"])),
    "views": dict(Counter(facing(c) for c in f0["chars"])),
    "props": f0["props"], "placeholderDraws": f0["placeholders"], "tags": len(f0["tags"]), "zoneLabels": len(f0["pills"]),
    "standingHeightCssPx": round(1.75 * 155.88 * f0["chars"][0]["dw"] / sheet["frameSize"]["w"], 1),
    "cellScale": round(f0["chars"][0]["dw"] / sheet["frameSize"]["w"], 3),
}
seen = defaultdict(set)
for f in static:
    for c in f["chars"]:
        seen[(round(c["x"]), round(c["y"]))].add(round(c["srcX"] / c["cellW"]))
out["static"]["agentsWhoseFrameChanged"] = sum(1 for v in seen.values() if len(v) > 1)
out["static"]["framesSeenPerAgent"] = sorted(len(v) for v in seen.values())

# --- name tags (static frame, and worst case over all frames)
def inter(a, b):
    w = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
    h = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
    return max(0, w) * max(0, h) if w > 0 and h > 0 else 0

def tag_report(f):
    tags, W, H = f["tags"], d["canvas"]["width"], d["canvas"]["height"]
    pairs = [(i, j, inter(tags[i], tags[j])) for i in range(len(tags)) for j in range(i + 1, len(tags))]
    covered = [max((inter(tags[i], tags[j]) for j in range(i + 1, len(tags))), default=0) / (tags[i]["w"] * tags[i]["h"]) for i in range(len(tags))]
    bodies = []
    for c in f["chars"]:
        clip = strip[c["strip"]][0]
        s = c["dw"] / sheet["frameSize"]["w"]
        hw, hh = 0.12 * c["dw"], HEAD_M[clip] * 155.88 * s
        bodies.append({"x": c["x"] - hw, "y": c["y"] - hh, "w": 2 * hw, "h": hh, "clip": clip})
    body_cover = []
    for b in bodies:
        own_top = b["y"]
        # A tag sitting above this body's own head does not overlap its box, so any overlap is another agent's tag.
        cov = max((inter(b, t) for t in tags), default=0) / (b["w"] * b["h"])
        body_cover.append(round(cov, 2))
    return {
        "tags": len(tags),
        "tagHeightCssPx": round(tags[0]["h"], 1) if tags else None,
        "tagPairsOverlapping": sum(1 for *_, a in pairs if a > 0.5),
        "maxTagCoveredByLaterTag": round(max(covered, default=0), 2),
        "tagsOutsideCanvas": sum(1 for t in tags if t["x"] < 0 or t["y"] < 0 or t["x"] + t["w"] > W or t["y"] + t["h"] > H),
        "tagsUnderZoneLabel": sum(1 for t in tags for p in f["pills"] if inter(t, p) > 0.5),
        "propsDrawnAfterTags": f["propsAfterTags"],
        "bodiesCoveredOver25pctByATag": sum(1 for v in body_cover if v > 0.25),
        "bodyCover": sorted(body_cover, reverse=True)[:5],
    }
out["tagsStatic"] = tag_report(f0)
allr = [tag_report(f) for f in frames]
out["tagsAllFrames"] = {
    "frames": len(allr),
    "minTags": min(r["tags"] for r in allr), "maxTags": max(r["tags"] for r in allr),
    "framesWithTagOverlap": sum(1 for r in allr if r["tagPairsOverlapping"]),
    "maxTagCoveredByLaterTag": max(r["maxTagCoveredByLaterTag"] for r in allr),
    "framesWithTagOutsideCanvas": sum(1 for r in allr if r["tagsOutsideCanvas"]),
    "framesWithTagUnderZoneLabel": sum(1 for r in allr if r["tagsUnderZoneLabel"]),
    "framesWithPropAfterTags": sum(1 for r in allr if r["propsDrawnAfterTags"]),
    "maxBodiesCoveredOver25pct": max(r["bodiesCoveredOver25pctByATag"] for r in allr),
}

# --- walkers: drawn facing vs direction of travel on screen
walk = [f for f in frames if f["t"] >= d["tWalk"]]
maxWalkers, samples, match, mismatch, turn = 0, 0, 0, 0, 0
byFacing = Counter()
bad = []
first = last = None
for prev, f in zip(walk, walk[1:]):
    ws = [c for c in f["chars"] if strip[c["strip"]][0] == "walk"]
    pw = [c for c in prev["chars"] if strip[c["strip"]][0] == "walk"]
    maxWalkers = max(maxWalkers, len(ws))
    if ws:
        first = first if first is not None else f["t"]
        last = f["t"]
    for c in ws:
        if not pw:
            continue
        p = min(pw, key=lambda q: (q["x"] - c["x"]) ** 2 + (q["y"] - c["y"]) ** 2)
        dx, dy = c["x"] - p["x"], c["y"] - p["y"]
        dist = math.hypot(dx, dy)
        if dist < 1.0 or dist > 40:
            continue
        samples += 1
        want, got, was = travel(dx, dy), facing(c), facing(p)
        byFacing[got] += 1
        if got == want:
            match += 1
        elif was == want or was != got:
            turn += 1  # the step straddles a corner: the earlier frame faced the old leg
        else:
            mismatch += 1
            bad.append({"t": round(f["t"] - d["tWalk"]), "drawn": got, "travel": want, "dx": round(dx, 1), "dy": round(dy, 1)})
out["walking"] = {
    "maxWalkersInAFrame": maxWalkers,
    "walkSeconds": round((last - first) / 1000, 1) if first else 0,
    "samples": samples, "facingMatchesTravel": match, "atACornerTurn": turn, "mismatch": mismatch,
    "facingsDrawn": dict(byFacing), "mismatches": bad[:10],
    "clipsWhileWalking": dict(Counter(strip[c["strip"]][0] for c in walk[len(walk) // 3]["chars"])),
}
print(json.dumps(out, indent=1))
json.dump(out, open((sys.argv[1] if len(sys.argv) > 1 else "out/probe-1x.json").replace(".json", "-summary.json"), "w"), indent=1)
