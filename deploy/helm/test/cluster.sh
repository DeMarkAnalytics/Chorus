#!/usr/bin/env bash
set +x
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec python3 -B "$test_dir/upgrade-and-retention.py" "$@"
