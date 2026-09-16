---
description: Run the master verification gates across all active subsystems
---

Run all primary TypeScript and UI gates automatically:
```bash
bash scripts/agents/agent-verify
```

Or run targeted subsystem gates based on which packages have changes:

```bash
# Core TypeScript
npm --prefix packages/core run typecheck && npm --prefix packages/core test

# Desktop TypeScript & UI tests
npm --prefix apps/desktop run typecheck && npm --prefix apps/desktop run test:ui

# Desktop Rust shell
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings

# Rust Engines (Audio & Memory)
cd packages/engine && cargo test
cd packages/memory && cargo test

# Go API Gateway
cd services/api && go vet ./... && go test ./...
```

Inspect any failures and fix them at the root cause before declaring the task complete.
