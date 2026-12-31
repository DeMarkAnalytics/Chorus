#!/usr/bin/env bash
# The same certutil calls as trustCA() in cli/design-tab/browser.mjs, then headless Chrome with that HOME.
set -u
W=/tmp/opguide-7d92/work; cd "$W"
p() { python3 -I -c "import json,sys;print(json.load(open('$W/ports.json'))[sys.argv[1]])" "$1"; }
cat ca3.pem ca2.pem > both-cas-chorus-first.pem
try() { # $1 label, $2 CA file
  local label="$1" ca="$2" home db pair id name out
  home=$(mktemp -d "$W/chrome-home-XXXXXX"); db="$home/.local/share/pki/nssdb"; mkdir -p "$db"; ln -s "$home/.local/share/pki" "$home/.pki"
  certutil -d "sql:$db" -N --empty-password
  certutil -d "sql:$db" -A -n design-tab -t C,, -i "$ca"
  echo "== Chrome $(google-chrome --version | grep -o '[0-9.]*' | head -1), --ca-file = $label ($(grep -c 'BEGIN CERT' "$ca") certificate(s) in the file, $(certutil -d "sql:$db" -L | grep -c 'C,,') in Chrome's store)"
  for pair in "s3 chorus-ca3" "s2 openpencil-ca2"; do
    id=${pair%% *}; name=${pair#* }
    out=$(HOME="$home" LANG=en_US.UTF-8 timeout 60 google-chrome --headless --no-sandbox --disable-gpu --user-data-dir="$home/chrome" --dump-dom "https://127.0.0.1:$(p $id)/" 2>/dev/null)
    if echo "$out" | grep -q "reached $name"; then echo "  $name: reached"; else echo "  $name: NOT reached ($(echo "$out" | grep -o 'ERR_[A-Z_]*' | head -1))"; fi
  done
}
try "OpenPencil CA only" "$W/ca2.pem"
try "combined file, OpenPencil CA first (the order of the guide)" "$W/both-cas.pem"
try "combined file, Chorus CA first" "$W/both-cas-chorus-first.pem"
