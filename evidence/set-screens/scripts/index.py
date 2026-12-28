# Writes the index page of the evidence folder: every picture, under the state it shows.
import os
E = "/home/dev/design-gen/sets/evidence"
screens = sorted(os.listdir(E + "/screens"))
def img(path, width=None): return f'<img src="{path}"' + (f' width="{width}"' if width else "") + ">"
def pair(stem, width=380):
    return " ".join(img(f"screens/{stem}-{t}.png", width) for t in ("light", "dark") if f"{stem}-{t}.png" in screens)
out = ["# Sets on the idea's page, the task panel and the Kanban: screenshots", "",
"Taken from a local production build of the branch with invented data (project \"Tasks app\"). Not for merge.",
"`scripts/` holds what made them: `seed.mjs` and `seed2.mjs` (data), `shots.mjs` (browser steps), `compare.py` (side-by-side sheets), `index.py` (this page).", "",
"## Side by side with the approved pictures", "", "Left: approved picture. Right: built screen.", ""]
for name in sorted(os.listdir(E + "/compare")):
    out += [f"### {name[:-4]}", "", img(f"compare/{name}", 900), ""]
SECTIONS = [
 ("Idea's page", [("Waiting sets, whole panel", "idea-waiting-panel"), ("Waiting sets", "idea-waiting"), ("A set that can start", "idea-can-start"), ("A set that a person let start", "idea-allowed"),
   ("Finished sets, the third in progress", "idea-finished"), ("Closed PR, branch without a PR, status read from GitHub", "idea-closed-pr"), ("Branch without a PR", "idea-branch-without-pr"),
   ("A person who can only view: no button", "idea-view-only"), ("Phone", "idea-waiting-mobile"), ("Idea without sets: no section, card text unchanged", "idea-no-sets"), ("Keyboard focus on the button", "idea-button-focus")]),
 ("Dialog \"Let this set start\"", [("Open", "dialog"), ("Reason missing", "dialog-reason-missing"), ("Filled", "dialog-filled"), ("Phone", "dialog-mobile"), ("Afterwards: who allowed it and why", "idea-after-allowing")]),
 ("Task panel", [("Whole panel", "task-waiting-panel"), ("Set section, waiting", "task-waiting"), ("Menu, opened with the keyboard", "task-menu"), ("Move refused", "task-refused"), ("Moved", "task-moved"),
   ("Toast after the move", "task-moved-toast"), ("Started task: no move", "task-started"), ("A person who can only view", "task-view-only"), ("Phone", "task-waiting-mobile"), ("Start button refused", "task-start-refused")]),
 ("Kanban", [("Move refused", "kanban-refused"), ("The board behind the dialog", "kanban-refused-page"), ("Set and other open dependencies", "kanban-both"), ("Phone", "kanban-refused-mobile")]),
 ("The page updates by itself (one page load, changes through the REST routes)", [("0. Start", "live-0-start"), ("1. The last task of set 1 is finished", "live-1-task-done"), ("2. Its PR is closed without merging", "live-2-pr-closed"), ("3. The PR is merged: set 2 can start", "live-3-can-start")]),
 ("From the notification to the idea", [("Closed PR: the row in the popup", "path-pr-closed-popup"), ("Closed PR: where the click lands", "path-pr-closed-landing"), ("Can start: the row in the popup", "path-can-start-popup"), ("Can start: where the click lands", "path-can-start-landing")]),
 ("From the toast, while the idea is already open", [("The toast", "open-1-toast"), ("After \"View\": Overview with the sets in view", "open-1-after-view"),
   ("A second toast, with Overview open at its top", "open-2-toast"), ("After \"View\": the sets in view", "open-2-after-view")]),
]
for locale, label in (("zh", "Chinese"), ("ja", "Japanese"), ("ko", "Korean")):
    SECTIONS.append((label, [("Idea, waiting", f"{locale}-idea-waiting"), ("Idea, can start", f"{locale}-idea-can-start"), ("Idea, allowed", f"{locale}-idea-allowed"), ("Idea, closed PR", f"{locale}-idea-closed-pr"),
      ("Idea, finished", f"{locale}-idea-finished"), ("Dialog, reason missing", f"{locale}-dialog-reason-missing"), ("Task panel", f"{locale}-task-waiting"), ("Task menu", f"{locale}-task-menu"),
      ("Task, move refused", f"{locale}-task-refused"), ("Kanban, move refused", f"{locale}-kanban-refused")]))
used = set()
for title, items in SECTIONS:
    out += [f"## {title}", ""]
    for caption, stem in items:
        got = [n for n in screens if n in (f"{stem}-light.png", f"{stem}-dark.png")]
        if not got: print("no picture for", stem); continue
        used.update(got)
        out += [f"**{caption}**", "", pair(stem), ""]
left = [n for n in screens if n not in used]
assert not left, left
open(E + "/README.md", "w").write("\n".join(out))
print(len(used), "pictures in the index")
