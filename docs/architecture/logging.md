# Logging Contract

Every Exec process writes structured logs through one adapter per language.
No feature code builds a logger, opens a log file, or prints to stdout or stderr.
Logs exist so a beta tester's problem can be traced end to end: the renderer, the native app, the daemon, the Node hosts, and the API.

## One Shape Everywhere

Every line is one JSON object with the same core keys in every runtime.

| Key | Meaning |
|---|---|
| `time` | UTC timestamp, ISO 8601 with milliseconds |
| `level` | `DEBUG`, `INFO`, `WARN`, `ERROR` |
| `msg` | Short constant sentence, never an interpolated value |
| `service` | The process: `exec-api`, `app`, `daemon`, `memoryd`, `audiod`, `harness-host`, `voice-input` |
| `component` | The subsystem inside the process (`auth`, `cloud-api`, `ui/browser`, `studio-host/canvas-host`) |

Everything else is a typed field next to those keys.
Core keys are written last, so a field can never spoof them.

## Adapters

| Runtime | Adapter | Call sites use |
|---|---|---|
| Go (`services/api`) | `internal/logging` on `log/slog` | `slog.InfoContext(ctx, "msg", "key", value)` or the injected `*slog.Logger` |
| Rust (app, daemon, audio engine) | `packages/runtime-logging` (`exec-runtime-logging`) on `tracing` | `tracing::warn!(target: "auth", code = %c, "msg")` |
| Node (`packages/core`) | `packages/core/src/logging` | `processLogger().child({ component }).warn("msg", { field })` |
| Renderer (`apps/desktop/ui`) | `ui/platform/logging` | `createLogger("component").warn("msg", { field })` |
| Studio host (`packages/studio/packages/host`) | `src/log.ts` | `logWarn("component", "fixed message")` |

Each adapter is initialized exactly once, at the process entrypoint.
Each adapter owns redaction, bounding, output, and retention, so call sites stay one line.

## Where Logs Go

| Process | Destination |
|---|---|
| API | stdout, JSON outside `development`, collected by the platform |
| Rust and Node processes | `~/Library/Logs/Exec/exec-<service>.<YYYY-MM-DD>.log`, JSON lines, 7 daily files kept per service |
| Any of the above in a terminal | also stderr, so a developer sees it live |
| Renderer | warnings and errors are forwarded to the native log through the `ui_log` command with `component` prefixed as `ui/<component>` |
| Studio host | marked lines on stderr, forwarded by the native parent with `component` prefixed as `studio-host/<component>` |

`EXEC_LOG_DIR` overrides the directory.
`EXEC_LOG` sets the level for Rust and Node (`debug`, or `info,exec_daemon=debug` in Rust).
`EXEC_LOG_LEVEL` sets the API level.
An invalid value falls back to `info` and never silences logs.

## Levels

| Level | Use it for | Example |
|---|---|---|
| `ERROR` | The operation failed and a person or operator must act or will notice | webhook processing failed, engine failed to start |
| `WARN` | Degraded or refused, and the system recovered or the caller can retry | cloud request got a 4xx or 5xx, queue is filling, config value ignored |
| `INFO` | A lifecycle or business event worth seeing in a normal day | process started, session ready, sign-out requested |
| `DEBUG` | Detail for diagnosing one request, off by default | a successful cloud request, a keypress gesture |

Never log at `ERROR` for a client mistake such as a validation failure.
Never log at `INFO` per frame, per keystroke, or per poll.

## Correlation

The API assigns `request_id` to every request and reads the W3C `traceparent` header into `trace_id`.
The logging adapter adds `request_id`, `trace_id`, `user_id`, and `organization_id` to every line logged with a request context.
The desktop sends a fresh `traceparent` on every cloud call (`crates/exec-domain/src/cloud_api/telemetry.rs`) and logs the same `trace_id` and the API `x-request-id`.
To follow one failing action, find its `trace_id` in the desktop log and search the API logs for it.

## Privacy: What Never Gets Logged

These are the hard rules.
Redaction by key name is a safety net, not permission.

- Prompts, transcripts, speech, file contents, document text, commands, and environment values.
- Tokens, API keys, cookies, passwords, authorization headers, and signatures.
- Request and response bodies, and query strings.
- Error message text from the renderer, a Node host, or a vendor, because it can quote a path or the person's own words.
  Node and the renderer reduce an `Error` to `name` and `code` only (never `message` or `stack`).
- Whole stderr from a child that can print provider text.

Log opaque ids, counts, byte lengths, durations, status codes, and error codes.
Every adapter redacts any field whose name contains `authorization`, `cookie`, `token`, `secret`, `password`, `api_key`, `api-key`, or `signature`.
That rule over-redacts on purpose, so name a count `input_count` rather than `input_tokens`.
Every field is bounded, and an oversized value is cut rather than written whole.

## Never Block, Never Throw

Logging never blocks a caller and never throws into one.
Rust writes through a bounded channel to a writer thread and drops lines when it is full.
Node caps buffered bytes and drops lines when the disk stalls.
Rust calls `exec_runtime_logging::shutdown()` before an explicit `process::exit`, because exit skips destructors.
Never log from a real-time audio callback or an OS callback.

## Verification

- Go: `go test ./internal/logging ./internal/observability`
- Rust adapter: `cargo test` in `packages/runtime-logging` (gate `logging-rust`)
- Node adapter: `npx tsx --test test/logging.test.ts` in `packages/core`
- Renderer: `npx vitest run ui/platform/logging` in `apps/desktop`
