#!/usr/bin/env bash
# Idempotently applies the repository branch protection ruleset (.github/rulesets/protected-branches.json)
# and repository merge hygiene settings via the GitHub CLI.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

REPO="${1:-$(gh repo view --json nameWithOwner --jq '.nameWithOwner')}"
RULESET_FILE=".github/rulesets/protected-branches.json"
RULESET_NAME="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name)' "$RULESET_FILE")"

echo "Configuring repository merge settings on ${REPO}..."
gh api -X PATCH "repos/${REPO}" \
  -F allow_squash_merge=true \
  -F allow_rebase_merge=true \
  -F allow_merge_commit=false \
  -F delete_branch_on_merge=true \
  --silent

echo "Applying branch ruleset '${RULESET_NAME}' to ${REPO}..."
EXISTING_ID="$(gh api "repos/${REPO}/rulesets" --jq ".[] | select(.name == \"${RULESET_NAME}\") | .id" 2>/dev/null || true)"

if [[ -n "${EXISTING_ID}" ]]; then
  gh api -X PUT "repos/${REPO}/rulesets/${EXISTING_ID}" --input "${RULESET_FILE}" >/dev/null
  echo "Updated existing ruleset '${RULESET_NAME}' (id=${EXISTING_ID}) on ${REPO}."
else
  CREATED_ID="$(gh api -X POST "repos/${REPO}/rulesets" --input "${RULESET_FILE}" --jq '.id')"
  echo "Created ruleset '${RULESET_NAME}' (id=${CREATED_ID}) on ${REPO}."
fi
