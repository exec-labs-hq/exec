#!/usr/bin/env bash
# Points this clone (and all of its worktrees) at the tracked hooks in .githooks.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath .githooks
chmod +x .githooks/pre-commit .githooks/pre-push
echo "Git hooks installed: core.hooksPath=$(git config core.hooksPath)"
