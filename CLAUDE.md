# Exec - Claude Code Instructions

@AGENTS.md

## Claude Code Quick Reference

### Verification Gates
Run the gate for your active subsystem before marking any task complete:

```bash
# Full verification sequence
npm --prefix packages/core run typecheck && npm --prefix packages/core test
npm --prefix apps/desktop run typecheck && npm --prefix apps/desktop test
cd apps/desktop/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
cd packages/engine && cargo test
cd packages/memory && cargo test
cd services/api && go vet ./... && go test ./...
```

### macOS Build Environment
Prepend to your shell environment when building or testing native Rust crates on macOS:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```

### Modularity Standard
- Files must remain **< 300 lines**.
- Split UI views into hooks (`use<Feature>State.ts`) and subcomponents before expanding.
- Never place backend secrets in `VITE_*` bundles.
- Never use raw hex colors or arbitrary pixel padding; use Astryx tokens.
