---
name: feature-development
description: End-to-end planned feature development protocol with boundary verification, modularity (<300L), and visual QA.
---

# Skill: Planned Feature Development

Use when implementing planned features across any subsystem.

## The Feature Development Protocol

```text
1. Inspect Spec ──> 2. Check Architecture ──> 3. Threat Model
                          │
4. Verify Gates <── 5. Modular Code (<300L) <─┘
       │
       v
6. Visual QA ───> 7. DoD Audit ───> 8. Deliver
```

### 1. Specification Alignment
- Inspect approved feature specs in `planning/features/` or PRDs.
- Understand user intent before proposing changes.

### 2. Architectural Boundary Verification
- Consult `docs/architecture/system.md` and `docs/agent-context/service-map.md`.
- Ensure trust boundaries: React is untrusted; Rust / Go own OS resources and storage.

### 3. Threat Modeling (Security by Construction)
- Apply the 7-stage security pipeline (`docs/architecture/security.md`).
- Validate inputs at the boundary. Never leak credentials or API keys into bundles.

### 4. Modular Implementation (<300 Lines)
- Adhere strictly to `docs/architecture/modularity.md`.
- Keep every file below 300 lines. Decompose UI into hooks and subcomponents before expanding.
- For desktop features, follow `docs/architecture/desktop.md` folder hierarchy.

### 5. Verification Gates
- Run verification for the affected subsystems via `scripts/agents/agent-verify` or `.agents/skills/verify/`.
- Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

### 6. Visual QA (for UI Features)
- Use `.agents/skills/workspace-ui-preview/` to visually verify new UI components.

### 7. Definition of Done Audit
- Run `git diff --check` and verify all tests pass.
