---
description: Run test suites across the monorepo
---

Run tests for the modified layer:

```bash
# Core tests
npm --prefix packages/core test

# Desktop tests
npm --prefix apps/desktop test

# Native Rust shell
cd apps/desktop/src-tauri && cargo test

# Rust engines
cd packages/engine && cargo test
cd packages/memory && cargo test

# Go API
cd services/api && go test ./...
```
