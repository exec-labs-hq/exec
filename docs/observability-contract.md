# Desktop fatal evidence contract

Exec writes local desktop fatal evidence to `~/Library/Application Support/com.exec.app/diagnostics/<channel>/` on macOS.
`<channel>` is `development` for debug builds and `packaged` for release builds, so local development never pollutes packaged-app evidence.
If the home directory is unavailable during bootstrap, Exec uses `$TMPDIR/com.exec.app/diagnostics/<channel>/` instead.
The recorder silently becomes a null sink when neither location is usable.

## v0 artifacts

`crashes/panic-<epoch>-<pid>-<sequence>.json` is the durable primary record for a Rust panic.
It is written and synced before optional backtrace capture.
The companion `*.backtrace.json` is best-effort enrichment only and can be disabled with `EXEC_FATAL_BACKTRACE=0`.

`runtime/running.json` is a boot sentinel.
It exists only while the process has not completed graceful shutdown.
Its optional correlation context is written by a dedicated coalescing worker, never by an IPC admission path or OS callback.

`runtime/previous-run-<timestamp>.json` is emitted at the next boot when a retained sentinel is found.
It classifies the previous run as `panic_correlated`, `signal_terminated`, or `unknown_abrupt`.
Graceful runs have no retained sentinel and no prior-run record.

Every v0 primary, running, and prior-run record includes an envelope with `schema_version`, per-epoch `sequence`, build identity, and process identity.
Build identity is `app_version`, `commit_sha`, `channel`, `os`, `os_version`, and `arch`.
`os_version` is the operating-system kernel release captured at bootstrap, which is stable enough to join local evidence to a matching macOS crash report without spawning a process on the fatal path.
Process identity is `epoch`, `pid`, `parent_pid`, and `started_at`.
PID and start time join the local record to the macOS `.ips` crash report.

The committed v0 corpus is in `packages/core/test/golden/observability/`.
It is a compatibility boundary for the generated cross-runtime v1 contract.

## v1 runtime events

The TypeScript source at `packages/core/src/diagnostics/contract.ts` is the canonical v1 event schema.
The generator produces the JSON Schema, TypeScript bindings, and desktop Rust bindings from that source.
The Rust sidecar crate also generates its types from that same committed schema at build time.
Go deliberately uses closed hand-written event structs and proves them against the JSON Schema and canonical golden corpus.

Desktop passes `EXEC_DIAGNOSTICS_DIR` and `EXEC_BUILD_CHANNEL` only to its supervised Core hosts.
Those hosts and their engine and memory children write event segments under `<channel>/events/`.
Every event segment is owner-only, capped at 1 MiB, and retained independently within a 32 MiB or seven-day budget.
The API defaults to its user-cache diagnostics directory or accepts `EXEC_DIAGNOSTICS_DIR` explicitly.
`EXEC_DIAGNOSTIC_LEVEL` and `EXEC_LOG_LEVEL` accept `debug`, `info`, `warn`, `error`, or `fatal`; unknown values safely fall back to `info`.

Recorders expose only typed lifecycle, health, request, and child-process constructors.
There is no free-form attributes map and no public API that accepts a prompt, request body, command line, environment value, or raw stderr string.
Child stderr is held as a redacted in-memory ring of at most 64 lines of 512 bytes each.
It is attached only to an abnormal `child.exited` event.

## Packaged release proof

Run the `desktop-release` workflow from the exact release tag before publishing its GitHub release.
The workflow creates or verifies a draft release, fails closed when Apple signing or notarization credentials are absent, validates the signed and stapled app, and runs the packaged fatal-evidence harness.
That harness validates a non-unwinding panic plus SIGTERM and SIGINT classification without touching the runner's real home directory.

The workflow attaches the matching dSYM archive to the draft release before publication.
That release asset is retained for the supported lifetime of the version.
The CI artifact is only a 90-day recovery copy.

## Privacy and retention

The bootstrap path replaces the captured home directory with `~` before persistence.
The fatal path does not read application state.
After Tauri has resolved the application workspace root, the upgraded recorder also replaces that root with `$WORKSPACE`.
Panic payloads and locations are capped at 512 characters, backtraces at 32 KiB, and sentinel records at 2 KiB.

Crash evidence has its own retention policy: entries older than 90 days and all but the newest 20 are pruned at bootstrap.
It is independent from normal diagnostic-event retention.
Files are created owner-readable and owner-writable only.

## Evolution

Schema versions are additive within a major version.
Readers must ignore unknown fields and kinds.
Retired kind names are never reused.
A format change that removes or changes a field requires a new schema version and a tested migration.
The generated v1 readers must decode the committed v0 goldens byte-for-byte, or the migration must be explicit and covered by the same corpus.
