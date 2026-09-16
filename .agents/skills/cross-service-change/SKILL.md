---
name: cross-service-change
description: Procedure to manage changes that cross two or more packages/services or modify shared IPC/API contracts.
---

# Skill: Cross-Service Change

Use when a change crosses package boundaries (e.g. React UI + Tauri Rust + Go API + Core Engine) or alters an interface contract.

## Workflow

```text
1. Discover Affected Services ──► 2. Inspect Contracts ──► 3. Check Subsystem AGENTS.md
                                                                    │
6. Run Verification Gates    ◄── 5. Incremental Tests   ◄── 4. Apply Changes
```

### 1. Discover Blast Radius
Run the blast radius discovery tool:
```bash
node .agents/skills/cross-service-change/scripts/discover-blast-radius.mjs <changed-path-or-symbol>
```
Or consult `docs/agent-context/dependency-map.md`.

### 2. Inspect Contracts
- If IPC between UI and Tauri changes, check `docs/contracts/ipc.md`.
- If API gateway changes, check `docs/contracts/api.md`.
- If wire protocol schemas change, check `packages/core/src/harness-host/protocol.schema.json` and `packages/core/src/exec-protocol/protocol.schema.json`.

### 3. Read Local Subsystem Instructions
Inspect the local `AGENTS.md` for each affected package before modifying code.

### 4. Apply Changes from Core to Periphery
1. Update contract / protocol definitions first.
2. Update backend / host implementations (Rust / Go).
3. Update frontend callers (TypeScript / React).

### 5. Verify All Boundaries
Run full repository verification:
```bash
bash scripts/agents/agent-verify
```
