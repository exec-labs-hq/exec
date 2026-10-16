---
name: bug-fix
description: 8-step evidence-based bug reproduction, fail-before-fix regression test, and verification protocol.
---

# Skill: Bug Investigation & Fix

Use when investigating, reproducing, fixing, and verifying bug reports.

## The 8-Step Bug Fix Protocol

```text
1. Reproduce in App ──> 2. State Invariant ──> 3. Write Failing Test
                             │
4. Pass Test Gates  <── 5. Minimal Fix  <───┘
        │
        v
6. Clean Diagnostics ──> 7. DoD Audit ──> 8. Deliver
```

### 1. Reproduce Through the Real Path
- Reproduce user-reported behavior through the closest real application path, not through speculative code inspection alone.
- If a UI interaction fails only in the desktop app, use `.agents/skills/isolated-desktop-qa/SKILL.md`.
- If pure JS/TS parsing or behavior is uncertain, use `.agents/skills/node-repl-testing/SKILL.md`.

### 2. State the Violated Invariant
- Before changing any production code, state the violated invariant in **one sentence**:
  *Example: "A closed worktree must abort in-flight harness commands immediately."*

### 3. Write a Regression Test (Fail-Before-Fix)
- Add a deterministic regression test that demonstrates the bug.
- Prove the test fails on the current codebase before modifying any source code.
- If it doesn't fail, your test does not isolate the bug.

### 4. Apply the Smallest Fix at the Owning Boundary
- Apply the fix strictly at the layer that owns the invariant.
- Do not add speculative fallbacks across three layers when one boundary owned the failure.
- Ensure the modified file does not violate the <300 lines limit (see `docs/architecture/modularity.md`).

### 5. Prove the Test Passes
- Run the regression test. Prove it now passes.
- Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

### 6. Remove All Diagnostics
- Remove all temporary `console.log`, test overlays, probe files, and scratch code.

### 7. Run Required Verification Gates
- Execute verification via `.agents/skills/verify/` or `scripts/agents/agent-verify`.

### 8. Audit Against Definition of Done
- Audit against repository invariants before reporting completion.
