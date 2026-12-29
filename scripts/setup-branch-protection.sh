#!/usr/bin/env bash
# Thin delegation wrapper (Story-S6 AC-S6-1 / §6.3); canonical implementation lives in ../lib/packs/loopx-workflow/tools/setup-branch-protection.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/../lib/packs/loopx-workflow/tools/setup-branch-protection.sh" "$@"
