# Rust Daemons, Node Hosts, Databases, Audio & Packaging Playbook

Reference companion to [`SKILL.md`](../SKILL.md) covering `apps/desktop/src-tauri`, `packages/core`, `packages/engine/execd`, `services/api`, and `scripts/build`.

---

## 1. Reversible Child-Process Scale-to-Zero & Lazy Node Hosts

### Zero-Lease Retirement Lock Protocol (`studio/host_bridge`, `exec-domain/src/harness_host`)
Whenever scaling a supervised child process (`studio-host` after `60s` idle, `harness-host` after `5m` with `0` active session/turn/background leases) down to zero:
1. **Single-Lock Serialization:** Guard `active_leases`, `in_flight_shutdown`, and `desired_running` under the same mutex/state machine.
2. **Clear `desired` First:** Mark `desired_running = false` (or bump generation) *before* sending shutdown/SIGTERM so `health_supervisor` / `health.rs` never treats an idle stop as a crash and respawns the process.
3. **Transparent Wake During Teardown:** If an IPC request arrives while the previous generation is mid-shutdown, await the teardown completion under bounded timeout and immediately spawn the new generation - never surface a spurious failure to the caller.
4. **Liveness Vetoes:** Never retire `harness-host` while any foreground turn lease, active ACP/Claude/Pi session stream, or background task liveness handle is open.

### Lazy SDK Loading Inside `harness-host` (`packages/core/src/harness-host`)
- Keep heavy provider SDKs (`@agentclientprotocol/sdk`, `@anthropic-ai/claude-agent-sdk`, Pi runtime modules) behind lazy dynamic `import()` helpers (`acpSdk.ts`, `claude_code/adapter.ts`, `pi/adapter.ts`) invoked on the first session for that pack.
- Clear the cached loader promise on rejection so transient module errors remain retryable.
- Release bulky tool output snapshots from in-memory transcript/usage mappers once persisted or emitted (`pi/usage.ts`, `transcriptMapper.ts`) so long multi-hour agent runs stay flat in V8 heap.
- Guard regressions with `packages/core/test/harnessSdkLaziness.test.ts` and `harnessBundleLaziness.test.ts`.

---

## 2. Daemon Queues, Caches & SQLite Containment (`exec-daemon`, `exec-memoryd`)

### Zero-Idle-CPU Worker Loops (`exec-memoryd/src/queue/idle.rs`)
- Never poll SQLite or in-memory queues on a tight `tokio::time::sleep(250ms)` loop when idle.
- **Lost-Wakeup-Proof Pattern:**
  1. Create `let notified = notify.notified(); tokio::pin!(notified); notified.as_mut().enable();` **before** querying whether queued work exists.
  2. Query/claim work from SQLite. If work exists, process it immediately.
  3. Only when no runnable row exists, `tokio::select!` across `notified`, the next scheduled retry `sleep_until(deadline)`, and shutdown cancellation.

### Multi-Pattern Redaction (`exec-memoryd/src/ingest/redact.rs`)
- Use a single compiled `regex::RegexSet` pre-filter over candidate text to skip non-matching chunks in one DFA pass, then run only the matched individual `Regex` replacements.
- Always maintain a corpus parity test (`redact_parity_tests.rs`) proving `RegexSet` flags match every individual `Regex` (case sensitivity, multiline flags) with zero false negatives on secrets.

### Bounded TTL Caches (`exec-daemon/src/memory/alias_cache.rs`)
- Coalesce bursty upstream lookups (such as `/v1/inference/models`) behind an async single-flight or TTL cache (`5m` TTL).
- **Never cache transient errors for the full positive TTL:** on upstream timeout/5xx/auth refresh, return the error (or serve stale-if-valid) without poisoning subsequent requests for minutes.

### SQLite Stop Containment & External-Content FTS5 (`exec-memoryd/src/db`)
- **Cooperative Shutdown (`containment.rs`):** On stop, give in-flight reads/writes a short bounded grace window, then invoke `Connection::get_interrupt_handle().interrupt()` (`sqlite3_interrupt`) and install a write-denying SQLite authorizer fence. Map `SQLITE_INTERRUPT` / `SQLITE_AUTH` during stop to a typed retryable `ServiceUnavailable` ("memory is stopping") error rather than an opaque internal failure.
- **External-Content FTS5 (`0006_trajectory_search_projection.sql`):**
  - Duplicate-text standalone FTS5 tables bloat multi-GB databases by 35-50%. Use `CREATE VIRTUAL TABLE ... USING fts5(..., content='<source_table>', content_rowid='rowid')` paired with `AFTER INSERT / UPDATE / DELETE` triggers using the `'delete'` command on old values.
  - **Backfill Cursor Invariant:** Unless a table declares `INTEGER PRIMARY KEY`, SQLite `VACUUM` can rewrite implicit `rowid`s! Always persist backfill progress using the table's stable `TEXT` primary key (`WHERE id > ?1 ORDER BY id ASC LIMIT ?2`), never raw `rowid`.
  - **Downgrade Safety:** Never apply a new schema version on startup while its `EXEC_OPT_*` feature flag is default `off` if older binaries refuse higher `user_version` schemas.

---

## 3. Cloud API Projections & Paid Media Blobs (`services/api`)

### Summary vs. Detail Projections (`orchestration/repository_skills_projection.go`)
- Collection list endpoints (`/v1/orchestration/skills?view=summary`) must omit large markdown/script columns in SQL `SELECT` lists rather than loading megabytes from Postgres and stripping them in Go JSON marshaling. Keep omitting `view` backward-compatible with older desktop clients.

### Paid Media Durability & Binary Framing (`inference/media_blobs.go`, `media/binary.go`)
- **Tenant Isolation:** Every `media_blobs` read/write must filter by authenticated tenant (`org_id` / `user_id`) in SQL.
- **Never Lose Paid Output:** Write generated media bytes to `media_blobs` (keyed + verified by `SHA-256`) *before* committing the idempotency record. If blob storage fails, fall back cleanly to inline JSON storage in the idempotency payload rather than failing a completed paid provider call.
- **Content Negotiation & Framing Bounds:** Serve binary framing only when `Accept` explicitly requests the binary media type (never on `Accept: */*`). Cap item counts and per-blob byte lengths (`uint32` overflow and max payload checks) on both Go encoder and Rust `outputs_binary.rs` `BytesMut::split_off` decoder before allocating.

---

## 4. Real-Time Audio Engine (`packages/engine/execd`)

- **Callback Invariants (`duplex.rs`, `playback.rs`, `echo_accumulator.rs`):** CoreAudio I/O proc threads run under hard real-time deadlines (~2-10 ms). Never call `Mutex::lock`, `RwLock`, heap allocation (`Vec`, `Box`, `String`, `format!`), file/stdio logging, or `unwrap()` inside audio callbacks.
- **Bounded Control Plane (`control_in.rs`):** Route stdin JSON control commands into bounded channels/atomics; never allow stdin floods to grow unbounded memory.
- **Capture Parking (`capture_park.rs`, `EXEC_OPT_CAPTURE_PARK`):** Only park microphone input when capture is muted, outside any `watch_speech` window, and playback/output rings are completely drained. On wake, advance epoch counters and realign AEC/resampler state so stale pre-park samples never leak into active capture.

---

## 5. Self-Contained Bundling, `.dSYM` Stripping & Measurement (`scripts/build`)

### `esbuild` Node Sidecars (`packages/core/scripts/bundle.mjs`, `packages/studio/packages/host/scripts/bundle.mjs`)
- Bundle internal Node entrypoints into minified single-file CJS artifacts (`minify: true`, `createRequire(import.meta.url)` banner where ESM dependencies require it, native addons like `onnxruntime-node` explicitly externalized and staged separately).
- **Sterile-Directory Gate:** Always verify staged sidecar entrypoints boot from an isolated temp directory outside the monorepo (`verify-staged-voice-runtime.mjs`, `verify-staged-studio-runtime.mjs`, `bundledEntrypoints.test.ts`) so accidental fallback to workspace `node_modules` is impossible.

### `.dSYM` Extraction, `strip -x` & Apple Silicon Signing (`sign-app-bundle.mjs`)
1. Archive `.dSYM` debug symbols via `dsymutil` **before** stripping.
2. Run `strip -x` (strip non-global symbols) on release Rust sidecars, `app-native`, and staged `node` (excluding nested helper `.app` bundles like `exec-notify` whose signature/resources must stay intact).
3. **Mandatory Inside-Out Re-Signing:** On arm64 macOS, `strip -x` invalidates the Mach-O signature and causes immediate `SIGKILL (Code Signature Invalid)` on `execve` unless re-signed! Always sign nested dylibs/binaries first (applying `apps/desktop/src-tauri/entitlements/node.plist` for V8 JIT to `node`), then helper bundles, and finally the outer `Exec.app` bundle, using discrete `execFileSync` argument arrays (`sh -c` is forbidden).
4. **ASLR Crash Symbolication (`exec-fatal-record`):** Record each frame's `dladdr` `dli_fbase` (`imageLoadAddress`) in fatal crash JSON so `atos -o <binary.dSYM> -l <imageLoadAddress>` resolves exact file:line symbols on stripped release builds.

### Measurement & Feature-Switch Protocol
- Share `EXEC_OPT_*` switch parsing across Rust (`exec_domain::lifecycle_switch`), daemon/memoryd, audio engine, and TypeScript (`packages/core/src/lifecycleSwitch.ts`) backed by `lifecycle-switch.cases.json` (`unset`/`""`/`"0"` -> default, `"1"` -> on, invalid -> default with single diagnostic).
- Capture `phys_footprint` (`footprint -p <pid>`) and `RSS` (`ps -o rss= -p <pid>`) as distinct columns across `app-native`, `WebKit.WebContent`, `WebKit.GPU`, `exec-daemon`, `exec-memoryd`, `exec-audiod`, `studio-host`, and `harness-host` in matched signed-in states. Never sum `RSS` across processes.
