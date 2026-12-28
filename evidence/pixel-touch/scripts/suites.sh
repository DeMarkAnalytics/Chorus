#!/bin/bash
# All browser check sets on the build that port 8764 serves, one after the other. Logs in out/final/.
cd /home/dev/design-gen/ptouch
mkdir -p out/final
# Not next to the break checks: they load the host.
while pgrep -f mutate-pixel-touch.py > /dev/null; do sleep 10; done
for s in phone sideways tabletFull tabletNormal low; do node checks.mjs $s > out/final/checks-$s.log 2>&1; echo "checks $s exit $? $(tail -n 1 out/final/checks-$s.log)" >> out/final/chain.log; done
node webkit.mjs > out/final/webkit.log 2>&1; echo "webkit exit $? $(tail -n 1 out/final/webkit.log)" >> out/final/chain.log
node flat.mjs > out/final/flat.log 2>&1; echo "flat exit $? $(tail -n 1 out/final/flat.log)" >> out/final/chain.log
for e in chromium firefox; do for z in normal full; do node mouse.mjs $e $z > out/final/mouse-$e-$z.log 2>&1; echo "mouse $e $z exit $? $(tail -n 1 out/final/mouse-$e-$z.log)" >> out/final/chain.log; done; done
