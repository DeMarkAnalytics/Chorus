#!/bin/bash
# Frame rates at ratio 3 (no limit on the wait for a quiet host), then the time until sharp, then tablet memory at ratio 2.
cd /home/dev/design-gen/ptouch
FPS_GATE_WAIT_S=7000 node fps.mjs final3 3 tablet@3,phone@3 > out/fps-final3.log 2>&1
echo "fps exit $?" >> out/chain.log
quiet() { while awk '{exit !($1 > 5.5)}' /proc/loadavg; do sleep 10; done; }
for s in phone@3 tablet@2 tablet@3; do quiet; node sharp.mjs $s 3 > out/sharp-${s/@/-}.log 2>&1; echo "sharp $s exit $? load $(cut -d' ' -f1 /proc/loadavg)" >> out/chain.log; done
node memdrag.mjs tablet 2 > out/memdrag-tablet2.log 2>&1; echo "memdrag exit $?" >> out/chain.log
