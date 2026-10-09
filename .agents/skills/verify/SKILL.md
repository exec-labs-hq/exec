---
name: verify
description: Execute the universal verification sequence across Rust engines, Core TS, Desktop UI, and Go API.
---

# Skill: Master Verification

Use before marking any task complete or delivering code changes.
Follow [`fast-test-case-verify`](../fast-test-case-verify/SKILL.md): this is the only full-verification path.

```bash
bash scripts/agents/agent-verify                              # all gates, parallel
bash scripts/agents/agent-verify --only desktop-ui,core-test  # one subsystem while iterating
bash scripts/agents/agent-verify --with-build                 # + desktop release bundle check
```

Do not run the underlying typecheck, test, cargo or go commands one after another.
