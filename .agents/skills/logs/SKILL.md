---
name: logs
description: Add structured logs, error handling traces, and request tracing to any Exec code in Go, Rust, TypeScript, or the renderer using the shared logging adapters. Use whenever you build or change a feature, endpoint, IPC command, background loop, child process, or failure path, and whenever you see console.log, eprintln!, fmt.Println, or a hand-built logger.
---

# Skill: Exec Logging

Use this skill for every new feature and every change that can fail, wait, retry, or cross a process boundary.
The architecture, field shapes, and privacy rules live in [`docs/architecture/logging.md`](../../../docs/architecture/logging.md).
This file is the working checklist.

## 1. Rules That Never Bend

- Use the adapter for your language.
  Never create a logger, open a log file, or write to stdout or stderr from feature code.
- Never use `console.*`, `eprintln!`, `println!`, `fmt.Print*`, `log.Print*`, or `process.stderr.write` for diagnostics.
  Stdout is a protocol channel in the hosts, so a stray print corrupts it.
- The message is a short constant sentence.
  Values go in typed fields, never interpolated into the message.
- Log ids, counts, byte lengths, durations, status codes, and error codes.
  Never log prompts, transcripts, file contents, commands, environment values, tokens, request bodies, or error message text from a vendor or the renderer.
- Never log from a real-time audio callback, an OS callback, or a per-frame loop.
- One event, one log line.
  If the caller logs the failure, the callee returns the error and does not log it too.

## 2. Pick The Adapter

| You are writing | Use | Initialize at |
|---|---|---|
| Go API code | `slog.WarnContext(ctx, "msg", "key", v)` or the injected `*slog.Logger` | `internal/logging.New` in `cmd/api/main.go` |
| Rust in the app, daemon, or crates | `tracing::warn!(target: "area", code = %c, "msg")` | `exec_runtime_logging::init("app" \| "daemon" \| "audiod")` in `main` |
| Node in `packages/core` | `processLogger().child({ component: "x" }).warn("msg", { field })` | `createProcessLogger("service")` in the entrypoint |
| Renderer in `apps/desktop/ui` | `const log = createLogger("feature")` from `platform/logging` | `installGlobalErrorLogging` in each window entry |
| Studio host | `logWarn("component", "fixed message")` from `src/log.ts` | already wired |

Rust crates add `tracing = "0.1"` and nothing else.
Only binaries depend on `exec-runtime-logging`.

## 3. Choose The Level

| Level | Use for |
|---|---|
| `error` | the operation failed and someone must act |
| `warn` | degraded, refused, or retried, and the system carries on |
| `info` | a lifecycle or business event on a normal day, such as started, ready, stopped, signed out |
| `debug` | per-request or per-gesture detail, off by default |

A client mistake such as a 400 is not an `error`.
A 5xx the service caused is.
A health probe is `debug`.

## 4. Where To Add Logs

Add a line at every one of these in the code you touch.

- **Process lifecycle**: start with version, build, and pid. Stop with the exit reason.
- **Every failure path**: log the cause where the error is handled, with the error and the identifiers needed to find it. A handler that returns a 5xx without logging its cause is a bug.
- **Every external call**: outbound HTTP, child process, database, provider.
  Log method, target, status, duration, and the remote request id.
- **Retries, fallbacks, and degraded modes**: log when entering one and when leaving it, with the attempt number.
- **Dropped, throttled, or refused work**: bounded queues that drop, rate limits, rejected connections.
- **Auth and permission decisions**: a rejection logs the reason code, never the credential.
- **State transitions that support will ask about**: sign-in, sign-out, session ready, workspace switch, restart requested.
- **Background loops and schedulers**: one `info` or `debug` line per pass with counts, never per item.
- **Boundaries between processes**: carry the correlation id across. The API reads `traceparent`. Any new outbound call to the API must send one.

## 5. Per-Language Recipes

### Go

```go
if err := repo.Save(ctx, item); err != nil {
    slog.ErrorContext(ctx, "item could not be saved", "error", err)
    writeError(w, r, http.StatusServiceUnavailable, "unavailable", "Could not save right now.")
    return
}
```

- Always use the `...Context` variants so `request_id`, `trace_id`, `user_id`, and `organization_id` are added for you.
- Never pass those four by hand.
- Packages receive a `*slog.Logger` or use `slog.Default()`. They never call `logging.New`.
- Keys named like a secret are redacted, but do not rely on it.

### Rust

```rust
tracing::warn!(target: "cloud-api", status = status.as_u16(), duration_ms, "cloud request failed");
tracing::error!(target: "daemon-supervisor", code = %error.code, "engine failed to start");
```

- Use `target:` as the component. It is a string literal.
- Use `%` for `Display` and `?` for `Debug` fields. Log an error's `code`, not a free-form message that may hold a path.
- Call `exec_runtime_logging::shutdown()` before any explicit `std::process::exit`.
- A new Tauri command that can fail logs its failure code once at the boundary.

### Node (`packages/core`)

```ts
const log = processLogger().child({ component: 'claude_code' });
log.warn('vendor request refused', { code, retryable: true });
log.error('session failed', { error });
```

- `processLogger().child({ component: 'claude_code' })` is safe at module scope because `processLogger()` resolves lazily after `createProcessLogger()`.
- Pass an `Error` as a field. It is reduced to `name` and `code` only (never `message` or `stack`).
- Never write to stdout. It is the protocol channel.
- Await `closeProcessLogger()` before an explicit `process.exit`.

### Renderer

```ts
const log = createLogger('browser');
log.error('failed to release native page', { error });
```

- `warn` and `error` are forwarded to the native log file. `debug` and `info` stay in the dev console.
- An `Error` is reduced to `name` and `code`. Never put message text in a field.
- IPC failures are already logged by `invokeFinite`. Do not log the same failure again in the caller.
- A user-facing error still goes through `showErrorToast` or `ErrorNotice`. Logging is in addition, never instead.

## 6. Test The Log

A failure-path log is behavior, so prove it.

- Go: set `slog.Default()` to a buffer handler and assert the message and key fields, as in `clerk_webhook_test.go`.
- Rust: assert pure helpers directly. For the adapter itself see `packages/runtime-logging/src/layer.rs` tests.
- Node: pass a `sink` to `createLogger` and parse the lines, as in `packages/core/test/logging.test.ts`.
- Renderer: use `setLogTransportForTests` and assert the forwarded event, as in `BrowserView.test.tsx`.
- Always assert that a secret or message text is absent, not only that the line exists.

Run only the test file you added or changed, then `agent-verify` once before Done.

## 7. Changing The Adapters Or The Shape

- A new core key or a changed key name changes every runtime. Update all five adapters and `docs/architecture/logging.md` together.
- A new renderer to native command follows the `contract-change` skill.
- Keep every file under 300 lines.

## 8. Self-Check Before You Finish

- [ ] Every new failure path logs its cause once, at the right level.
- [ ] Every new external call logs status and duration.
- [ ] No `console.*`, `eprintln!`, `println!`, `fmt.Print*`, or hand-built logger was added.
- [ ] No secret, content, body, or free-form error text is in a message or field.
- [ ] Messages are constant sentences. Values are fields.
- [ ] A test asserts the log line and that sensitive data is absent.
