# Workflow: Planned Feature Development

This workflow governs how AI coding agents implement planned features across all packages.

## The Feature Development Protocol

```text
1. Inspect Spec ──> 2. Check Architecture ──> 3. Threat Model
                          │
4. Verify Gates <── 5. Modular Code (<300L) <─┘
       │
       v
6. Visual QA ───> 7. DoD Audit ───> 8. Deliver
```

### 1. Planning Workspace Alignment
- Read `planning/README.md` and check the active card in `planning/KANBAN.md`.
- Read the approved Feature Spec in `planning/features/`.
- If code changes are required, read the Technical PRD in `planning/technical-prds/`.
- If UI/React changes are required, read the Design PRD in `planning/design-prd/`.
- Do not implement unapproved specifications.

### 2. Architectural Boundary Verification
- Consult `docs/ARCHITECTURE.md` to confirm trust boundaries and IPC direction.
- Rust owns filesystem, keychain, SQLite, and process groups.
- React owns rendering and UI interactions; never receives direct provider secrets.
- Core TypeScript hosts own protocol transformation and vendor streaming.

### 3. Security Threat Modeling (Security by Construction)
- Apply the 7-stage security pipeline (`.agent/rules/security.md`).
- Validate input at the boundary.
- Ensure no API keys or secrets leak to `VITE_*` bundles or diagnostic logs.

### 4. Modular Implementation (<300 Lines)
- Follow `.agent/rules/modularity.md`.
- Keep files focused and single-purpose.
- Decompose complex features into hooks, subcomponents, and pure logic helpers before files exceed 300 lines.
- Reuse existing Astryx design tokens and components; never introduce raw CSS values.

### 5. Verification Gates
- Run unit and integration tests for the affected package.
- Run typecheck and lint suites.
- If protocol schemas changed, run `npm --prefix packages/core run protocol:check`.

### 6. Visual QA (for UI Features)
- If UI was created or modified, use `.agent/skills/workspace-ui-preview/SKILL.md` to render the component across its decision-relevant states (empty, populated, collapsed, dark).

### 7. Definition of Done Audit
- Review every requirement in the Universal Definition of Done (`AGENTS.md`).
- Ensure `git diff --check` passes cleanly.
