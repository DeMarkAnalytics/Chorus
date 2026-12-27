#!/bin/bash
# The four walk proofs in turn. Between two of them it waits while out/final/PAUSE exists, so a timed run can go first.
cd /home/dev/design-gen/pzp/h && export PZP_BASE=http://localhost:8763
run() { local name=$1; shift
  [ -s out/final/$name.log ] && grep -q "^exit 0" out/final/$name.log && return
  while [ -e out/final/PAUSE ]; do sleep 5; done
  echo "== $name start $(date -u +%H:%M:%S) load $(cut -d' ' -f1 /proc/loadavg)" >> out/final/proofs.log
  ( "$@" > out/final/$name.log 2>&1; echo "exit $?" >> out/final/$name.log )
  echo "== $name $(tail -1 out/final/$name.log) $(date -u +%H:%M:%S)" >> out/final/proofs.log; }
run walk-clips-desks timeout 3400 node walkproof.mjs 1,2 Basil
WALK_AT=0.1,0.43 WALK_AWAY=working WALK_MODE=flat PROOF_TAG=-whiteboard run walk-flat-whiteboard timeout 3400 node walkproof.mjs 1,2 Vesper
WALK_AT=0.1,0.43 WALK_AWAY=working WALK_MODE=jump PROOF_TAG=-whiteboard run walk-jump-whiteboard timeout 3400 node walkproof.mjs 1,2 Vesper
WALK_AT=0.1,0.43 WALK_AWAY=working WALK_MODE=clips PROOF_TAG=-whiteboard run walk-clips-whiteboard timeout 3400 node walkproof.mjs 1,2 Vesper
echo "== chain done $(date -u +%H:%M:%S)" >> out/final/proofs.log
