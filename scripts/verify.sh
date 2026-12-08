#!/usr/bin/env bash
# Four local gates with one cross-platform locale normalization.
# macOS ships no C.UTF-8 locale; perl-based helpers panic if the host exports it.
set -euo pipefail
if [[ "$(uname -s)" == "Darwin" && "${LC_ALL:-}" == "C.UTF-8" ]]; then
    export LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 LC_CTYPE=en_US.UTF-8
fi
npm run typecheck
npm run lint
npm run build
npm run test
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$SCRIPT_DIR/../lib/workflows/gate-cache.js" write-passed "$SCRIPT_DIR/.." || true
