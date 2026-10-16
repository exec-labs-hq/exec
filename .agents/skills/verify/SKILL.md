---
name: verify
description: Execute the universal verification sequence across Rust engines, Core TS, Desktop UI, and Go API.
---

# Skill: Master Verification

Use before marking any task complete or delivering code changes.
Follow [`fast-test-case-verify`](../fast-test-case-verify/SKILL.md): this is the only full-verification path.

Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

```bash
bash scripts/agents/agent-verify                              # all gates, parallel
bash scripts/agents/agent-verify --only desktop-ui,core-test  # one subsystem while iterating
bash scripts/agents/agent-verify --with-build                 # + desktop release bundle check
```

Do not run the underlying typecheck, test, cargo or go commands one after another.
