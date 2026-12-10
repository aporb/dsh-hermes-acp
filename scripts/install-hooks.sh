#!/usr/bin/env bash
# Install the repository hooks for this clone. Run once per clone.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
git -C "$root" config core.hooksPath .githooks
chmod +x "$root/.githooks/pre-push"
echo "hooks installed: core.hooksPath=.githooks (pre-push runs scripts/gate.sh)"
