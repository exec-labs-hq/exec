# Exec Monorepo Scripts

This directory contains repo-level automation, development supervision, quality gates, sidecar packaging tools, and performance benchmarks for the Exec monorepo.

---

## Script Taxonomy

```text
scripts/
├── dev/                             # Local development orchestration & supervisor runtime
│   ├── dev-stack.sh                 # Foreground orchestration: Postgres check, migrations, Go API, Vite
│   ├── dev-supervisor.mjs           # Supervised child process manager with stream multiplexing & secret redaction
│   ├── stop-dev-supervisors.mjs     # Idempotent process discovery and graceful SIGTERM/SIGKILL reaper
│   ├── run-bounded.mjs              # Generic process-group wrapper with timeout deadlines & signal trapping
│   └── *.test.mjs                   # Unit tests for development orchestration
│
├── ci/                              # CI quality gates & static verification
│   ├── check-reliability.mjs        # Static AST/regex guard for reviewed boundaries (allowlist-enforced)
│   ├── reliability-allowlist.json   # Reviewed fingerprints and security rationales for sensitive APIs
│   ├── reliability-faults.mjs       # Cross-layer fault-injection harness (timeouts, crashes, stalls)
│   ├── check-auth-release-safety.mjs# Prevents accidental credential logging in production code
│   ├── check-no-cascaded-voice.mjs  # Verifies strict separation between voice capture and LLM streaming
│   └── audit-harness-cutover.mjs    # Validates deprecation boundaries and cutover dependencies
│
├── build/                           # Build, packaging, fatal evidence & sidecar tools
│   ├── build-execd-sidecars.mjs     # Compiles and stages host/universal execd and exec-mcp binaries
│   ├── stage-execd-harness-runtime.mjs # Packages hermetic Node runtime into Tauri app bundle resources
│   ├── verify-execd-package.mjs     # Smoke tests bundled sidecar binaries in release artifacts
│   ├── verify-desktop-fatal-evidence.mjs # Validates crash logs and fatal evidence capture
│   └── *.test.mjs                   # Unit tests for build & staging pipeline
│
├── protocol/                        # Host protocol & IPC contract verification
│   ├── execd-contract/              # Modular protocol definitions (operations, events, schema loaders)
│   ├── check-execd-boundary.mjs     # Verifies crate boundaries between exec-domain and Tauri shell
│   ├── check-execd-protocol-contract.mjs # Compares TypeScript operations against Rust serde models
│   ├── check-execd-seams.mjs        # Audits decoupled communication seams across crates
│   └── generate-execd-inventory.mjs # Generates machine-readable inventory of IPC commands and events
│
└── agents/                          # AI coding agent workflow, context generation, and verification
    ├── agent-verify                 # Universal multi-subsystem verification gate runner
    ├── generate-agent-context.mjs   # Generates machine-readable service graphs and topology
    ├── validate-agent-context.mjs   # Validates consistency of agent skills, contracts, and architecture docs
    └── check-line-counts.mjs        # Audits newly created files against the 300-line budget
```

---

## Running Verification & Tests

Run the Node script test suites in one command:
```sh
make test-scripts
```

The universal `agent-verify` runner also includes the scoped Memory reset repair
fixture tests in its `memory-reset-test` gate. The dev-only
`scripts/dev/repair-memory-reset-tags.py` tool accepts a database path and one to
five explicit `--trajectory` IDs. It defaults to a dry run; `--apply` requires a
new `--backup` path. It clears only code-generated roles on trajectories that
remain fully reset, with no candidates, active curation jobs, or checkpoints.
The current Rust pretagger recomputes those roles on the next scan. Judge roles,
other trajectories, candidates, and migration records remain unchanged.

Run static reliability boundary checks:
```sh
make reliability-check
```

Run release safety checks:
```sh
make auth-release-check
```

---

## Architectural Invariants

### 1. Process Supervision & Teardown Contract
- `make dev` guarantees clean restarts: it invokes `scripts/dev/stop-dev-supervisors.mjs` before launching, stopping any dangling processes from previous runs.
- `make qa-dev` starts the signed-out app with an exclusive checkout lease and one reusable `apps/desktop/src-tauri/target/qa` for the desktop, daemon, and audio engine. `make qa-stop` verifies that those processes exited before removing that target and its architecture-specific binaries in `binaries/qa`.
- Detached process groups (`setpgid`) ensure children receive `SIGTERM` and `SIGKILL` together without orphaned engine locks.
- Secret redaction (`scripts/dev/dev-supervisor.mjs`) scrubs Bearer tokens, API keys, and passwords before logging to stdout.

### 2. Reliability Allowlist
- Any new script or tool that imports `node:child_process` or introduces asynchronous process waits MUST be reviewed and added to [`scripts/ci/reliability-allowlist.json`](ci/reliability-allowlist.json).
- `make reliability-check` enforces this in CI. Unreviewed child processes cause CI failure by construction.

### 3. Tauri External Binary Staging
- Sidecars built by `scripts/build/build-execd-sidecars.mjs` are staged with Tauri architecture-suffixed filenames (`execd-aarch64-apple-darwin`, `exec-mcp-aarch64-apple-darwin`).
- `scripts/build/stage-execd-harness-runtime.mjs` rebuilds `exec-audiod` for the selected target and stages it beside the rebuilt Core runtime at `resources/exec-harness/engine/target/release/exec-audiod`. This keeps the Engine protocol implementation paired with its client.
- Generated bundle inputs are placed in gitignored staging directories (`apps/desktop/src-tauri/binaries/` and `resources/exec-harness/`). `make clean` removes ordinary staging output, and `make qa-stop` removes the isolated QA binaries.
