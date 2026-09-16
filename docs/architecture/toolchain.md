# Toolchain and Environment

Commands, paths, environment variables, and generated file contracts.

## Environment Setup

Always set these before running any Rust command on macOS:

```sh
# Rust toolchain
export PATH="$HOME/.cargo/bin:$PATH"

# Fix linker error on macOS with CLT 21 (clang_rt.osx not found)
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
```

The Makefile sets `PATH` automatically. `LIBRARY_PATH` must be set manually or via `make` if the CLT is newer than the build scripts expect.

## Scoped npm Commands

Never `cd` into a package and run `npm`. Always use `--prefix` from repo root:

```sh
# CORRECT
npm --prefix packages/core run test
npm --prefix apps/desktop run typecheck

# WRONG - changes cwd and breaks relative paths
cd packages/core && npm test
```

## Package Commands

### packages/core (exec-core)

```sh
npm --prefix packages/core run typecheck      # TypeScript check
npm --prefix packages/core run lint           # ESLint (zero warnings)
npm --prefix packages/core run test           # node:test suite
npm --prefix packages/core run protocol       # regenerate protocol files
npm --prefix packages/core run protocol:check # verify generated files are current
npm --prefix packages/core run engine:build   # build exec-audiod
npm --prefix packages/core run memory:build   # build execm
npm --prefix packages/core run verify         # typecheck + lint + test + engine:test + memory:test
```

### apps/desktop

```sh
npm --prefix apps/desktop run typecheck       # TypeScript check
npm --prefix apps/desktop test               # test suite
npm --prefix apps/desktop run build          # production build
npm --prefix apps/desktop run dev            # Vite dev server only
npm --prefix apps/desktop run prepare-execd-sidecars # stage execd and execctl for the host
```

### Makefile (from repo root)

```sh
make dev              # Full foreground stack with labeled API and Desktop diagnostics
make dev-smoke        # Bounded API startup verification
make exec             # Terminal CLI
make engine           # Build exec-audiod release binary
make memory-engine    # Build execm release binary
make memory-engine-test # Run execm Rust unit + protocol-smoke tests
make test             # Core TS tests
make typecheck        # Core + desktop typecheck
make build            # Core + desktop build
make desktop-sidecars # Stage execd and execctl for the host architecture
make desktop-bundle-inputs # Stage all generated macOS bundle inputs
make desktop-app      # Exec.app at apps/desktop/release/ for local desktop QA
make desktop-dmg      # Exec.app plus an installable local DMG
make verify           # Full core verification
make reliability-check # Reliability audit
make reliability-faults # Cross-layer fault harness
make auth-release-check # Reject credential-bearing auth diagnostics in release source
make sqlite-db        # Open local SQLite database
make sqlite-db-path   # Print database path
make install          # Install all JS deps
make stop             # Stop local Exec development and API containers
```

### Development lifecycle and teardown (durability contract)

`make dev` runs one foreground supervisor (`scripts/dev-supervisor.mjs`) that owns
the API and the desktop as detached process groups. The desktop (`app-native`)
spawns the engine (`execd`) as its child.

Two guarantees keep the dev environment stable, and both must be preserved:

1. The engine never outlives its owner. `app-native` spawns `execd` with
   `--exit-with-parent`; `execd` records `getppid()` at boot and drains itself the
   moment its parent changes (a crash or force-kill reparents it to init). Without
   this, an orphaned engine keeps the data-root flock (the single SQLite writer
   lock) and the next `make dev` fails to boot the engine. A standalone or cloud
   `execd` omits the flag and runs until signalled.
2. `make stop` always converges. `scripts/stop-dev-supervisors.mjs` reaps the
   supervisor, the desktop/API/Vite listeners, and any `execd`/`execctl` launched
   from this checkout, each with SIGTERM then a bounded grace then SIGKILL. It
   never fails because it could not stop something, and it exits 0 so Docker
   teardown still runs. It discovers by identity (pgrep/lsof), so it reaps orphans
   regardless of the process tree.

When editing either script or the daemon spawn, keep both invariants and their
tests (`scripts/stop-dev-supervisors.test.mjs`, `supervise.rs`) green.

## Rust Workspace Structure

Two separate Cargo workspaces - they do NOT share a root Cargo.toml:

```
packages/engine/Cargo.toml    workspace root for exec-audiod
packages/memory/Cargo.toml    workspace root for execm
apps/desktop/src-tauri/       Cargo workspace for the Tauri shell (Cargo.toml inside)
```

Commands must target the right workspace:

```sh
# exec-audiod engine
cargo test --manifest-path packages/engine/Cargo.toml
cargo build --release --manifest-path packages/engine/Cargo.toml

# execm memory
cargo test --manifest-path packages/memory/Cargo.toml
cargo build --release --manifest-path packages/memory/Cargo.toml

# Desktop shell (run from within src-tauri)
cd apps/desktop/src-tauri && cargo test
```

## Binary Paths (the path contract)

Packages find each other by fixed relative paths. No npm deps between them.

| Package | How it finds another |
|---|---|
| Desktop shell | Walks up from cwd/executable, looks for `packages/core/package.json` named `"exec-core"`. Override: `EXEC_TS_ROOT`. |
| exec-core | Finds `exec-audiod` at `../engine/target/{release,debug}/exec-audiod` relative to itself. Override: `EXEC_ENGINE_PATH`. |
| Desktop shell | Sets `EXEC_ENGINE_PATH` for the core sidecar it spawns, pointing at release `exec-audiod`. |
| exec-core | Finds `execm` at `../memory/target/{release,debug}/execm` relative to itself. Override: `EXEC_MEMORY_ENGINE_PATH`. |
| Tauri packaging | Reads `src-tauri/binaries/{execd,execctl}-{aarch64-apple-darwin,x86_64-apple-darwin}` and places each binary beside the signed app executable. |
| Desktop shell | In a release build, starts only the signed bundled `execd` beside the app executable. Debug builds may use the workspace binary or `EXEC_DAEMON_BINARY`. |
| execd | Finds bundled `execctl` beside its own executable and prepends that directory to the environment of delegated workers. |

If you rename, move, or add a package, update all four path contracts.

Before a direct desktop Rust build, test, or Clippy command, stage host bundle inputs first.
`cargo test` executes Tauri's build script and therefore requires those generated inputs.
Use `make desktop-bundle-inputs` or `npm --prefix apps/desktop run prepare-execd-bundle`.

## Environment Variables

### Development (.env at repo root)

```sh
# Core providers
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
GOOGLE_GEMINI_API_KEY=...
EXEC_REALTIME_MODEL=gpt-realtime
EXEC_REALTIME_VOICE=ash

# API service
EXEC_API_PORT=8080
EXEC_API_PG_PORT=5433
EXEC_API_POSTGRES_USER=exec
EXEC_API_POSTGRES_PASSWORD=exec_dev_password
EXEC_API_POSTGRES_DB=exec_dev
DATABASE_URL=postgres://exec:exec_dev_password@localhost:5433/exec_dev?sslmode=disable

EXEC_API_BASE_URL=http://localhost:8080
VITE_CLERK_PUBLISHABLE_KEY=pk_test_...

# Clerk server configuration (never expose these through VITE_*)
CLERK_SECRET_KEY=...
CLERK_WEBHOOK_SIGNING_SECRET=...
CLERK_AUTHORIZED_PARTIES=tauri://localhost,http://tauri.localhost,http://localhost:5173

# Desktop public (Vite can see these)
VITE_DESKTOP_PERMISSION_BYPASS=1
```

In the Clerk Dashboard, enable only GitHub and Google for this product.
Register the exact local and packaged desktop origins used by Clerk redirects.
Under Native applications, allowlist `http://127.0.0.1:47821/auth/callback` for local development and `exec://auth/callback` for packaged builds.
Configure the Clerk user-lifecycle webhook endpoint and copy its signing secret into the server environment.
Use a local HTTPS tunnel when testing webhooks against a local API.

### Runtime overrides (exec-core)

| Variable | Purpose |
|---|---|
| `EXEC_ENGINE_PATH` | Explicit exec-audiod binary path |
| `EXEC_MEMORY_ENGINE_PATH` | Explicit execm binary path |
| `EXEC_TS_ROOT` | Explicit exec-core package root |
| `EXEC_LOCK_MODE` | Start in hands-free mode |
| `EXEC_SILERO_VAD_CONFIDENCE` | VAD tuning |
| `EXEC_ASCII` | Force ASCII glyphs |
| `EXEC_API_BASE_URL` | Non-secret API base URL |
| `EXEC_ACCESS_TOKEN` | Dev-only access token (standalone CLI) |
| `EXEC_LITE` | Reduce Ink orb frame rate for testing |
| `EXEC_NO_FULLSCREEN` | Disable fullscreen in terminal CLI |

### Test-only

| Variable | Purpose |
|---|---|
| `EXEC_TEST_DATABASE_URL` | Integration test database URL |
| `VOXM_TEST_INDEX_STEP_DELAY_MS` | Slow memory indexer for deterministic cancel tests |
| `VITE_DESKTOP_PERMISSION_BYPASS=1` | Skip TCC permission checks in Vite dev |

## Generated Files

These files are auto-generated. Never edit them directly.

| File | Generated by | When to regenerate |
|---|---|---|
| `packages/core/src/sidecar/protocol.generated.ts` | `npm --prefix packages/core run protocol` | After any change to `protocol.schema.json` or `protocol.ts` |
| `apps/desktop/src-tauri/src/sidecar/protocol_version.generated.rs` | same | same |
| `apps/desktop/src-tauri/src/sidecar/protocol.generated.rs` | `cargo build` in desktop (via `build.rs`) | Automatically on build |
| `packages/core/src/exec-protocol/{protocol.schema.json,protocol.generated.ts}` | `npm --prefix packages/core run protocol` | After a change to `src/exec-protocol/protocol.ts` |
| `apps/desktop/src-tauri/crates/exec-protocol/src/protocol_version.generated.rs` | same | same |
| `packages/core/src/exec-protocol/*-inventory.generated.*` | `node scripts/generate-execd-inventory.mjs` | After command or native event changes |
| `apps/desktop/src-tauri/target/**/exec_protocol.generated.rs` | `cargo build -p exec-protocol` | Automatically from the M2 generated schema |
| `apps/desktop/src-tauri/gen/` | `tauri build` / `tauri dev` | Automatically on Tauri commands |
| `packages/core/package-lock.json` | `npm install` | After changing `package.json` deps |

After regenerating protocol files, the golden fixture may need updating:
```sh
# Check if the version hash changed
cat apps/desktop/src-tauri/src/sidecar/protocol_version.generated.rs
# Update if needed
grep -n '"v"' packages/core/test/golden/sidecar-protocol.ndjson
# Replace old hash with new hash
sed -i '' 's/<old_hash>/<new_hash>/g' packages/core/test/golden/sidecar-protocol.ndjson
```

## Database

Local SQLite database path:
```
~/Library/Application Support/com.exec.app/exec.db
```

```sh
make sqlite-db          # Open read-only in sqlite3
make sqlite-db-path     # Print the path
make sqlite-db-snapshot # Copy to /tmp/exec-snapshot.db for DBeaver
```

## Docker Compose (API infra)

```sh
make infra              # Start Postgres for API dev
make stop               # Stop local Exec development, containers, and local API images
make migrate            # Run pending migrations
make migrate-status     # Show applied/pending migrations
```

The Go API binary names are `exec-api` and `exec-migrate` (inside the container).
Container names are `exec-api`, `exec-api-postgres`.

Postgres integration tests are skipped unless `EXEC_TEST_DATABASE_URL` is set:

```sh
cd services/api && EXEC_TEST_DATABASE_URL="$DATABASE_URL" go test ./...
```

Migrations are forward-only.
Never edit an applied migration; add a new ordered file and follow expand, write-new, backfill, read-new, contract ordering.
The same rule applies to the desktop SQLite migrations, whose fingerprints are pinned by `frozen_migrations_are_never_edited_in_place`.

## Clerk Dashboard Setup (Organizations)

Cloud Workspaces require Clerk Organizations to be enabled on the configured instance:

- Enable Organizations, and keep the roles exactly `org:admin` and `org:member`.
- Allow user-created organizations; Exec enforces its own reviewed per-user limit.
- Keep organization deletion disabled for product users. Exec archives instead.
- Enable invitation email delivery. Invitations are accepted through Clerk's Account Portal while Exec has no hosted web application; the person then reopens Exec.
- Subscribe the existing signed webhook endpoint to the `organization`, `organizationMembership`, and `organizationInvitation` event families in addition to `user`.
- Do not enable verified-domain automatic joining. Domain ownership verification is a separately approved phase.

Direct Dashboard organization edits are break-glass operator actions only.
Normal product operations go through the Go API so role enforcement and audit behaviour stay centralized.

## Reliability Scripts

```sh
# Audit 334+ source files for known blocking/process/failure boundary violations
node scripts/check-reliability.mjs

# Run all cross-layer fault tests (must exit 0 before marking Done)
node scripts/reliability-faults.mjs

# Bounded dev stack (used for startup verification)
make dev-smoke
```
