#!/usr/bin/env bash
# Copies the CanvasKit WASM, bundled fonts and docs/design.pen into public/ for the OpenPencil spike page.
set -euo pipefail
cd "$(dirname "$0")/.."
core=node_modules/@open-pencil/core
ck=$(ls -d node_modules/.pnpm/@open-pencil+canvaskit@*/node_modules/@open-pencil/canvaskit/dist | head -1)
mkdir -p public/openpencil-spike
cp "$ck/canvaskit.wasm" public/openpencil-spike/canvaskit.wasm
cp docs/design.pen public/openpencil-spike/design.pen
cp "$core"/assets/*.ttf "$core"/assets/*.woff2 public/
