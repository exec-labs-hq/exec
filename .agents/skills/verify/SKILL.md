---
name: verify
description: Execute the universal verification sequence across Rust engines, Core TS, Desktop UI, and Go API.
---

# Skill: Master Verification

Use before marking any task complete or delivering code changes.

## Subsystem Gates

Execute the relevant subsystem verification gates:

1. **Desktop TypeScript:** `npm --prefix apps/desktop run typecheck && npm --prefix apps/desktop run test:ui`
2. **Core TypeScript:** `npm --prefix packages/core run typecheck && npm --prefix packages/core test`
3. **Desktop Rust:** `cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings`
4. **Engine Rust:** `cd packages/engine && cargo test`
5. **Memory Rust:** `cd packages/memory && cargo test`
6. **Go API:** `cd services/api && go vet ./... && go test ./...`
