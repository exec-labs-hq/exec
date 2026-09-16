# Quick Command Reference

Slash commands and quick references for Claude sessions on this repo.
Run from repo root unless noted.

## Evidence-First Engineering Rule

- Reproduce user-reported bugs through the closest available end-to-end path before changing code.
- Record the observed failing boundary and distinguish evidence from inference.
- Never ship a speculative fix. Validate the cause, fix the root cause, and prove fail-before and pass-after regression coverage.
- Review every fix for reliability, security, readability, maintainability, and scalability.

## Verification Gates (run in this order before marking anything Done)

```sh
# 1. Desktop Rust
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
cd apps/desktop/src-tauri && cargo fmt && cargo test && cargo clippy --all-targets -- -D warnings

# 2. Memory Rust
cd packages/memory && cargo fmt && cargo test && cargo clippy -- -D warnings

# 3. Engine Rust
cd packages/engine && cargo fmt && cargo test && cargo clippy -- -D warnings

# 4. Core TypeScript
npm --prefix packages/core run typecheck
npm --prefix packages/core run lint
npm --prefix packages/core run protocol:check
npm --prefix packages/core test

# 5. Desktop TypeScript
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop test
npm --prefix apps/desktop run build

# 6. Go API
cd services/api && go vet ./... && go test ./...

# 7. Reliability audit
node scripts/ci/check-reliability.mjs

# 8. Cross-layer fault harness
node scripts/ci/reliability-faults.mjs

# 9. Diff check
git diff --check
```

## Common Development Commands

```sh
# Full local stack
make dev

# Design studio (browser only, no Rust/sidecar)
make design

# Run the terminal CLI
make exec

# Build execd audio engine
make engine

# Build + test execm memory engine
make memory-engine-test

# Open local database
make sqlite-db
```

## Protocol Regeneration

Run whenever wire protocol source files change (`packages/core/src/**/protocol.ts`):

```sh
npm --prefix packages/core run protocol
# Verify:
npm --prefix packages/core run protocol:check
```

The generated files that must stay in sync:
- `packages/core/src/harness-host/protocol.schema.json` & `.generated.ts`
- `packages/core/src/voice-input/protocol.schema.json` & `.generated.ts`
- `packages/core/src/exec-protocol/protocol.schema.json` & `.generated.ts`
- `apps/desktop/src-tauri/crates/exec-domain/src/harness_host/protocol_version.generated.rs`
- `apps/desktop/src-tauri/crates/exec-protocol/src/protocol_version.generated.rs`

## Environment

```sh
# Always prepend for Rust commands on macOS
export PATH="$HOME/.cargo/bin:$PATH"

# Fix linker error on macOS with CLT 21
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```

## Scoped npm

```sh
# Always scope to the package - never cd into the package before running npm
npm --prefix packages/core run <script>
npm --prefix apps/desktop run <script>
```

## Planning Commands

```sh
# Before any feature work - read these
cat planning/README.md
cat planning/AI_WORKFLOW.md
cat planning/KANBAN.md

# Check active feature spec
ls planning/features/

# Move a card - edit KANBAN.md directly
```

## Design System Audit

```sh
# Check for token violations
grep -rn 'rounded-xl\|rounded-lg\|rounded-md\|shadow-xl\|shadow-2xl' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules

# Check for hardcoded colors
grep -rn 'bg-\[#\|text-\[#\|border-\[#\|rgba(' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules | grep -v 'dev-harness\|AuthHero'
```

## Browser Test Cleanup

- Close every browser, tab, window, or browser session launched solely for testing immediately after the test.
- Do not close the user's pre-existing browser windows or tabs.
