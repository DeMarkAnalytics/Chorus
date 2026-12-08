#!/usr/bin/env python3
"""Verify an append-only Schedules design update against a Git revision."""

import argparse
from collections import Counter
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess


DESIGN = "docs/design.pen"
NODE_FIELDS = {
    "frame": {"width", "height", "children"},
    "text": {"content", "fontFamily", "fontSize", "fill"},
    "icon": {"icon", "library", "width", "height"},
    "rectangle": {"width", "height", "fill"},
    "ellipse": {"width", "height", "fill"},
}
SCREEN_NAMES = (
    "Chorus - Schedules",
    "Modal - Create Schedule",
    "Modal - Edit Schedule",
    "Drawer - Schedule Run History",
    "Nav - Schedules",
)


def require(condition, message):
    if not condition:
        raise SystemExit(f"FAIL: {message}")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def reject_constant(token):
    raise SystemExit(f"FAIL: nonstandard JSON constant {token}")


def parse_json(content):
    return json.loads(content, object_pairs_hook=unique_object, parse_constant=reject_constant)


def finite(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


def walk(nodes):
    for node in nodes:
        yield node
        yield from walk(node.get("children", []))


def number(value):
    return value if isinstance(value, (int, float)) else 0


def height(node):
    if isinstance(node.get("height"), (int, float)) and node["height"] > 0:
        return node["height"]
    children = node.get("children", [])
    child_extents = [max(0, number(child.get("y"))) + height(child) for child in children]
    padding = node.get("padding", 0)
    padding_total = sum(map(number, padding)) if isinstance(padding, list) else 2 * number(padding)
    gaps = max(0, len(children) - 1) * number(node.get("gap"))
    # Sum even horizontally arranged children to bound fit-content heights conservatively.
    lines = str(node.get("content", "")).count("\n") + 1
    text_height = lines * number(node.get("fontSize", 16)) * 2 if node["type"] in {"text", "note"} else 0
    return max(text_height, sum(child_extents) + padding_total + gaps)


def overlap(left, right):
    return (
        left["x"] < right["x"] + right["width"]
        and right["x"] < left["x"] + left["width"]
        and left["y"] < right["y"] + right["height"]
        and right["y"] < left["y"] + left["height"]
    )


def verify(base_bytes, design_bytes):
    base = parse_json(base_bytes)
    design = parse_json(design_bytes)
    print(f"JSON parses (schema {design['version']}).")
    old_frames = base["children"]
    added_frames = design["children"][len(old_frames):]

    # Locate the closing bracket of the root children array in the checked-in format.
    # Removing just the new array entries must reproduce the entire old file exactly.
    boundary = b'\n  ],\n  "themes":'
    require(base_bytes.count(boundary) == design_bytes.count(boundary) == 1,
            "could not identify the root children array boundary")
    start = base_bytes.index(boundary)
    end = design_bytes.index(boundary)
    require(end > start and design_bytes[start:start+1] == b",",
            "new frames must be appended to the root children array")
    require(design_bytes[:start] + design_bytes[end:] == base_bytes,
            "bytes outside the appended frames changed")
    require(design["fileToken"] == base["fileToken"], "fileToken changed")
    require(design == {**base, "children": old_frames + added_frames},
            "parsed design differs outside the appended frames")
    old_count = sum(1 for _ in walk(old_frames))
    print(f"All {len(old_frames)} original roots and {old_count:,} original nodes are byte-identical.")
    print("fileToken and all other document metadata are byte-identical.")

    ids = Counter()
    for node in walk(design["children"]):
        identifier = node.get("id")
        require(isinstance(identifier, str) and identifier and "/" not in identifier,
                f"invalid design node ID {identifier!r}")
        ids[identifier] += 1
    require(ids and all(count == 1 for count in ids.values()), "duplicate node ID")
    print(f"All {len(ids):,} node IDs are unique.")

    expected = {(name, mode) for name in SCREEN_NAMES for mode in ("Light", "Dark")}
    actual = {(node["name"].rsplit(" — ", 1)[0], node.get("theme", {}).get("Mode")) for node in added_frames}
    require(actual == expected and len(added_frames) == len(expected), "unexpected screen or theme coverage")
    for node in added_frames:
        require(node["type"] == "frame" and node.get("children"),
                "every new screen must be a frame with editable children")
        require(all(finite(node.get(key)) for key in ("x", "y", "width", "height"))
                and node["width"] > 0 and node["height"] > 0,
                f"every new screen must have finite coordinates and positive dimensions ({node['name']})")
    for node in walk(added_frames):
        fields = NODE_FIELDS.get(node["type"])
        require(fields is not None and fields <= node.keys(), f"unsupported or incomplete design node {node['id']}")

    existing_bottom = max(node["y"] + height(node) for node in old_frames)
    new_top = min(node["y"] for node in added_frames)
    require(existing_bottom < new_top, "new frames are not below the existing canvas content")
    require(not any(overlap(a, b) for a, b in combinations(added_frames, 2)), "new frames overlap one another")
    print(f"All {len(added_frames)} new frames are disjoint and below the original roots "
          f"(original bottom ≤ {existing_bottom:g}, first new top {new_top:g}).")
    print("Light and Dark each include the dashboard, create and edit dialogs, run history, and navigation.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_ref", help="Git revision containing the design before the Schedules update")
    parser.add_argument("--design", default=DESIGN, type=Path, help="Updated design file")
    args = parser.parse_args()
    base_bytes = subprocess.check_output(["git", "show", f"{args.base_ref}:{DESIGN}"])
    verify(base_bytes, args.design.read_bytes())


if __name__ == "__main__":
    main()
