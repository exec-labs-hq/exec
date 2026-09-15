---
description: Audit modified files against the <300 line modularity contract
---

Audit all recently modified source files to verify compliance with the repository line-budget standard:

- `< 300 lines`: Healthy baseline.
- `300–500 lines`: Review for decomposition.
- `500–1,000 lines`: Strong refactoring signal.
- `1,000+ lines`: Monolith blocker.

Run:
```bash
git diff --name-only HEAD | grep -E '\.(ts|tsx|rs|go)$' | while read file; do
  if [ -f "$file" ]; then
    lines=$(wc -l < "$file" | tr -d ' ')
    echo "$lines lines: $file"
  fi
done
```

If any modified file exceeds 500 lines, extract custom hooks, subcomponents, or helper functions before merging.
