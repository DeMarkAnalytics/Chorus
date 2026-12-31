# Checks every link of one Markdown file: relative files, heading anchors (GitHub slugs), external URLs.
import re, sys, os, subprocess
path = sys.argv[1]; root = os.path.dirname(os.path.abspath(path))
text = open(path, encoding="utf-8").read()
def slugs(md):
    out = {}; res = set(); fence = False
    for line in md.splitlines():
        if line.startswith("```"): fence = not fence; continue
        m = re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", line)
        if fence or not m: continue
        t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", m.group(2))
        t = re.sub(r"[`*_]", "", t).strip().lower()
        s = re.sub(r"[^\w\- ]", "", t, flags=re.UNICODE).replace(" ", "-")
        n = out.get(s, 0); out[s] = n + 1
        res.add(s if n == 0 else f"{s}-{n}")
    return res
bad = 0; rel = 0; ext = 0; anchors = 0
for m in re.finditer(r"\[[^\]]*\]\(([^)\s]+)\)", text):
    url = m.group(1)
    if url.startswith("http"):
        ext += 1
        code = subprocess.run(["curl", "-sS", "-o", "/dev/null", "-L", "--max-time", "30", "-A", "Mozilla/5.0 (link check)", "-w", "%{http_code}", url.split("#")[0]], capture_output=True, text=True).stdout
        ok = code == "200"
        print(("OK  " if ok else "BAD ") + code, url); bad += not ok
        continue
    file, _, frag = url.partition("#")
    target = os.path.normpath(os.path.join(root, file)) if file else os.path.abspath(path)
    rel += 1
    if not os.path.exists(target): print("BAD  missing file", url); bad += 1; continue
    if frag:
        anchors += 1
        if frag not in slugs(open(target, encoding="utf-8").read()): print("BAD  missing anchor", url); bad += 1; continue
    print("OK  ", url)
print(f"\n{rel} relative links ({anchors} with an anchor), {ext} external links, {bad} broken")
sys.exit(1 if bad else 0)
